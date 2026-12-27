"use strict";

/**
 * Обнаружение внешних «движков» обработки PDF (ROADMAP п. 5).
 *
 * Модуль без зависимостей от Electron — чистый Node (CommonJS, как main.js).
 * Результат кэшируется: detectEngines() возвращает готовый объект, а
 * detectEngines(true) выполняет проверку заново (кнопка «Обновить» в UI).
 *
 * Проверяются:
 *  - qpdf            — CLI-утилита (сжатие/починка PDF): PATH + типовые пути Windows;
 *  - soffice         — LibreOffice (конвертация Office → PDF): PATH + типовые пути;
 *  - MS Office       — только Windows: наличие WINWORD.EXE / EXCEL.EXE / POWERPNT.EXE
 *                      в типовых каталогах Click-to-Run и MSI-установок;
 *  - python3         — интерпретатор (venv рядом с приложением, PATH, RAPIDOCR_PYTHON)
 *                      и наличие в нём модулей fitz (PyMuPDF), pikepdf, rapidocr.
 */

const { spawn } = require("child_process");
const path = require("path");
const fs = require("fs");

// Корень репозитория (dev) или распакованного пакета (tar.gz-раскладка):
// electron/engines.js → на уровень выше.
const APP_DIR = path.dirname(__dirname);

// Кэш последнего успешного обнаружения
let cached = null;

/** Файл существует и это именно файл (не каталог) */
function fileExists(p) {
  try {
    return fs.existsSync(p) && fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/**
 * Запуск команды с таймаутом. Ничего не бросает: неудача (нет файла,
 * таймаут, ненулевой код выхода) — обычный результат { ok: false }.
 */
function runCmd(cmd, args, timeoutMs = 8000) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cmd, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch {
      resolve({ ok: false, code: -1, stdout: "" });
      return;
    }
    let stdout = "";
    let done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {}
      finish({ ok: false, code: -2, stdout });
    }, timeoutMs);
    child.stdout?.on("data", (chunk) => {
      stdout += chunk;
      if (stdout.length > 65536) stdout = stdout.slice(0, 65536);
    });
    child.on("error", () => finish({ ok: false, code: -1, stdout }));
    child.on("close", (code) => finish({ ok: code === 0, code: code ?? -1, stdout }));
  });
}

/**
 * Поиск исполняемого файла в PATH (`which` / `where`) с резервным
 * перебором типовых каталогов Linux — на минимальных системах `which`
 * может отсутствовать.
 */
async function whichOnPath(name) {
  const isWin = process.platform === "win32";
  const res = await runCmd(isWin ? "where" : "which", [name], 5000);
  if (res.ok) {
    const first = res.stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)[0];
    if (first) return first;
  }
  if (!isWin) {
    for (const dir of ["/usr/bin", "/usr/local/bin", "/bin", "/opt/bin", "/snap/bin"]) {
      const p = path.join(dir, name);
      if (fileExists(p)) return p;
    }
  }
  return null;
}

// ── qpdf ─────────────────────────────────────────────────────────────

async function detectQpdf(isWin) {
  const found = await whichOnPath("qpdf");
  if (found) return found;
  if (isWin) {
    const candidates = [
      "C:\\Program Files\\qpdf\\bin\\qpdf.exe",
      "C:\\Program Files (x86)\\qpdf\\bin\\qpdf.exe",
    ];
    for (const p of candidates) {
      if (fileExists(p)) return p;
    }
  }
  return null;
}

// ── LibreOffice (soffice) ────────────────────────────────────────────

/** Каталог /opt/libreoffice…/program — Tar-установки TDF на Linux */
function sofficeFromOptDirs() {
  try {
    const entries = fs.readdirSync("/opt");
    for (const dir of entries) {
      if (!/^libreoffice/i.test(dir)) continue;
      const p = path.join("/opt", dir, "program", "soffice");
      if (fileExists(p)) return p;
    }
  } catch {}
  return null;
}

async function detectSoffice(isWin) {
  const found = await whichOnPath("soffice");
  if (found) return found;
  if (isWin) {
    const candidates = [
      "C:\\Program Files\\LibreOffice\\program\\soffice.exe",
      "C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe",
    ];
    for (const p of candidates) {
      if (fileExists(p)) return p;
    }
    return null;
  }
  // macOS: пакет LibreOffice.app; Linux: /opt и прочие типовые места
  if (process.platform === "darwin") {
    const mac = "/Applications/LibreOffice.app/Contents/MacOS/soffice";
    return fileExists(mac) ? mac : null;
  }
  const linuxCandidates = [
    "/usr/local/bin/soffice",
    "/opt/libreoffice/program/soffice",
  ];
  for (const p of linuxCandidates) {
    if (fileExists(p)) return p;
  }
  return sofficeFromOptDirs();
}

// ── Microsoft Office (только Windows, только проверка файлов) ────────

