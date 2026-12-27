const { app, BrowserWindow, Menu, dialog, ipcMain, protocol } = require("electron");
const path = require("path");
const fs = require("fs");
const os = require("os");
const { spawn } = require("child_process");
const net_ = require("net");

// Движки обработки PDF (ROADMAP п. 5): qpdf / LibreOffice / MS Office / python.
// v2.2.1 FIX: require защищён — раньше отсутствие файла electron/engines.js
// в пакете ронило приложение целиком («Cannot find module './engines'»,
// ошибка старта сборок 2.2.0). Теперь при отсутствии модуля функции движков
// деградируют до «недоступно», остальное приложение продолжает работать.
let detectEngines = () => ({
  qpdf: null,
  soffice: null,
  msWord: false,
  msExcel: false,
  msPowerPoint: false,
  python: null,
  pythonPymupdf: false,
  pythonPikepdf: false,
  pythonRapidocr: false,
  platform: process.platform,
  unavailable: true,
});
try {
  const enginesMod = require("./engines");
  if (enginesMod && typeof enginesMod.detectEngines === "function") {
    detectEngines = enginesMod.detectEngines;
  }
} catch (e) {
  console.warn("[main] electron/engines.js недоступен — внешние движки отключены:", (e && e.message) || e);
}

let mainWindow = null;
let serverProcess = null;
let ocrProcess = null;
// Порты выбираются свободными при запуске (см. getFreePort) —
// приложение не конфликтует с другими сервисами и не занимает фиксированные порты.
let SERVER_PORT = 0;
let OCR_PORT = 0;
const APP_DIR = path.dirname(__dirname);

// ── Статический экспорт (ROADMAP п. 19) ─────────────────────────────
// Рендерер грузится из app/ (index.html + _next) через собственный
// протокол app:// — Node-сервер больше не нужен (минус процесс, минус порт).
const STATIC_DIR = path.join(APP_DIR, "app");
const INDEX_HTML = path.join(STATIC_DIR, "index.html");
const isStaticExport = () => fs.existsSync(INDEX_HTML);

// Один экземпляр приложения: повторный запуск фокусирует существующее окно
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}

app.setName("Редактор PDF");

// app:// — стандартный протокол (можно делать fetch из рендерера)
protocol.registerSchemesAsPrivileged([
  { scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

const MIME_MAP = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".wasm": "application/wasm",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".map": "application/json",
};

/** Обработка app://<host><path> → файл из app/ */
function handleAppProtocol(request) {
  try {
    const u = new URL(request.url);
    let pathname = decodeURIComponent(u.pathname);
    if (pathname === "/" || pathname === "") pathname = "/index.html";
    const filePath = path.normalize(path.join(STATIC_DIR, pathname));
    // Защита от выхода за пределы каталога приложения
    if (!filePath.startsWith(STATIC_DIR)) {
      return new Response("Forbidden", { status: 403 });
    }
    const data = fs.readFileSync(filePath);
    return new Response(data, {
      headers: {
        "Content-Type": MIME_MAP[path.extname(filePath).toLowerCase()] || "application/octet-stream",
        "Cache-Control": "no-cache",
      },
    });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}

/** Случайный свободный порт на loopback-интерфейсе */
function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net_.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

/** Ресурс app/<relPath>: текущая tar.gz-раскладка (APP_DIR/app) плюс запасные
 *  пути для будущей electron-builder-раскладки (process.resourcesPath).
 *  Если основной путь существует — поведение ровно прежнее. */
function resolveAppResource(relPath) {
  const candidates = [
    path.join(APP_DIR, "app", relPath),
    process.resourcesPath ? path.join(process.resourcesPath, "app", relPath) : null,
    process.resourcesPath
      ? path.join(process.resourcesPath, "app.asar.unpacked", "app", relPath)
      : null,
  ].filter(Boolean);
  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) return c;
    } catch {}
  }
  return candidates[0]; // прежнее поведение: путь по умолчанию, даже если его нет
}

/** OCR-сервис (распознавание сканов для поиска).
 *  Запускается через ELECTRON_RUN_AS_NODE — отдельный node/bun не нужен.
 *  Слушает только 127.0.0.1 — сервис недоступен из сети.
 *  Сам процесс лёгкий; tesseract-воркер создаётся по первому запросу
 *  и выгружается после простоя (см. node-server.cjs). */
function startOcrService() {
  return new Promise((resolve) => {
    if (ocrProcess) return resolve(); // уже запущен (ensure-ocr)
    const nodeExe = process.execPath;
    const ocrScript = resolveAppResource("ocr-service.js");
    try {
      ocrProcess = spawn(nodeExe, [ocrScript], {
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: "1",
          OCR_PORT: String(OCR_PORT),
          OCR_LANG_DIR: path.join(path.dirname(ocrScript), "ocr-data"),
        },
        cwd: path.dirname(ocrScript),
        stdio: "inherit",
      });
      ocrProcess.on("error", (err) =>
        console.error("[main] OCR-сервис не запустился:", err)
      );
      ocrProcess.on("exit", () => {
        ocrProcess = null;
      });
    } catch (err) {
      console.error("[main] Ошибка запуска OCR-сервиса:", err);
    }
    resolve(); // поиск по текстовому слою работает и без OCR
  });
}

/** Fallback: Node-сервер standalone-сборки. Используется, только если
 *  статический экспорт отсутствует (нестандартная сборка пакета). */
