/**
 * OCR mini-service (порт 3011)
 *
 * Отдельный процесс для распознавания текста (rus + eng).
 * Запускается отдельно от Next.js — tesseract.js в одном процессе с Next
 * работает некорректно (воркер-поток tesseract внутри next dev возвращает
 * пустой результат), поэтому вынесено в независимый сервис.
 *
 * ЦЕПОЧКА ДВИЖКОВ (ROADMAP п. 4):
 *   1. RapidOCR (PP-OCRv5 ONNX-модели, ONNX Runtime CPU) — ОСНОВНОЙ движок.
 *      Работает через постоянный python-воркер rapidocr_worker.py
 *      (см. ПРОТОКОЛ в его шапке). Активируется, если в системе найден
 *      python3 с пакетом rapidocr (кандидаты: RAPIDOCR_PYTHON, затем
 *      /home/z/.venv/bin/python3, затем python3 в PATH).
 *      RAPIDOCR_DISABLE=1 принудительно выключает RapidOCR.
 *   2. tesseract.js — автоматический ФОЛБЭК: python/rapidocr не найдены,
 *      воркер не стартовал либо дважды подряд упал на запросах.
 *      Пакетированная сборка (build-electron.sh) не содержит python —
 *      там работает только tesseract.js, полностью офлайн
 *      (модели rus.traineddata/eng.traineddata в ocr-data).
 *
 * POST /ocr  { image: dataURL }   — JSON-режим (обратная совместимость)
 * POST /ocr  (raw-тело, Content-Type: image/*) — бинарный режим (ROADMAP п. 13),
 *   тело запроса — само изображение, как в node-server.cjs;
 *   именно так его присылает src/app/api/ocr/route.ts.
 *   → { words: [{ text, x0, y0, x1, y1, confidence }], text, engine }
 *
 * confidence на шкале tesseract.js: 0..100 (RapidOCR 0..1 масштабируется в воркере).
 *
 * GET / — «OCR service is running on :3011[ engine=<rapidocr|tesseract>]».
 */

import path from "path";
import fs from "fs";
import { spawn, type ChildProcessWithoutNullStreams } from "child_process";
import { createInterface } from "readline";
import { createWorker, type Worker } from "tesseract.js";

const PORT = 3011;
const LANG_DIR = path.resolve(import.meta.dir, "..", "..", "ocr-data");
const RAPIDOCR_WORKER_PY = path.resolve(import.meta.dir, "rapidocr_worker.py");

interface OcrWordBox {
  text: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  confidence: number;
}

interface OcrResult {
  words: OcrWordBox[];
  text: string;
  engine: string;
}

/* ------------------------------------------------------------------ *
 * RapidOCR: python-воркер
 * ------------------------------------------------------------------ */

const PYTHON_CANDIDATES = [
  process.env.RAPIDOCR_PYTHON,
  "/home/z/.venv/bin/python3",
  "python3",
].filter((c): c is string => Boolean(c)) as string[];

const RAPIDOCR_DISABLED = process.env.RAPIDOCR_DISABLE === "1";
const PROBE_TIMEOUT_MS = 15_000; // python -c "from rapidocr import RapidOCR" должен уложиться
const PY_READY_TIMEOUT_MS = 60_000; // старт воркера (при первом запуске rapidocr может качать модель)
const PY_REQ_TIMEOUT_MS = 180_000; // один запрос распознавания

// Ленивый OCR: воркеры создаются по первому запросу и выгружаются после простоя
const WORKER_IDLE_MS = 10 * 60 * 1000; // 10 минут

let probePromise: Promise<string | null> | null = null;
let engineLabel: string | null = null; // заполняется пробой/фолбэком для GET /

/** Однократная проба: ищем python, в котором импортируется RapidOCR. */
function probeRapidOcrPython(): Promise<string | null> {
  if (!probePromise) {
    probePromise = (async () => {
      if (RAPIDOCR_DISABLED) {
        console.log("[ocr-service] RapidOCR выключен (RAPIDOCR_DISABLE=1)");
        return null;
      }
      if (!fs.existsSync(RAPIDOCR_WORKER_PY)) {
        console.log("[ocr-service] rapidocr_worker.py не найден — RapidOCR недоступен");
        return null;
      }
      for (const python of PYTHON_CANDIDATES) {
        const ok = await probePython(python);
        if (ok) return python;
      }
      console.log(
        "[ocr-service] python с rapidocr не найден — основной движок tesseract.js",
      );
      return null;
    })();
  }
  return probePromise;
}