const MS_OFFICE_EXES = {
  msWord: "WINWORD.EXE",
  msExcel: "EXCEL.EXE",
  msPowerPoint: "POWERPNT.EXE",
};

/**
 * WINWORD.EXE и компания ищутся в:
 *   C:\Program Files\Microsoft Office\root\Office*\   (Microsoft 365 / Click-to-Run)
 *   C:\Program Files\Microsoft Office\Office*\        (классическая MSI-установка)
 *   …и то же самое в Program Files (x86).
 */
function findMsOfficeExe(exeName) {
  const roots = [
    "C:\\Program Files\\Microsoft Office",
    "C:\\Program Files (x86)\\Microsoft Office",
  ];
  for (const root of roots) {
    for (const base of [path.join(root, "root"), root]) {
      let entries;
      try {
        entries = fs.readdirSync(base);
      } catch {
        continue;
      }
      for (const dir of entries) {
        if (!/^Office\d+$/i.test(dir)) continue;
        const p = path.join(base, dir, exeName);
        if (fileExists(p)) return p;
      }
    }
  }
  return null;
}

function detectMsOffice(isWin) {
  if (!isWin) return { msWord: false, msExcel: false, msPowerPoint: false };
  const result = {};
  for (const [key, exe] of Object.entries(MS_OFFICE_EXES)) {
    result[key] = !!findMsOfficeExe(exe);
  }
  return result;
}

// ── python3 + модули (PyMuPDF / pikepdf / rapidocr) ──────────────────

/**
 * Кандидаты-интерпретаторы (первый рабочий побеждает):
 *  1. RAPIDOCR_PYTHON из окружения (явное указание пользователем);
 *  2. venv рядом с репозиторием/пакетом:  <APP_DIR>/../.venv/bin/python3;
 *  3. venv внутри репозитория:            <APP_DIR>/.venv/bin/python3;
 *  4. «python3» из PATH, затем «python».
 */
function pythonCandidates(isWin) {
  const venvBin = isWin
    ? path.join(".venv", "Scripts", "python.exe")
    : path.join(".venv", "bin", "python3");
  const candidates = [];
  if (process.env.RAPIDOCR_PYTHON) candidates.push(process.env.RAPIDOCR_PYTHON);
  candidates.push(path.join(APP_DIR, "..", venvBin));
  candidates.push(path.join(APP_DIR, venvBin));
  candidates.push(isWin ? "python" : "python3");
  candidates.push("python");
  return candidates;
}

async function detectPython(isWin) {
  for (const candidate of pythonCandidates(isWin)) {
    if (!candidate) continue;
    // Интерпретатор вообще рабочий? (ENOENT/таймаут → пробуем следующий)
    const base = await runCmd(candidate, ["-c", "import sys"], 8000);
    if (!base.ok) continue;
    // Рабочий python найден — проверяем модули (параллельно, 8 с на каждый)
    const [fitz, pikepdf, rapidocr] = await Promise.all([
      runCmd(candidate, ["-c", "import fitz"], 8000),
      runCmd(candidate, ["-c", "import pikepdf"], 8000),
      runCmd(candidate, ["-c", "import rapidocr"], 8000),
    ]);
    return {
      python: candidate,
      pythonPymupdf: fitz.ok,
      pythonPikepdf: pikepdf.ok,
      pythonRapidocr: rapidocr.ok,
    };
  }
  return { python: null, pythonPymupdf: false, pythonPikepdf: false, pythonRapidocr: false };
}

// ── Публичный API ────────────────────────────────────────────────────

/**
 * Обнаружить движки (результат кэшируется).
 * @param {boolean} [force] — true: выполнить проверки заново, игнорируя кэш.
 * @returns {Promise<{qpdf:string|null, soffice:string|null, msWord:boolean,
 *   msExcel:boolean, msPowerPoint:boolean, python:string|null,
 *   pythonPymupdf:boolean, pythonPikepdf:boolean, pythonRapidocr:boolean,
 *   platform:string}>}
 */
async function detectEngines(force = false) {
  if (cached && !force) return cached;
  const isWin = process.platform === "win32";
  // Все проверки независимы — гоняем параллельно
  const [qpdf, soffice, msOffice, python] = await Promise.all([
    detectQpdf(isWin),
    detectSoffice(isWin),
    Promise.resolve(detectMsOffice(isWin)),
    detectPython(isWin),
  ]);
  cached = {
    qpdf,
    soffice,
    msWord: msOffice.msWord,
    msExcel: msOffice.msExcel,
    msPowerPoint: msOffice.msPowerPoint,
    python: python.python,
    pythonPymupdf: python.pythonPymupdf,
    pythonPikepdf: python.pythonPikepdf,
    pythonRapidocr: python.pythonRapidocr,
    platform: process.platform,
  };
  return cached;
}

module.exports = { detectEngines };