function runServer() {
  return new Promise((resolve, reject) => {
    // Electron в режиме Node (ELECTRON_RUN_AS_NODE) — отдельный node не нужен
    const nodeExe = process.execPath;
    const serverScript = path.join(APP_DIR, "app", "server.js");

    serverProcess = spawn(nodeExe, [serverScript], {
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: "1",
        NODE_ENV: "production",
        NODE_PATH: path.join(APP_DIR, "app", "node_modules"),
        PORT: String(SERVER_PORT),
        // Только loopback: редактор и его API недоступны из локальной сети
        HOSTNAME: "127.0.0.1",
      },
      cwd: path.join(APP_DIR, "app"),
      stdio: "pipe",
    });

    serverProcess.on("error", (err) => {
      console.error("Failed to start server:", err);
      reject(err);
    });

    // Wait for server to be ready
    let attempts = 0;
    const maxAttempts = 30;
    const checkInterval = setInterval(() => {
      attempts++;
      const http = require("http");
      http
        .get(`http://127.0.0.1:${SERVER_PORT}/`, (res) => {
          clearInterval(checkInterval);
          resolve();
        })
        .on("error", () => {
          if (attempts >= maxAttempts) {
            clearInterval(checkInterval);
            reject(new Error("Server did not start in time"));
          }
        });
    }, 500);
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    title: "Редактор PDF",
    // v2.1.2 (пдф.txt п.2): иконка окна — текущий логотип (logo-new2,
    // прозрачные углы). Прежний app-icon-square.png был «матовым» вариантом
    // и у части окружений выглядел как старый значок в панели задач.
    icon: path.join(APP_DIR, "app", "logo-new2.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  const allowedOrigin = isStaticExport()
    ? "app://local"
    : `http://127.0.0.1:${SERVER_PORT}`;
  mainWindow.loadURL(
    isStaticExport() ? "app://local/index.html" : `http://127.0.0.1:${SERVER_PORT}`
  );
  mainWindow.setMenuBarVisibility(false);

  // Запрет новых окон и переходов на внешние адреса
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith(allowedOrigin)) {
      event.preventDefault();
    }
  });

  // ── «Сохранить перед закрытием»: при выходе с несохранёнными изменениями
  // спрашиваем пользователя. Состояние рендерер присылает через IPC
  // (renderer-save-state) — опроса executeJavaScript больше нет (п. 19).
  // Если состояние ещё не приходило — используем резервный опрос.
  let forceClose = false;
  let closing = false;
  let savePollTimer = null;

  const askUnsavedFallback = () =>
    mainWindow && !mainWindow.isDestroyed()
      ? mainWindow.webContents.executeJavaScript(
          `window.__pdfEditor ? window.__pdfEditor.hasUnsavedChanges() : false`,
          true
        )
      : Promise.resolve(false);

  mainWindow.on("close", (event) => {
    if (forceClose) return; // разрешённое закрытие
    event.preventDefault();
    if (closing) return;    // диалог сохранения уже идёт — игнорируем повтор
    closing = true;

    const askUnsaved = () =>
      rendererState.known
        ? Promise.resolve(rendererState.hasUnsavedChanges && rendererState.hasDocument)
        : askUnsavedFallback();

    askUnsaved()
      .then(async (unsaved) => {
        if (!unsaved) {
          forceClose = true;
          closing = false;
          mainWindow.close();
          return;
        }
        const { response } = await dialog.showMessageBox(mainWindow, {
          type: "warning",
          title: "Редактор PDF",
          message: "Сохранить изменения перед закрытием?",
          detail: "В документе есть несохранённые изменения.",
          buttons: ["Сохранить и выйти", "Выйти без сохранения", "Отмена"],
          defaultId: 0,
          cancelId: 2,
          noLink: true,
        });
        if (response === 1) {
          forceClose = true;
          closing = false;
          mainWindow.close();
        } else if (response === 0) {
          // Запускаем сохранение (диалог «Сохранить как» внутри приложения).
          // Как только рендерер пришлёт hasUnsavedChanges: false — закрываем окно.
          mainWindow.webContents.executeJavaScript(
            `window.dispatchEvent(new CustomEvent('pdf-save'))`,
            true
          );
          let tries = 0;
          savePollTimer = setInterval(() => {
            tries++;
            if (!mainWindow || mainWindow.isDestroyed()) {
              if (savePollTimer) clearInterval(savePollTimer);
              savePollTimer = null;
              return;
            }
            const stillUnsaved = rendererState.known
              ? rendererState.hasUnsavedChanges && rendererState.hasDocument
              : null;
            if (stillUnsaved === false) {
              if (savePollTimer) clearInterval(savePollTimer);
              savePollTimer = null;
              forceClose = true;
              closing = false;
              mainWindow.close();
            } else if (stillUnsaved === null && tries > 600) {
              if (savePollTimer) clearInterval(savePollTimer);
              savePollTimer = null;
              closing = false; // ~5 минут — не закрываем, пользователь думает
            } else if (rendererState.known && tries > 600) {
              if (savePollTimer) clearInterval(savePollTimer);
              savePollTimer = null;
              closing = false;
            }
          }, 500);
        } else {
          // Отмена — снова разрешаем закрытие (следующий close начнёт заново)
          closing = false;
        }
      })
      .catch(() => {
        // Рендерер недоступен — закрываем без вопросов
        forceClose = true;
        closing = false;
        try {
          mainWindow.close();
        } catch {}
      });
  });

  mainWindow.on("closed", () => {
    if (savePollTimer) {
      clearInterval(savePollTimer);
      savePollTimer = null;
    }
    mainWindow = null;
  });
}

// ── Открытие PDF-файлов: диалог, argv (двойной клик по файлу) и недавние ──

let pendingOpenPath = null;
// Последний открытый/сохранённый файл (для «Поделиться»: путь, показать в папке)
let lastOpenedPath = null;

// ── Недавние документы (ROADMAP п. 20) ──────────────────────────────
// Список хранится в userData/recents.json, показывается в меню
// «Файл → Открыть недавние» и в шапке приложения (popover «Недавние»).
const MAX_RECENTS = 10;

function recentsFilePath() {
  try {
    return path.join(app.getPath("userData"), "recents.json");
  } catch {
    return null;
  }
}

function loadRecents() {
  const file = recentsFilePath();
  if (!file) return [];
  try {
    const raw = fs.readFileSync(file, "utf8");
    const list = JSON.parse(raw);
    return Array.isArray(list) ? list.filter((p) => typeof p === "string") : [];
  } catch {
    return [];
  }
}

