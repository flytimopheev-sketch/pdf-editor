/**
 * OCR-сервис для настольной сборки (Node.js, порт 3011).
 *
 * Аналог mini-services/ocr-service (bun), но на чистом Node http —
 * запускается из electron/main.js через ELECTRON_RUN_AS_NODE,
 * поэтому в системе не требуется ни bun, ни node.
 *
 * ЦЕПОЧКА ДВИЖКОВ (ROADMAP п. 4) — та же, что в mini-services/ocr-service/index.ts:
 *   1. RapidOCR (PP-OCRv5 ONNX-модели, ONNX Runtime CPU) — ОСНОВНОЙ движок,
 *      через постоянный python-воркер rapidocr_worker.py (см. ПРОТОКОЛ в его шапке).
 *      Внимание: в пакетированной сборке python и пакет rapidocr обычно
 *      отсутствуют, а rapidocr_worker.py рядом с этим файлом не поставляется
 *      (build-electron.sh копирует только этот скрипт и ocr-data) — тогда проба
 *      python не проходит и сервис сразу работает на tesseract.js. Это
 *      ШТАТНОЕ поведение: настольная сборка полностью офлайн на tesseract.js.
 *   2. tesseract.js — автоматический ФОЛБЭК (python не найден, воркер не
 *      стартовал либо дважды подряд упал на запросах). Модели:
 *      <APP_DIR>/app/ocr-data (rus + eng).
 *
 * POST /ocr  { image: dataURL }  или  raw-тело image/* (бинарный режим)
 *   → { words: [{ text, x0, y0, x1, y1, confidence }], text, engine }
 *
 * Бинарный режим (ROADMAP п. 13): клиент присылает JPEG как есть
 * (Content-Type: image/*), Buffer уходит прямо в распознавание —
 * без декодирования base64 и промежуточных копий строки.
 *
 * Переменные окружения: OCR_PORT, OCR_LANG_DIR, RAPIDOCR_PYTHON
 * (путь к python с rapidocr), RAPIDOCR_THREADS, RAPIDOCR_DISABLE=1
 * (принудительно выключить RapidOCR).
 */

const http = require("http");
const path = require("path");
const fs = require("fs");
const { spawn } = require("child_process");
const readline = require("readline");

const PORT = Number(process.env.OCR_PORT || 3011);
const LANG_DIR = process.env.OCR_LANG_DIR ||
  path.resolve(__dirname, "ocr-data");
const RAPIDOCR_WORKER_PY = path.join(__dirname, "rapidocr_worker.py");
const RAPIDOCR_DISABLED = process.env.RAPIDOCR_DISABLE === "1";
const PROBE_TIMEOUT_MS = 15000;
const PY_READY_TIMEOUT_MS = 60000;
const PY_REQ_TIMEOUT_MS = 180000;

// Ленивый OCR: воркеры (tesseract WASM + модели — сотни МБ; python-воркер —
// модели PP-OCR) создаются по первому запросу и выгружаются после простоя —
// в ждущем режиме приложение не держит память распознавания.
const WORKER_IDLE_MS = 10 * 60 * 1000; // 10 минут

/* ------------------------------------------------------------------ *
 * RapidOCR: проба python + управление python-воркером
 * ------------------------------------------------------------------ */

const PYTHON_CANDIDATES = [
  process.env.RAPIDOCR_PYTHON,
  "/home/z/.venv/bin/python3",
  "python3",
].filter(Boolean);

let probePromise = null;
let engineLabel = null; // для GET / и логов: "rapidocr" | "tesseract"

function probePython(cmd) {
  return new Promise((resolve) => {
    let settled = false;
    let child = null;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok);
    };
    try {
      child = spawn(cmd, ["-c", "from rapidocr import RapidOCR; print('ok')"], {
        stdio: "ignore",
      });
    } catch (err) {
      resolve(false);
      return;
    }
    const timer = setTimeout(() => {
      finish(false);
      try { child.kill("SIGKILL"); } catch (err) { /* уже мёртв */ }
    }, PROBE_TIMEOUT_MS);
    if (timer.unref) timer.unref();
    child.on("error", () => finish(false));
    child.on("exit", (code) => finish(code === 0));
  });
}

