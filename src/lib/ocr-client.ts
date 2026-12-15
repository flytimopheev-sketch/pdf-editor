/**
 * Клиентская часть OCR: рендер страниц PDF в изображения и вызов
 * серверного API /api/ocr. Результаты приводятся к системе координат
 * PDF-страницы (y — от нижнего края, единицы PDF при scale=1) —
 * той же, что использует pdfjs getTextContent, поэтому поиск и
 * подсветка работают одинаково для текстового слоя и для OCR.
 *
 * Бинарный payload (ROADMAP п. 13): страница уходит как JPEG Blob
 * (Content-Type: image/jpeg) вместо base64-JSON. Это убирает ~5–6
 * копий изображения: dataURL-строку, JSON.stringify, парсинг на сервере
 * и обратное декодирование base64. В Electron страница уходит напрямую
 * в OCR-сервис через IPC main-процесса (мимо HTTP-прокси).
 */

import type { OcrWordItem } from "./pdf-store";

/** Рендер страницы в JPEG Blob (rotation 0 — базовая система координат документа) */
export async function renderPageForOcr(
  pdfJsDoc: { getPage: (n: number) => Promise<any> },
  pageNum: number,
  ocrScale = 2,
): Promise<{ blob: Blob; pageW: number; pageH: number; scale: number }> {
  const page = await pdfJsDoc.getPage(pageNum);
  const viewport = page.getViewport({ scale: ocrScale, rotation: 0 });

  const canvas = document.createElement("canvas");
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Не удалось создать canvas для OCR");

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport }).promise;

  const origViewport = page.getViewport({ scale: 1, rotation: 0 });

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error("Не удалось закодировать страницу для OCR"))),
      "image/jpeg",
      0.9,
    );
  });
  // Канвас больше не нужен — освобождаем сразу
  canvas.width = 0;
  canvas.height = 0;

  return { blob, pageW: origViewport.width, pageH: origViewport.height, scale: ocrScale };
}

export interface OcrApiResponse {
  words?: Array<{ text: string; x0: number; y0: number; x1: number; y1: number; confidence: number }>;
  error?: string;
}

interface ElectronApiLike {
  isElectron?: boolean;
  ensureOcr?: () => Promise<unknown>;
  ocrImage?: (bytes: Uint8Array) => Promise<OcrApiResponse>;
}

/** Распознать одну страницу (бинарный транспорт: Blob → octet-stream) */
export async function ocrPage(
  pdfJsDoc: { getPage: (n: number) => Promise<any> },
  pageNum: number,
): Promise<OcrWordItem[]> {
  const { blob, pageH, scale } = await renderPageForOcr(pdfJsDoc, pageNum);

  let data: OcrApiResponse;

  // Electron: OCR-сервис напрямую через main-процесс (ленивый старт по первому запросу)
  const api = (window as unknown as { electronAPI?: ElectronApiLike }).electronAPI;
  if (api?.isElectron && api.ocrImage) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    await api.ensureOcr?.();
    data = await api.ocrImage(bytes);
    if (data?.error) throw new Error(data.error);
  } else {
    // Web/разработка: бинарный POST в API-прокси
    const res = await fetch("/api/ocr", {
      method: "POST",
      headers: { "Content-Type": "image/jpeg" },
      body: blob,
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as OcrApiResponse;
      throw new Error(body.error || `Ошибка OCR (HTTP ${res.status})`);
    }
    data = (await res.json()) as OcrApiResponse;
  }

  // Пиксели изображения → единицы PDF (y от нижнего края, как у pdfjs)
  return (data.words ?? []).map((w) => ({
    text: w.text,
    x: w.x0 / scale,
    y: pageH - w.y1 / scale,
    width: (w.x1 - w.x0) / scale,
    height: (w.y1 - w.y0) / scale,
  }));
}