function saveRecents(list) {
  const file = recentsFilePath();
  if (!file) return;
  try {
    fs.writeFileSync(file, JSON.stringify(list.slice(0, MAX_RECENTS), null, 2), "utf8");
  } catch {
    // ignore
  }
}

function pushRecent(filePath) {
  const list = loadRecents().filter((p) => p !== filePath);
  list.unshift(filePath);
  saveRecents(list);
  createMenu(); // пересобираем меню с новым списком
}

function openPdfFromPath(filePath) {
  pendingOpenPath = null; // файл забран — таймер открытия больше не нужен
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return;
    const data = fs.readFileSync(filePath);
    app.addRecentDocument(filePath); // GTK «Недавние документы»
    pushRecent(filePath);
    lastOpenedPath = filePath;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
      mainWindow.focus();
      mainWindow.webContents.send(
        "open-pdf-file",
        path.basename(filePath),
        new Uint8Array(data)
      );
    } else {
      pendingOpenPath = filePath; // окно ещё не готово — отдаст consume-pending-file
    }
  } catch (err) {
    dialog.showErrorBox(
      "Редактор PDF",
      `Не удалось открыть файл:\n${filePath}\n\n${err.message}`
    );
  }
}

async function openPdfViaDialog() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
    title: "Открыть PDF",
    filters: [{ name: "PDF-документы", extensions: ["pdf"] }],
    properties: ["openFile"],
  });
  if (canceled || !filePaths[0]) return;
  openPdfFromPath(filePaths[0]);
}

/** PDF-файл в аргументах запуска (associация .pdf: Exec ... %f) */
function argvPdfPath(argv) {
  for (let i = argv.length - 1; i >= 0; i--) {
    const a = argv[i];
    if (a && typeof a === "string" && a.toLowerCase().endsWith(".pdf") && !a.startsWith("-")) {
      try {
        if (fs.existsSync(a)) return a;
      } catch {}
    }
  }
  return null;
}

// ── IPC: OCR, недавние, память, состояние сохранения ────────────────

// Меню приложения → рендерер через IPC (без executeJavaScript-хаков)
ipcMain.handle("ensure-ocr", async () => {
  await startOcrService();
  return true;
});

/**
 * OCR через IPC (п. 13/19): рендерер шлёт бинарный JPEG (Uint8Array),
 * main делает HTTP-запрос в OCR-сервис на 127.0.0.1 и возвращает JSON.
 * Никаких промежуточных base64-копий.
 */