/** Однократная проба: python с rapidocr + наличие rapidocr_worker.py рядом. */
function probeRapidOcrPython() {
  if (!probePromise) {
    probePromise = (async () => {
      if (RAPIDOCR_DISABLED) {
        console.log("[ocr-service] RapidOCR выключен (RAPIDOCR_DISABLE=1)");
        return null;
      }
      if (!fs.existsSync(RAPIDOCR_WORKER_PY)) {
        console.log("[ocr-service] rapidocr_worker.py не найден рядом со скриптом — RapidOCR недоступен");
        return null;
      }
      for (const python of PYTHON_CANDIDATES) {
        if (await probePython(python)) return python;
      }
      console.log("[ocr-service] python с rapidocr не найден — основной движок tesseract.js");
      return null;
    })();
  }
  return probePromise;
}

let pyProc = null;
let pyGeneration = 0; // защита от колбэков «умершей» генерации воркера
let pyReadyWait = null;
let pyLineWaiter = null;
let pyQueue = Promise.resolve(); // запросы строго по одному
let pyRequestId = 0;
let pyIdleTimer = null;
let rapidConsecutiveFailures = 0;
let rapidDisabled = false; // фиксируется после 2 сбоев подряд — до конца жизни сервиса

function killPyWorker(reason) {
  const proc = pyProc;
  pyProc = null;
  pyGeneration++;
  if (pyLineWaiter) {
    const w = pyLineWaiter;
    pyLineWaiter = null;
    w.reject(new Error("rapidocr-воркер остановлен"));
  }
  if (proc) {
    try { proc.kill(); } catch (err) { /* уже мёртв */ }
    console.log(`[ocr-service] rapidocr-воркер остановлен (${reason})`);
  }
}

function armPyIdleTimer() {
  if (pyIdleTimer) clearTimeout(pyIdleTimer);
  pyIdleTimer = setTimeout(() => {
    pyIdleTimer = null;
    killPyWorker("простой 10 минут");
  }, WORKER_IDLE_MS);
  // Таймер не должен мешать завершению процесса
  if (pyIdleTimer.unref) pyIdleTimer.unref();
}

/** Спавн python-воркера и ожидание строки ready. */
function spawnPyWorker(python) {
  killPyWorker("перезапуск");
  const gen = pyGeneration;
  const proc = spawn(python, [RAPIDOCR_WORKER_PY], { stdio: ["pipe", "pipe", "pipe"] });
  pyProc = proc;
  console.log(`[ocr-service] rapidocr-воркер запускается: ${python} rapidocr_worker.py`);

  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("rapidocr-воркер не подтвердил готовность за 60 с"));
      try { proc.kill("SIGKILL"); } catch (err) { /* уже мёртв */ }
    }, PY_READY_TIMEOUT_MS);
    if (timer.unref) timer.unref();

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

    const rl = readline.createInterface({ input: proc.stdout });
    rl.on("line", (line) => {
      if (gen !== pyGeneration) return;
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const msg = JSON.parse(trimmed);
        if (msg.event === "ready") {
          clearTimeout(timer);
          console.log(`[ocr-service] rapidocr готов (${msg.model})`);
          resolve();
          return;
        }
        if (msg.event === "fatal") {
          clearTimeout(timer);
          reject(new Error(String(msg.error || "фатальная ошибка rapidocr-воркера")));
          return;
        }
      } catch (err) {
        /* не-JSON строка в протоколе — игнорируем */
      }
      if (pyLineWaiter) {
        const w = pyLineWaiter;
        pyLineWaiter = null;
        w.resolve(trimmed);
      }
    });
  });

  pyReadyWait = ready;

  proc.stderr.setEncoding("utf8");
  proc.stderr.on("data", (chunk) => {
    const text = String(chunk).trim();
    if (text) console.log("[rapidocr-worker] " + text.split("\n").join("\n[rapidocr-worker] "));
  });

  ready.then(
    () => { if (gen === pyGeneration) engineLabel = "rapidocr"; },
    () => { /* сбой старта — обработает вызывающий */ },
  );

  return ready;
}