/** Проверка одного кандидата: `python -c "from rapidocr import RapidOCR; print('ok')"` */
function probePython(cmd: string): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    let child: ReturnType<typeof spawn> | null = null;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok);
    };
    try {
      child = spawn(cmd, ["-c", "from rapidocr import RapidOCR; print('ok')"], {
        stdio: "ignore",
      });
    } catch {
      resolve(false);
      return;
    }
    const timer = setTimeout(() => {
      finish(false);
      try {
        child?.kill("SIGKILL");
      } catch {
        /* уже мёртв */
      }
    }, PROBE_TIMEOUT_MS);
    timer.unref?.();
    child.on("error", () => finish(false));
    child.on("exit", (code) => finish(code === 0));
  });
}

// --- управление python-воркером (зеркало tesseract-воркера ниже) ---

let pyProc: ChildProcessWithoutNullStreams | null = null;
let pyGeneration = 0; // защита от колбэков «умершей» генерации воркера
let pyReadyWait: Promise<void> | null = null; // готовность текущего воркера
let pyLineWaiter: { resolve: (line: string) => void; reject: (e: Error) => void } | null =
  null;
let pyQueue: Promise<unknown> = Promise.resolve(); // запросы строго по одному
let pyRequestId = 0;
let pyIdleTimer: ReturnType<typeof setTimeout> | null = null;
let rapidConsecutiveFailures = 0;
let rapidDisabled = false; // фиксируется после 2 сбоев подряд — до конца жизни сервиса

function killPyWorker(reason: string): void {
  const proc = pyProc;
  pyProc = null;
  pyGeneration++;
  if (pyLineWaiter) {
    const w = pyLineWaiter;
    pyLineWaiter = null;
    w.reject(new Error("rapidocr-воркер остановлен"));
  }
  if (proc) {
    try {
      proc.kill();
    } catch {
      /* уже мёртв */
    }
    console.log(`[ocr-service] rapidocr-воркер остановлен (${reason})`);
  }
}

function armPyIdleTimer(): void {
  if (pyIdleTimer) clearTimeout(pyIdleTimer);
  pyIdleTimer = setTimeout(() => {
    pyIdleTimer = null;
    killPyWorker("простой 10 минут");
  }, WORKER_IDLE_MS);
  pyIdleTimer.unref?.();
}

/** Спавн python-воркера и ожидание строки ready. */
function spawnPyWorker(python: string): Promise<void> {
  killPyWorker("перезапуск");
  const gen = pyGeneration;
  const proc = spawn(python, [RAPIDOCR_WORKER_PY], {
    stdio: ["pipe", "pipe", "pipe"],
  }) as ChildProcessWithoutNullStreams;
  pyProc = proc;
  console.log(`[ocr-service] rapidocr-воркер запускается: ${python} rapidocr_worker.py`);

  const ready = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("rapidocr-воркер не подтвердил готовность за 60 с"));
      try {
        proc.kill("SIGKILL");
      } catch {
        /* уже мёртв */
      }
    }, PY_READY_TIMEOUT_MS);
    timer.unref?.();

    proc.on("error", (err) => {
      if (gen !== pyGeneration) return;
      clearTimeout(timer);
      reject(err);
    });
    proc.on("exit", (code, signal) => {
      if (gen !== pyGeneration) return;
      clearTimeout(timer);
      reject(new Error(`rapidocr-воркер завершился (code=${code} signal=${signal})`));
    });

    const rl = createInterface({ input: proc.stdout });
    rl.on("line", (line) => {
      if (gen !== pyGeneration) return;
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const msg = JSON.parse(trimmed) as Record<string, unknown>;
        if (msg.event === "ready") {
          clearTimeout(timer);
          console.log(`[ocr-service] rapidocr готов (${String(msg.model)})`);
          resolve();
          return;
        }
        if (msg.event === "fatal") {
          clearTimeout(timer);
          reject(new Error(String(msg.error ?? "фатальная ошибка rapidocr-воркера")));
          return;
        }
      } catch {
        /* не-JSON строка в протоколе — игнорируем */
      }
      if (pyLineWaiter) {
        const w = pyLineWaiter;
        pyLineWaiter = null;
        w.resolve(trimmed);
      }
    });
  });

  proc.stderr.setEncoding("utf8");
  proc.stderr.on("data", (chunk: string) => {
    const text = String(chunk).trim();
    if (text) console.log("[rapidocr-worker] " + text.split("\n").join("\n[rapidocr-worker] "));
  });

  ready.then(
    () => {
      if (gen === pyGeneration) engineLabel = "rapidocr";
    },
    () => {
      /* сбой старта — обработает вызывающий */
    },
  );

  pyReadyWait = ready;
  return ready;
}