ipcMain.handle("ocr-image", async (_event, bytes) => {
  await startOcrService();
  const body = Buffer.from(bytes);
  const res = await fetch(`http://127.0.0.1:${OCR_PORT}/ocr`, {
    method: "POST",
    headers: { "Content-Type": "image/jpeg" },
    body,
    signal: AbortSignal.timeout(280_000),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error((data && data.error) || `OCR HTTP ${res.status}`);
  }
  return data;
});

// Список недавних документов для UI
ipcMain.handle("get-recents", () => {
  return loadRecents().map((p) => ({
    path: p,
    name: path.basename(p),
    dir: path.dirname(p),
  }));
});

// v2.1.0: записать документ в недавние из РЕНДЕРЕРА (открытие через кнопку
// тулбара / drag-and-drop — раньше эти пути не записывались, и кнопка
// «Недавние» оставалась пустой — запрос пользователя v2.1.0 п.4)
ipcMain.handle("add-recent", (_event, filePath) => {
  if (typeof filePath !== "string" || !filePath) return false;
  try {
    if (!fs.existsSync(filePath)) return false;
    pushRecent(filePath);
    lastOpenedPath = filePath;
    return true;
  } catch {
    return false;
  }
});

// v2.1.0: «Поделиться» — путь последнего файла
ipcMain.handle("get-last-file", () => lastOpenedPath);

// v2.1.0: «Поделиться» — показать файл в папке (файловый менеджер)
ipcMain.handle("reveal-file", (_event, filePath) => {
  const p = typeof filePath === "string" && filePath ? filePath : lastOpenedPath;
  if (p && fs.existsSync(p)) {
    const { shell } = require("electron");
    shell.showItemInFolder(p);
    return true;
  }
  return false;
});

// v2.1.1 (правка 1): «Отправить по почте» — открыть почтовый клиент с вложением.
// На РЕД ОС используем xdg-email (он открывает выбранный в системе почтовый
// клиент и умеет вкладывать файл); если xdg-email недоступен/не удался —
// откат на shell.openExternal(mailto) — откроет почтовый клиент по умолчанию.
ipcMain.handle("send-by-email", async (_event, filePath) => {
  const { shell } = require("electron");
  const p = typeof filePath === "string" && filePath ? filePath : lastOpenedPath;
  const subject = p ? path.basename(p) : "Редактор PDF";

  const openMailto = () =>
    shell
      .openExternal(`mailto:?subject=${encodeURIComponent(subject)}`)
      .then(() => true)
      .catch(() => false);

  if (p && fs.existsSync(p)) {
    const ok = await new Promise((resolve) => {
      let settled = false;
      const done = (v) => {
        if (!settled) {
          settled = true;
          resolve(v);
        }
      };
      // xdg-email может ждать закрытия почтового клиента — не блокируем UI дольше 8 с
      const timer = setTimeout(() => done(true), 8000);
      try {
        const child = spawn(
          "xdg-email",
          ["--attach", p, "--subject", subject],
          { detached: true, stdio: "ignore" }
        );
        child.on("error", () => {
          clearTimeout(timer);
          done(null); // команды нет → fallback на mailto
        });
        child.on("exit", (code) => {
          clearTimeout(timer);
          done(code === 0 ? true : null);
        });
      } catch {
        clearTimeout(timer);
        done(null);
      }
    });
    if (ok === true) return true;
  }

  return openMailto();
});

// v2.1.0: «Файл → Выход» (окно само спросит про несохранённые изменения —
// обработчик close в createWindow остаётся в силе)
ipcMain.handle("app-quit", () => {
  app.quit();
  return true;
});

// Открыть документ из списка недавних (файл читает main — sandbox рендерера)
ipcMain.handle("open-recent", (_event, filePath) => {
  if (typeof filePath === "string" && fs.existsSync(filePath)) {
    openPdfFromPath(filePath);
    return true;
  }
  return false;
});

// Рендерер забирает файл, переданный при запуске (раньше загрузки обработчика)
ipcMain.handle("consume-pending-file", () => {
  const p = pendingOpenPath;
  pendingOpenPath = null;
  if (!p || !fs.existsSync(p)) return null;
  try {
    const data = fs.readFileSync(p);
    app.addRecentDocument(p);
    return { name: path.basename(p), data: new Uint8Array(data) };
  } catch {
    return null;
  }
});

// ── Движки обработки (ROADMAP п. 3/5/6) ─────────────────────────────
// Статус движков → UI (окно «Движки», условия для функций).
ipcMain.handle("engines-status", async (_event, force) => {
  return detectEngines(!!force);
});

// ── ROADMAP п. 3: импорт Office-документов → PDF ─────────────────────
// Word/Excel/PowerPoint — через установленное MS Office (COM, только Windows),
// всё остальное и все платформы — через LibreOffice (soffice --headless).

const OFFICE_TIMEOUT_MS = 180_000; // 3 минуты на конвертацию одного документа

const OFFICE_DIALOG_FILTERS = [
  {
    name: "Все поддерживаемые документы",
    extensions: ["doc", "docx", "docm", "rtf", "xls", "xlsx", "xlsm", "csv", "ppt", "pptx", "pptm", "odt", "ods", "odp"],
  },
  { name: "Документы Word", extensions: ["doc", "docx", "docm", "rtf"] },
  { name: "Таблицы Excel", extensions: ["xls", "xlsx", "xlsm", "csv"] },
  { name: "Презентации PowerPoint", extensions: ["ppt", "pptx", "pptm"] },
  { name: "OpenDocument (ODT/ODS/ODP)", extensions: ["odt", "ods", "odp"] },
];

// Расширение → тип документа (выбор COM-приложения MS Office; odf — только LibreOffice)
const OFFICE_EXT_KIND = {
  doc: "word", docx: "word", docm: "word", rtf: "word",
  xls: "excel", xlsx: "excel", xlsm: "excel", csv: "excel",
  ppt: "powerpoint", pptx: "powerpoint", pptm: "powerpoint",
  odt: "odf", ods: "odf", odp: "odf",
};

const OFFICE_KIND_LABEL = {
  word: "Word", excel: "Excel", powerpoint: "PowerPoint", odf: "OpenDocument",
};

/** Последняя содержательная строка stderr (для сообщений об ошибках) */
function tailLine(stderr) {
  const lines = String(stderr || "")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const last = lines[lines.length - 1] || "";
  return last.length > 300 ? last.slice(0, 300) + "…" : last;
}

/** Файл существует и не пустой */
function fileExistsAndNotEmpty(p) {
  try {
    return fs.existsSync(p) && fs.statSync(p).size > 0;
  } catch {
    return false;
  }
}

/**
 * Запуск внешней утилиты с таймаутом и сбором stderr.
 * Ничего не бросает — результат { ok, code, stderr, timedOut, spawnError }.
 * По таймауту процесс убивается (на Windows — вместе с деревом потомков:
 * COM-приложения Office выживают после kill родительского powershell).
 */
function runTool(cmd, args, timeoutMs) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cmd, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch (err) {
      resolve({ ok: false, code: -1, stderr: String((err && err.message) || err), timedOut: false, spawnError: true });
      return;
    }
    let stderr = "";
    let done = false;
    let timer = null;
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(result);
    };
    timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {}
      if (process.platform === "win32" && child.pid) {
        try {
          spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
        } catch {}
      }
      finish({ ok: false, code: -2, stderr, timedOut: true, spawnError: false });
    }, timeoutMs);
    child.stderr?.on("data", (chunk) => {
      stderr += chunk;
      if (stderr.length > 8000) stderr = stderr.slice(-8000);
    });
    child.on("error", (err) => finish({ ok: false, code: -1, stderr: stderr + "\n" + ((err && err.message) || String(err)), timedOut: false, spawnError: true }));
    child.on("close", (code) => finish({ ok: code === 0, code: code ?? -1, stderr, timedOut: false, spawnError: false }));
  });
}