/** Один запрос к воркеру (внутри уже сериализованной очереди). */
function askPyWorker(gen, line) {
  const proc = pyProc;
  if (!proc || gen !== pyGeneration) {
    return Promise.reject(new Error("rapidocr-воркер недоступен"));
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pyLineWaiter = null;
      reject(new Error("таймаут запроса rapidocr (" + PY_REQ_TIMEOUT_MS + " мс)"));
      try { proc.kill("SIGKILL"); } catch (err) { /* уже мёртв */ }
    }, PY_REQ_TIMEOUT_MS);
    if (timer.unref) timer.unref();
    pyLineWaiter = {
      resolve: (l) => { clearTimeout(timer); resolve(l); },
      reject: (e) => { clearTimeout(timer); reject(e); },
    };
    try {
      proc.stdin.write(line);
    } catch (err) {
      clearTimeout(timer);
      reject(err);
    }
  });
}

/** Распознавание через RapidOCR; кидает исключение при любой проблеме. */
async function recognizeWithRapidOcr(imageBytes) {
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
  const line = JSON.stringify({ id, image: imageBytes.toString("base64") }) + "\n";

  // воркер обслуживает один запрос за раз — очередь строго последовательная
  const run = () => askPyWorker(gen, line);
  const reply = await (pyQueue = pyQueue.then(run, run));

  const parsed = JSON.parse(reply);
  if (parsed.event === "fatal") {
    throw new Error(String(parsed.error || "fatal rapidocr"));
  }
  if (parsed.id !== id) {
    throw new Error("нарушение протокола rapidocr-воркера (чужой id ответа)");
  }
  if (parsed.ok !== true) {
    throw new Error(String(parsed.error || "rapidocr вернул ошибку"));
  }

  const words = [];
  for (const w of parsed.words || []) {
    const text = String((w && w.text) || "");
    if (!text.trim()) continue;
    const box = {
      x0: Number(w.x0), y0: Number(w.y0),
      x1: Number(w.x1), y1: Number(w.y1),
      confidence: Number(w.confidence),
    };
    if (![box.x0, box.y0, box.x1, box.y1, box.confidence].every(Number.isFinite)) continue;
    words.push(Object.assign({ text }, box));
  }

  rapidConsecutiveFailures = 0;
  return { words, text: String(parsed.text || ""), engine: "rapidocr" };
}

/* ------------------------------------------------------------------ *
 * tesseract.js — фолбэк (код не менялся)
 * ------------------------------------------------------------------ */

let workerPromise = null;
let idleTimer = null;

function armIdleTimer() {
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
  // Таймер не должен мешать завершению процесса
  if (idleTimer.unref) idleTimer.unref();
}

function getWorker() {
  armIdleTimer();
  if (!workerPromise) {
    // tesseract.js лежит в app/node_modules — разрешается автоматически
    const { createWorker } = require("tesseract.js");
    workerPromise = createWorker(["rus", "eng"], 1, {
      langPath: LANG_DIR,
      cachePath: LANG_DIR,
      gzip: false,
      logger: () => {},
    });
  }
  return workerPromise;
}

async function recognizeWithTesseract(imageBytes) {
  armIdleTimer();
  const worker = await getWorker();
  console.log("[ocr-service] recognize: bytes=", imageBytes.length);

  const { data } = await worker.recognize(imageBytes);
  const d = data;

  const words = [];
  const blocks = d.blocks || [];
  for (const block of blocks) {
    for (const par of block.paragraphs || []) {
      for (const line of par.lines || []) {
        for (const w of line.words || []) {
          const text = String(w.text || "");
          if (!text.trim() || !w.bbox) continue;
          words.push({
            text,
            x0: w.bbox.x0,
            y0: w.bbox.y0,
            x1: w.bbox.x1,
            y1: w.bbox.y1,
            confidence: Number(w.confidence || 0),
          });
        }
      }
    }
  }

  // Fallback: плоский массив слов
  if (words.length === 0 && Array.isArray(d.words)) {
    for (const w of d.words) {
      const text = String((w && w.text) || "");
      if (!text.trim() || !w.bbox) continue;
      words.push({
        text,
        x0: w.bbox.x0,
        y0: w.bbox.y0,
        x1: w.bbox.x1,
        y1: w.bbox.y1,
        confidence: Number(w.confidence || 0),
      });
    }
  }

  return { words, text: String(d.text || ""), engine: "tesseract" };
}

