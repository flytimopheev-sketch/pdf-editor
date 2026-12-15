/**
 * OCR-сервис для настольной сборки (Node.js, порт 3011).
 *
 * Аналог mini-services/ocr-service (bun), но на чистом Node http —
 * запускается из electron/main.js через ELECTRON_RUN_AS_NODE,
 * поэтому в системе не требуется ни bun, ни node.
 *
 * POST /ocr  { image: dataURL }  или  raw-тело image/* (бинарный режим)
 *   → { words: [{ text, x0, y0, x1, y1, confidence }], text }
 *
 * Бинарный режим (ROADMAP п. 13): клиент присылает JPEG как есть
 * (Content-Type: image/*), Buffer уходит прямо в tesseract.recognize —
 * без декодирования base64 и промежуточных копий строки.
 *
 * Языковые модели: <APP_DIR>/app/ocr-data (rus + eng), полностью офлайн.
 */

const http = require("http");
const path = require("path");
const fs = require("fs");

const PORT = Number(process.env.OCR_PORT || 3011);
const LANG_DIR = process.env.OCR_LANG_DIR ||
  path.resolve(__dirname, "ocr-data");

// Ленивый OCR: tesseract-воркер (WASM + модели — сотни МБ) создаётся по
// первому запросу и выгружается после простоя — в ждущем режиме приложение
// не держит память распознавания.
const WORKER_IDLE_MS = 10 * 60 * 1000; // 10 минут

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

async function recognizeImageBytes(bytes) {
  armIdleTimer();
  const worker = await getWorker();
  console.log("[ocr-service] recognize: bytes=", bytes.length);

  const { data } = await worker.recognize(bytes);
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

  return { words, text: String(d.text || "") };
}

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
    sendJson(200, { ok: true, service: "ocr", port: PORT });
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