/** Строка PowerShell в одинарных кавычках (внутренние кавычки удваиваются) */
function psQuote(p) {
  return "'" + String(p).replace(/'/g, "''") + "'";
}

/**
 * PowerShell-скрипт конвертации через COM родственного приложения MS Office.
 * wdFormatPDF=17 (Word SaveAs2), xlTypePDF=0 (Excel ExportAsFixedFormat),
 * ppSaveAsPDF=32 (PowerPoint SaveAs). Quit() выполняется в finally —
 * приложение Office не остаётся висеть после ошибки.
 */
function buildOfficeComScript(kind, inputPath, outPath) {
  if (kind === "word") {
    return [
      "$ErrorActionPreference = 'Stop'",
      "$app = New-Object -ComObject Word.Application",
      "$doc = $null",
      "try {",
      "  $app.Visible = $false",
      "  $app.DisplayAlerts = 0",
      `  $doc = $app.Documents.Open(${psQuote(inputPath)}, $false, $true)`,
      `  $doc.SaveAs2(${psQuote(outPath)}, 17)`,
      "} finally {",
      "  if ($null -ne $doc) { $doc.Close($false) }",
      "  $app.Quit()",
      "  [System.Runtime.InteropServices.Marshal]::ReleaseComObject($app) | Out-Null",
      "}",
    ].join("\n");
  }
  if (kind === "excel") {
    return [
      "$ErrorActionPreference = 'Stop'",
      "$app = New-Object -ComObject Excel.Application",
      "$wb = $null",
      "try {",
      "  $app.Visible = $false",
      "  $app.DisplayAlerts = $false",
      `  $wb = $app.Workbooks.Open(${psQuote(inputPath)}, 0, $true)`,
      `  $wb.ExportAsFixedFormat(0, ${psQuote(outPath)})`,
      "} finally {",
      "  if ($null -ne $wb) { $wb.Close($false) }",
      "  $app.Quit()",
      "  [System.Runtime.InteropServices.Marshal]::ReleaseComObject($app) | Out-Null",
      "}",
    ].join("\n");
  }
  // powerpoint
  return [
    "$ErrorActionPreference = 'Stop'",
    "$app = New-Object -ComObject PowerPoint.Application",
    "$pres = $null",
    "try {",
    `  $pres = $app.Presentations.Open(${psQuote(inputPath)}, $true, $false, $false)`,
    `  $pres.SaveAs(${psQuote(outPath)}, 32)`,
    "} finally {",
    "  if ($null -ne $pres) { $pres.Close() }",
    "  $app.Quit()",
    "  [System.Runtime.InteropServices.Marshal]::ReleaseComObject($app) | Out-Null",
    "}",
  ].join("\n");
}

/** Конвертация MS Office (COM через powershell). Возвращает { ok, error? } */
async function convertWithMsOffice(kind, inputPath, outPath) {
  const script = buildOfficeComScript(kind, inputPath, outPath);
  const res = await runTool(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
    OFFICE_TIMEOUT_MS
  );
  if (res.ok && fileExistsAndNotEmpty(outPath)) return { ok: true };
  if (res.timedOut) {
    return { ok: false, error: "Microsoft Office не ответил за 3 минуты (возможно, в самом Office открыт диалог/окно)." };
  }
  return { ok: false, error: tailLine(res.stderr) || `Microsoft Office завершился с кодом ${res.code}` };
}

/** Путь в file://-URL (для -env:UserInstallation LibreOffice; пробелы экранируются) */
function toFileUrl(p) {
  const parts = String(p).split(path.sep).map(encodeURIComponent).join("/");
  return "file://" + (path.sep === "\\" ? "/" : "") + parts;
}

/** PDF-файлы каталога, отсортированные по свежести (новые — первыми) */
function listPdfs(dir) {
  try {
    return fs
      .readdirSync(dir)
      .filter((f) => f.toLowerCase().endsWith(".pdf"))
      .map((f) => {
        const full = path.join(dir, f);
        let mtime = 0;
        try {
          mtime = fs.statSync(full).mtimeMs;
        } catch {}
        return { full, mtime };
      })
      .sort((a, b) => b.mtime - a.mtime)
      .map((x) => x.full);
  } catch {
    return [];
  }
}

/**
 * Конвертация через LibreOffice: soffice --headless --norestore --convert-to pdf.
 * -env:UserInstallation=file:///<уникальный каталог> изолирует профиль — иначе
 * LibreOffice «не отвечает», если параллельно запущен его GUI-экземпляр.
 */
async function convertWithSoffice(sofficePath, inputPath, outDir) {
  const profileDir = path.join(outDir, "lo-profile");
  try {
    fs.mkdirSync(profileDir, { recursive: true });
  } catch {}
  const args = [
    "--headless",
    "--norestore",
    `-env:UserInstallation=${toFileUrl(profileDir)}`,
    "--convert-to",
    "pdf",
    "--outdir",
    outDir,
    inputPath,
  ];
  const res = await runTool(sofficePath, args, OFFICE_TIMEOUT_MS);
  const expected = path.join(
    outDir,
    path.basename(inputPath).replace(/\.[^.\\/]+$/, "") + ".pdf"
  );
  if (fileExistsAndNotEmpty(expected)) return { ok: true, pdfPath: expected };
  // soffice мог назвать результат иначе (юникод в имени и т.п.)
  const pdfs = listPdfs(outDir);
  if (pdfs.length === 1) return { ok: true, pdfPath: pdfs[0] };
  if (res.timedOut) {
    return { ok: false, error: "LibreOffice не ответил за 3 минуты (возможно, запущен его графический экземпляр — закройте его и повторите)." };
  }
  return { ok: false, error: tailLine(res.stderr) || `LibreOffice завершился с кодом ${res.code}` };
}

/** Сообщение о полном провале конвертации: что пробовали и что ставить */
function officeFailureMessage(tried, engines) {
  const lines = ["Не удалось преобразовать документ в PDF."];
  if (tried.length) lines.push("Пробовались движки: " + tried.join(", ") + ".");
  const hasMs = engines.msWord || engines.msExcel || engines.msPowerPoint;
  if (!engines.soffice && !hasMs) {
    lines.push(
      "На компьютере не найден ни Microsoft Office, ни LibreOffice.",
      "Установите LibreOffice и повторите попытку:",
      "  · РЕД ОС / RHEL: sudo dnf install libreoffice",
      "  · Debian / Ubuntu: sudo apt install libreoffice",
      "  · Windows: https://www.libreoffice.org/download/"
    );
  } else {
    lines.push("Проверьте, что документ не защищён паролем, и попробуйте ещё раз.");
  }
  return lines.join("\n");
}

ipcMain.handle("import-office-doc", async () => {
  const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
  const { canceled, filePaths } = await dialog.showOpenDialog(parent, {
    title: "Открыть Office-документ",
    filters: OFFICE_DIALOG_FILTERS,
    properties: ["openFile"],
  });
  if (canceled || !filePaths[0]) {
    return { ok: false, canceled: true, error: "Отменено пользователем" };
  }
  const inputPath = filePaths[0];
  const ext = path.extname(inputPath).toLowerCase().replace(".", "");
  const kind = OFFICE_EXT_KIND[ext];
  if (!kind) {
    return {
      ok: false,
      error: `Формат «.${ext}» не поддерживается. Доступны: doc/docx/docm/rtf, xls/xlsx/xlsm/csv, ppt/pptx/pptm, odt/ods/odp.`,
    };
  }

  let engines;
  try {
    engines = await detectEngines();
  } catch {
    engines = { qpdf: null, soffice: null, msWord: false, msExcel: false, msPowerPoint: false, python: null };
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pdf-editor-office-"));
  try {
    const tried = [];
    let pdfPath = null;
    let lastError = "";

    // a) Windows + соответствующее приложение MS Office → родная COM-конвертация
    if (process.platform === "win32") {
      const msOk =
        kind === "word" ? engines.msWord
        : kind === "excel" ? engines.msExcel
        : kind === "powerpoint" ? engines.msPowerPoint
        : false; // ODF открываем только через LibreOffice
      if (msOk) {
        tried.push(`${OFFICE_KIND_LABEL[kind]} (Microsoft Office)`);
        const outPath = path.join(tmpDir, "converted.pdf");
        const res = await convertWithMsOffice(kind, inputPath, outPath);
        if (res.ok) pdfPath = outPath;
        else lastError = res.error || lastError;
      }
    }

    // b) Fallback на всех платформах: LibreOffice
    if (!pdfPath && engines.soffice) {
      tried.push("LibreOffice");
      const res = await convertWithSoffice(engines.soffice, inputPath, tmpDir);
      if (res.ok && res.pdfPath) pdfPath = res.pdfPath;
      else lastError = res.error || lastError;
    }

    if (!pdfPath) {
      console.error("[main] Office→PDF не удался:", lastError || "(без деталей)");
      return { ok: false, error: officeFailureMessage(tried, engines) };
    }

    const data = fs.readFileSync(pdfPath);
    if (!data.length) {
      return { ok: false, error: officeFailureMessage(tried, engines) };
    }
    const baseName = path.basename(inputPath).replace(/\.[^.\\/]+$/, "");
    // Байты отдаются рендереру как Uint8Array (структурное клонирование IPC),
    // как у «open-pdf-file» и «consume-pending-file».
    return {
      ok: true,
      filePath: inputPath,
      fileName: baseName + ".pdf",
      bytes: new Uint8Array(data),
    };
  } finally {
    // временный каталог (включая профиль LibreOffice и результат) убираем
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }
});

// ── ROADMAP п. 6: веб-страница → PDF (скрытое окно Chromium) ─────────

const WEB_TO_PDF_TIMEOUT_MS = 45_000;
const WEB_TO_PDF_LATE_WAIT_MS = 1200; // ждём позднюю вёрстку/картинки после загрузки

/** Понятные сообщения для типовых ошибок загрузки (did-fail-load) */
const WEB_LOAD_ERRORS = {
  "-105": "Не удалось найти сайт: проверьте адрес (DNS-имя не найдено).",
  "-106": "Нет подключения к сети Интернет.",
  "-7": "Сайт не отвечает — превышено время ожидания соединения.",
  "-118": "Сайт не отвечает — превышено время ожидания соединения.",
  "-109": "Сеть недоступна (адрес не достигнут).",
  "-102": "Сайт отказал в соединении.",
  "-101": "Соединение с сайтом сброшено.",
  "-201": "Сертификат безопасности сайта недействителен.",
  "-202": "Сертификат безопасности сайта недействителен.",
  "-501": "Небезопасный ответ сайта (проблема с TLS/сертификатом).",
};

function mapWebLoadError(code, description) {
  const mapped = WEB_LOAD_ERRORS[String(code)];
  if (mapped) return mapped;
  return `Не удалось загрузить страницу${description ? `: ${description}` : ""} (код ${code}).`;
}

/** http/https-URL из произвольной строки (без схемы → https://; file:/ftp: — запрет) */
function normalizeWebUrl(raw) {
  if (typeof raw !== "string") return null;
  let s = raw.trim();
  if (!s) return null;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s)) s = "https://" + s;
  let parsed;
  try {
    parsed = new URL(s);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (!parsed.hostname) return null;
  return parsed.toString();
}

/** Имя файла из заголовка страницы (небезопасные для ФС символы → пробел) */
function sanitizePdfName(title, fallbackHost) {
  let name = String(title || "")
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!name) name = String(fallbackHost || "").trim();
  if (!name) name = "web-page";
  if (name.length > 100) name = name.slice(0, 100).trim();
  name = name.replace(/[. ]+$/, ""); // точки в конце ломают имена на Windows
  return (name || "web-page") + ".pdf";
}