/* ------------------------------------------------------------------ *
 * Общая точка входа: RapidOCR → tesseract.js
 * ------------------------------------------------------------------ */

async function recognizeImageBytes(imageBytes) {
  if (!rapidDisabled) {
    try {
      return await recognizeWithRapidOcr(imageBytes);
    } catch (err) {
      rapidConsecutiveFailures++;
      killPyWorker("сбой запроса");
      console.error(
        `[ocr-service] rapidocr недоступен (сбой ${rapidConsecutiveFailures}/2), фолбэк на tesseract.js:`,
        (err && err.message) || err,
      );
      if (rapidConsecutiveFailures >= 2) {
        rapidDisabled = true;
        engineLabel = "tesseract";
        console.log("[ocr-service] RapidOCR отключён после повторных сбоев — далее только tesseract.js");
      }
    }
  }
  return recognizeWithTesseract(imageBytes);
}

/* ------------------------------------------------------------------ *
 * HTTP
 * ------------------------------------------------------------------ */

const server = http.createServer((req, res) => {
  const sendJson = (code, obj) => {
    const body = JSON.stringify(obj);
    res.writeHead(code, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": Buffer.byteLength(body),
    });
    res.end(body);
  };

  if (req.method === "GET") {
    sendJson(200, { ok: true, service: "ocr", port: PORT, engine: engineLabel || undefined });
    return;
  }

  if (req.method === "POST" && req.url === "/ocr") {
    const isRawImage = (req.headers["content-type"] || "").startsWith("image/");
    let chunks = [];
    let size = 0;
    req.on("data", (c) => {
      chunks.push(c);
      size += c.length;
      if (size > 60 * 1024 * 1024) {
        sendJson(413, { error: "Слишком большое изображение" });
        req.destroy();
      }
    });
    req.on("end", async () => {
      try {
        let imageBytes;
        if (isRawImage) {
          // Бинарный режим: тело — само изображение, без base64
          imageBytes = Buffer.concat(chunks);
          if (imageBytes.length === 0) {
            sendJson(400, { error: "Пустое тело запроса" });
            return;
          }
        } else {
          // Обратная совместимость: JSON { image: dataURL }
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          const image = body && body.image;
          if (typeof image !== "string" || !image.startsWith("data:image/")) {
            sendJson(400, { error: "Ожидается dataURL изображения в поле image" });
            return;
          }
          imageBytes = Buffer.from(image.replace(/^data:image\/\w+;base64,/, ""), "base64");
        }
        const result = await recognizeImageBytes(imageBytes);
        sendJson(200, result);
      } catch (err) {
        console.error("[ocr-service] ошибка распознавания:", err);
        sendJson(500, {
          error: "Ошибка распознавания: " + String((err && err.message) || err),
        });
      }
    });
    return;
  }

  sendJson(404, { error: "Not found" });
});

if (!fs.existsSync(path.join(LANG_DIR, "rus.traineddata"))) {
  console.error("[ocr-service] НЕ найдены языковые модели в", LANG_DIR);
}

server.listen(PORT, "127.0.0.1", () => {
  console.log(
    `[ocr-service] запущен на порту ${PORT}, языки: rus+eng, модели: ${LANG_DIR} (воркер — по первому запросу)`
  );
});

// Фоновая проба python+rapidocr — к первому запросу выбор движка уже известен.
probeRapidOcrPython().then((python) => {
  engineLabel = python ? "rapidocr" : "tesseract";
  console.log(
    python
      ? `[ocr-service] RapidOCR доступен (${python}) — основной движок`
      : "[ocr-service] RapidOCR недоступен — распознавание через tesseract.js"
  );
});

// Чистое завершение: не оставлять python-воркер сиротой
for (const sig of ["SIGTERM", "SIGINT"]) {
  process.on(sig, () => {
    killPyWorker(sig);
    process.exit(0);
  });
}
process.on("exit", () => {
  if (pyProc) {
    try { pyProc.kill(); } catch (err) { /* уже мёртв */ }
  }
});