/** Один запрос к воркеру (внутри уже сериализованной очереди). */
function askPyWorker(gen: number, line: string): Promise<string> {
  const proc = pyProc;
  if (!proc || gen !== pyGeneration) {
    return Promise.reject(new Error("rapidocr-воркер недоступен"));
  }
  return new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => {
      pyLineWaiter = null;
      reject(new Error("таймаут запроса rapidocr (" + PY_REQ_TIMEOUT_MS + " мс)"));
      try {
        proc.kill("SIGKILL"); // зависший воркер бесполезен — перезапустится на следующем запросе
      } catch {
        /* уже мёртв */
      }
    }, PY_REQ_TIMEOUT_MS);
    timer.unref?.();
    pyLineWaiter = {
      resolve: (l) => {
        clearTimeout(timer);
        resolve(l);
      },
      reject: (e) => {
        clearTimeout(timer);
        reject(e);
      },
    };
    try {
      proc.stdin.write(line);
    } catch (err) {
      clearTimeout(timer);
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

/** Распознавание через RapidOCR; кидает исключение при любой проблеме. */
async function recognizeWithRapidOcr(bytes: Uint8Array): Promise<OcrResult> {
  const python = await probeRapidOcrPython();
  if (!python) throw new Error("python + rapidocr недоступны");

  if (!pyProc) {
    await spawnPyWorker(python);
  } else if (pyReadyWait) {
    await pyReadyWait;
  }

  armPyIdleTimer();
  const gen = pyGeneration;
  const id = ++pyRequestId;
  const base64 = Buffer.from(bytes).toString("base64");
  const line = JSON.stringify({ id, image: base64 }) + "\n";

  // воркер обслуживает один запрос за раз — очередь строго последовательная
  const run = () => askPyWorker(gen, line);
  const reply = await (pyQueue = pyQueue.then(run, run));

  const parsed = JSON.parse(reply) as Record<string, unknown>;
  if (parsed.event === "fatal") {
    throw new Error(String(parsed.error ?? "fatal rapidocr"));
  }
  if (parsed.id !== id) {
    throw new Error("нарушение протокола rapidocr-воркера (чужой id ответа)");
  }
  if (parsed.ok !== true) {
    throw new Error(String(parsed.error ?? "rapidocr вернул ошибку"));
  }

  const rawWords = (parsed.words as Array<Record<string, unknown>>) ?? [];
  const words: OcrWordBox[] = [];
  for (const w of rawWords) {
    const text = String(w.text ?? "");
    if (!text.trim()) continue;
    const x0 = Number(w.x0);
    const y0 = Number(w.y0);
    const x1 = Number(w.x1);
    const y1 = Number(w.y1);
    const confidence = Number(w.confidence);
    if (![x0, y0, x1, y1, confidence].every(Number.isFinite)) continue;
    words.push({ text, x0, y0, x1, y1, confidence });
  }

  rapidConsecutiveFailures = 0;
  return { words, text: String(parsed.text ?? ""), engine: "rapidocr" };
}

/* ------------------------------------------------------------------ *
 * tesseract.js — фолбэк (код не менялся, кроме входа через байты)
 * ------------------------------------------------------------------ */

let workerPromise: Promise<Worker> | null = null;
let idleTimer: ReturnType<typeof setTimeout> | null = null;

function armIdleTimer(): void {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    idleTimer = null;
    const p = workerPromise;
    workerPromise = null;
    if (p) {
      p.then((w) => w.terminate())
        .then(() => console.log("[ocr-service] tesseract-воркер выгружен после простоя"))
        .catch(() => {});
    }
  }, WORKER_IDLE_MS);
  idleTimer.unref?.();
}

function getWorker(): Promise<Worker> {
  armIdleTimer();
  if (!workerPromise) {
    workerPromise = createWorker(["rus", "eng"], 1, {
      langPath: LANG_DIR,
      cachePath: LANG_DIR,
      gzip: false,
      logger: () => {},
    });
  }
  return workerPromise;
}

async function recognizeWithTesseract(bytes: Uint8Array): Promise<OcrResult> {
  const worker = await getWorker();
  console.log("[ocr-service] recognize: bytes=", bytes.length);

  const { data } = await worker.recognize(bytes);
  const d = data as unknown as Record<string, unknown>;

  const words: OcrWordBox[] = [];

  // tesseract.js v5: блоки → параграфы → строки → слова
  const blocks = (d.blocks as Array<Record<string, unknown>>) ?? [];
  for (const block of blocks) {
    for (const par of (block.paragraphs as Array<Record<string, unknown>>) ?? []) {
      for (const line of (par.lines as Array<Record<string, unknown>>) ?? []) {
        for (const w of (line.words as Array<Record<string, unknown>>) ?? []) {
          const text = String(w.text ?? "");
          if (!text.trim()) continue;
          const bbox = w.bbox as { x0: number; y0: number; x1: number; y1: number } | undefined;
          if (!bbox) continue;
          words.push({
            text,
            x0: bbox.x0,
            y0: bbox.y0,
            x1: bbox.x1,
            y1: bbox.y1,
            confidence: Number(w.confidence ?? 0),
          });
        }
      }
    }
  }

  // Fallback: плоский массив слов (старая форма результата)
  if (words.length === 0) {
    const flat = (d.words as Array<{ text?: string; bbox?: { x0: number; y0: number; x1: number; y1: number }; confidence?: number }>) ?? [];
    for (const w of flat) {
      const text = String(w.text ?? "");
      if (!text.trim() || !w.bbox) continue;
      words.push({
        text,
        x0: w.bbox.x0,
        y0: w.bbox.y0,
        x1: w.bbox.x1,
        y1: w.bbox.y1,
        confidence: Number(w.confidence ?? 0),
      });
    }
  }

  return { words, text: String(d.text ?? ""), engine: "tesseract" };
}