let webToPdfBusy = false; // защита от параллельного запуска

ipcMain.handle("web-to-pdf", async (_event, rawUrl) => {
  if (webToPdfBusy) {
    return { ok: false, error: "Предыдущая конвертация ещё выполняется — подождите несколько секунд." };
  }
  const url = normalizeWebUrl(rawUrl);
  if (!url) {
    return { ok: false, error: "Некорректный адрес. Поддерживаются только ссылки http:// и https://." };
  }
  webToPdfBusy = true;
  let win = null;
  try {
    const outcome = await new Promise((resolve, reject) => {
      let settled = false;
      let globalTimer = null;
      const fail = (error) => {
        if (settled) return;
        settled = true;
        if (globalTimer) clearTimeout(globalTimer);
        reject(new Error(error));
      };

      win = new BrowserWindow({
        show: false, // скрытое окно: страница рендерится без отображения
        width: 1280,
        height: 900,
        webPreferences: {
          javascript: true,
          sandbox: true,
        },
      });
      win.webContents.setWindowOpenHandler(() => ({ action: "deny" })); // всплывающие окна запрещены

      globalTimer = setTimeout(
        () => fail("Не удалось загрузить страницу за 45 секунд (таймаут)."),
        WEB_TO_PDF_TIMEOUT_MS
      );

      win.webContents.on("did-fail-load", (_e, errorCode, errorDescription, _validatedUrl, isMainFrame) => {
        // ошибки подфреймов (реклама, счётчики) и отменённые загрузки не валидят конвертацию
        if (!isMainFrame || errorCode === -3) return;
        fail(mapWebLoadError(errorCode, errorDescription));
      });

      win.webContents.on("did-finish-load", () => {
        // пауза на позднюю вёрстку, картинки и шрифты, затем печать в PDF
        setTimeout(async () => {
          try {
            if (!win || win.isDestroyed()) return;
            const buf = await win.webContents.printToPDF({
              printBackground: true,
              preferCSSPageSize: false,
              pageSize: "A4",
              margins: { marginType: "default" },
            });
            const title = win.isDestroyed() ? "" : win.webContents.getTitle();
            let host = "";
            try {
              host = new URL(url).hostname;
            } catch {}
            if (!settled) {
              settled = true;
              if (globalTimer) clearTimeout(globalTimer);
              resolve({ buf, title, host });
            }
          } catch (err) {
            fail("Не удалось создать PDF из страницы: " + ((err && err.message) || err));
          }
        }, WEB_TO_PDF_LATE_WAIT_MS);
      });

      win.loadURL(url).catch((err) => fail("Не удалось открыть страницу: " + ((err && err.message) || err)));
    });

    const data = Buffer.from(outcome.buf);
    if (!data.length) throw new Error("Получен пустой PDF — страница не напечатана.");
    return {
      ok: true,
      bytes: new Uint8Array(data),
      suggestedName: sanitizePdfName(outcome.title, outcome.host),
      sourceUrl: url,
    };
  } catch (err) {
    return { ok: false, error: (err && err.message) || String(err) };
  } finally {
    webToPdfBusy = false;
    // скрытое окно уничтожается на всех путях (успех / ошибка / таймаут)
    if (win && !win.isDestroyed()) {
      try {
        win.destroy();
      } catch {}
    }
  }
});

// ── ROADMAP п. 5: оптимизация PDF внешним движком (qpdf / PyMuPDF) ───

const OPTIMIZE_TIMEOUT_MS = 120_000;

/** Кандидаты пути к скрипту pymupdf_optimize.py (dev-репозиторий и раскладки пакета) */
function findPymupdfScript() {
  const candidates = [
    path.join(__dirname, "scripts", "pymupdf_optimize.py"),
    path.join(APP_DIR, "electron", "scripts", "pymupdf_optimize.py"),
    process.resourcesPath
      ? path.join(process.resourcesPath, "app.asar.unpacked", "electron", "scripts", "pymupdf_optimize.py")
      : null,
  ].filter(Boolean);
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return p;
    } catch {}
  }
  return null;
}

/** Оптимизация через qpdf CLI: временные in/out-файлы, байты на выходе */
async function qpdfOptimize(qpdfPath, input, level) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pdf-editor-optimize-"));
  try {
    const inPath = path.join(tmpDir, "input.pdf");
    const outPath = path.join(tmpDir, "output.pdf");
    fs.writeFileSync(inPath, input);
    const args = [
      "--compress-streams=y",
      "--object-streams=generate",
      "--recompress-flate",
      `--compression-level=${level === "max" ? "9" : "6"}`,
      "--decode-level=none",
      inPath,
      outPath,
    ];
    const res = await runTool(qpdfPath, args, OPTIMIZE_TIMEOUT_MS);
    if (res.ok && fileExistsAndNotEmpty(outPath)) return fs.readFileSync(outPath);
    if (res.timedOut) throw new Error("qpdf не ответил за 2 минуты");
    throw new Error(tailLine(res.stderr) || `qpdf завершился с кодом ${res.code}`);
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }
}

/** Оптимизация через PyMuPDF (python-скрипт) — если qpdf недоступен */
async function pymupdfOptimize(pythonPath, input, level) {
  const script = findPymupdfScript();
  if (!script) throw new Error("Скрипт pymupdf_optimize.py не найден в комплекте приложения");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pdf-editor-pymupdf-"));
  try {
    const inPath = path.join(tmpDir, "input.pdf");
    const outPath = path.join(tmpDir, "output.pdf");
    fs.writeFileSync(inPath, input);
    const res = await runTool(pythonPath, [script, inPath, outPath, level], OPTIMIZE_TIMEOUT_MS);
    if (res.ok && fileExistsAndNotEmpty(outPath)) return fs.readFileSync(outPath);
    if (res.timedOut) throw new Error("PyMuPDF не ответил за 2 минуты");
    throw new Error(tailLine(res.stderr) || `python завершился с кодом ${res.code}`);
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }
}

/**
 * Оптимизация байтов PDF внешним движком. Рендерер при { ok: false }
 * спокойно откатывается на встроенный пресет сжатия (pdf-lib).
 */
ipcMain.handle("optimize-pdf-bytes", async (_event, bytes, level) => {
  const lvl = level === "max" ? "max" : "standard";
  let engines;
  try {
    engines = await detectEngines();
  } catch {
    engines = null;
  }
  if (!engines) return { ok: false, reason: "no-engine" };
  const input = Buffer.from(bytes ?? []);
  if (!input.length) return { ok: false, reason: "engine-failed", error: "Получен пустой документ" };
  const before = input.length;
  const errors = [];

  if (engines.qpdf) {
    try {
      const out = await qpdfOptimize(engines.qpdf, input, lvl);
      return { ok: true, bytes: new Uint8Array(out), engine: "qpdf", before, after: out.length };
    } catch (err) {
      errors.push("qpdf: " + ((err && err.message) || err));
    }
  }
  if (engines.pythonPymupdf && engines.python) {
    try {
      const out = await pymupdfOptimize(engines.python, input, lvl);
      return { ok: true, bytes: new Uint8Array(out), engine: "pymupdf", before, after: out.length };
    } catch (err) {
      errors.push("PyMuPDF: " + ((err && err.message) || err));
    }
  }

  if (errors.length) return { ok: false, reason: "engine-failed", error: errors.join("; ") };
  return { ok: false, reason: "no-engine" };
});

// ── Состояние сохранения (п. 19): вместо опроса executeJavaScript ──
let rendererState = { known: false, hasDocument: false, hasUnsavedChanges: false };

ipcMain.on("renderer-save-state", (_event, state) => {
  if (state && typeof state === "object") {
    rendererState = {
      known: true,
      hasDocument: !!state.hasDocument,
      hasUnsavedChanges: !!state.hasUnsavedChanges,
    };
  }
});