/* ------------------------------------------------------------------ *
 * Общая точка входа: RapidOCR → tesseract.js
 * ------------------------------------------------------------------ */

async function recognizeImageBytes(bytes: Uint8Array): Promise<OcrResult> {
  if (!rapidDisabled) {
    try {
      return await recognizeWithRapidOcr(bytes);
    } catch (err) {
      rapidConsecutiveFailures++;
      killPyWorker("сбой запроса");
      console.error(
        `[ocr-service] rapidocr недоступен (сбой ${rapidConsecutiveFailures}/2), фолбэк на tesseract.js:`,
        err instanceof Error ? err.message : err,
      );
      if (rapidConsecutiveFailures >= 2) {
        rapidDisabled = true;
        engineLabel = "tesseract";
        console.log(
          "[ocr-service] RapidOCR отключён после повторных сбоев — далее только tesseract.js",
        );
      }
    }
  }
  return recognizeWithTesseract(bytes);
}

/* ------------------------------------------------------------------ *
 * HTTP
 * ------------------------------------------------------------------ */

Bun.serve({
  port: PORT,
  // Только loopback: OCR-сервис недоступен из сети
  hostname: "127.0.0.1",
  async fetch(req) {
    const url = new URL(req.url);

    if (req.method === "GET") {
      const suffix = engineLabel ? ` engine=${engineLabel}` : "";
      return new Response(`OCR service is running on :${PORT}${suffix}`);
    }

    if (req.method === "POST" && url.pathname === "/ocr") {
      try {
        const contentType = req.headers.get("content-type") ?? "";

        // Бинарный режим (ROADMAP п. 13): raw-тело image/* — так шлёт
        // src/app/api/ocr/route.ts. Тело = само изображение.
        if (contentType.startsWith("image/")) {
          const buf = new Uint8Array(await req.arrayBuffer());
          if (buf.length === 0) {
            return Response.json({ error: "Пустое тело запроса" }, { status: 400 });
          }
          const result = await recognizeImageBytes(buf);
          return Response.json(result);
        }

        // JSON-режим (обратная совместимость): { image: dataURL }
        const body = await req.json().catch(() => null);
        const image = (body as Record<string, unknown> | null)?.image;
        if (typeof image !== "string" || !image.startsWith("data:image/")) {
          return Response.json(
            { error: "Ожидается dataURL изображения в поле image" },
            { status: 400 },
          );
        }
        const base64 = image.replace(/^data:image\/\w+;base64,/, "");
        const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
        const result = await recognizeImageBytes(bytes);
        return Response.json(result);
      } catch (err) {
        console.error("[ocr-service] ошибка распознавания:", err);
        return Response.json(
          { error: "Ошибка распознавания: " + String(err instanceof Error ? err.message : err) },
          { status: 500 },
        );
      }
    }

    return Response.json({ error: "Not found" }, { status: 404 });
  },
});

console.log(`[ocr-service] запущен на порту ${PORT}, языки: rus+eng, модели: ${LANG_DIR}`);

// Фоновая проба python+rapidocr — чтобы к первому запросу выбор движка был
// уже известен (и виден в GET /). Ошибки не фатальны: фолбэк — tesseract.js.
probeRapidOcrPython().then((python) => {
  engineLabel = python ? "rapidocr" : "tesseract";
  console.log(
    python
      ? `[ocr-service] RapidOCR доступен (${python}) — основной движок`
      : "[ocr-service] RapidOCR недоступен — распознавание через tesseract.js",
  );
});

// Чистое завершение: не оставлять python-воркер сиротой
for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => {
    killPyWorker(sig);
    process.exit(0);
  });
}
process.on("exit", () => {
  if (pyProc) {
    try {
      pyProc.kill();
    } catch {
      /* уже мёртв */
    }
  }
});