// ── Метрики памяти (п. 18): окно диагностики в рендерере ────────────
ipcMain.handle("get-memory-metrics", () => {
  let metrics = [];
  try {
    metrics = app.getAppMetrics();
  } catch {}
  return {
    metrics,
    process: {
      rss: process.memoryUsage().rss,
      heapUsed: process.memoryUsage().heapUsed,
      heapTotal: process.memoryUsage().heapTotal,
      external: process.memoryUsage().external,
      arrayBuffers: process.memoryUsage().arrayBuffers,
      uptime: Math.round(process.uptime()),
      versions: { electron: process.versions.electron, node: process.versions.node },
    },
  };
});

function createMenu() {
  const send = (action) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("menu-action", action);
    }
  };
  // Новые пункты меню шлют собственные каналы в ОКНО В ФОКУСЕ (а не только
  // mainWindow): рендерер подписывается через electronAPI.onMenuOfficeImport /
  // onMenuWebToPdf и сам вызывает соответствующие IPC-обработчики.
  const sendToFocused = (channel) => {
    const win = BrowserWindow.getFocusedWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send(channel);
      return;
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(channel);
    }
  };
  // Недавние документы в меню (п. 20)
  const recents = loadRecents();
  const recentItems = recents.length
    ? recents.map((p) => ({
        label: path.basename(p),
        toolTip: p,
        click: () => openPdfFromPath(p),
      }))
    : [{ label: "Нет недавних документов", enabled: false }];
  // v2.1.0: структура согласована со встроенной строкой меню приложения
  const template = [
    {
      label: "Файл",
      submenu: [
        {
          label: "Открыть…",
          accelerator: "CmdOrCtrl+O",
          click: () => openPdfViaDialog(),
        },
        {
          label: "Добавить PDF (склеить)",
          accelerator: "CmdOrCtrl+Shift+O",
          click: () => send("append"),
        },
        {
          // ROADMAP п. 3: импорт Office-документов (Word/Excel/PowerPoint/ODF/RTF/CSV → PDF).
          // Внимание: Ctrl+Shift+O занят «Добавить PDF», поэтому Office — Ctrl+Alt+O.
          label: "Открыть Office-документ…",
          accelerator: "CmdOrCtrl+Alt+O",
          click: () => sendToFocused("menu:office-import"),
        },
        {
          // ROADMAP п. 6: веб-страница → PDF (скрытое окно Chromium + printToPDF).
          label: "Веб-страница в PDF…",
          accelerator: "CmdOrCtrl+Shift+U",
          click: () => sendToFocused("menu:web-to-pdf"),
        },
        {
          label: "Открыть недавние",
          submenu: recentItems,
        },
        { type: "separator" },
        {
          label: "Сохранить как…",
          accelerator: "CmdOrCtrl+S",
          click: () => send("save"),
        },
        {
          label: "Печать",
          accelerator: "CmdOrCtrl+P",
          click: () => send("print"),
        },
        { type: "separator" },
        {
          label: "Закрыть документ",
          accelerator: "CmdOrCtrl+W",
          click: () => send("close-document"),
        },
        { type: "separator" },
        { role: "quit", label: "Выход" },
      ],
    },
    {
      label: "Правка",
      submenu: [
        { role: "undo", label: "Отменить" },
        { role: "redo", label: "Повторить" },
        { type: "separator" },
        { role: "cut", label: "Вырезать" },
        { role: "copy", label: "Копировать" },
        { role: "paste", label: "Вставить" },
        { role: "selectAll", label: "Выделить всё" },
      ],
    },
    {
      label: "Инструменты",
      submenu: [
        {
          label: "Настройки панели инструментов",
          click: () => send("settings"),
        },
      ],
    },
    {
      label: "Настройка",
      submenu: [
        {
          label: "Настройки…",
          click: () => send("settings"),
        },
        { type: "separator" },
        { role: "resetZoom", label: "Сбросить масштаб окна" },
        { role: "zoomIn", label: "Увеличить окно" },
        { role: "zoomOut", label: "Уменьшить окно" },
        { type: "separator" },
        { role: "togglefullscreen", label: "Полный экран" },
      ],
    },
    {
      label: "Справка",
      submenu: [
        {
          label: "О программе",
          click: () => send("about"),
        },
        {
          label: "Инструкция как пользоваться",
          click: () => send("help"),
        },
      ],
    },
  ];
  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
}

app.whenReady().then(async () => {
  if (!gotSingleInstanceLock) return;
  try {
    OCR_PORT = await getFreePort();
    console.log("[main] Режим:", isStaticExport() ? "статический экспорт (app://)" : "standalone-сервер", "· OCR порт", OCR_PORT);
    await startOcrService();

    if (isStaticExport()) {
      // П.19: статический экспорт — без Node-сервера
      protocol.handle("app", handleAppProtocol);
    } else {
      SERVER_PORT = await getFreePort();
      await runServer();
    }

    createMenu();
    createWindow();
    // Открытие файла из аргументов запуска (двойной клик по .pdf, xdg-open).
    // Рендерер может смонтироваться дольше — оставляем путь как pending:
    // страница сама заберёт его через consume-pending-file после старта.
    const argPath = argvPdfPath(process.argv);
    if (argPath) {
      pendingOpenPath = argPath;
      setTimeout(() => {
        if (pendingOpenPath) {
          const p = pendingOpenPath;
          openPdfFromPath(p);
        }
      }, 1500);
    }
  } catch (err) {
    console.error("Failed to start:", err);
    app.quit();
  }
});

// Повторный запуск приложения → фокус на существующее окно + открытие файла
app.on("second-instance", (_event, argv) => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
  const argPath = argvPdfPath(argv);
  if (argPath) openPdfFromPath(argPath);
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    // Kill the server process
    if (serverProcess) {
      serverProcess.kill();
      serverProcess = null;
    }
    if (ocrProcess) {
      ocrProcess.kill();
      ocrProcess = null;
    }
    app.quit();
  }
});

app.on("before-quit", () => {
  if (serverProcess) {
    serverProcess.kill();
    serverProcess = null;
  }
  if (ocrProcess) {
    ocrProcess.kill();
    ocrProcess = null;
  }
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0 && gotSingleInstanceLock) {
    createWindow();
  }
});
