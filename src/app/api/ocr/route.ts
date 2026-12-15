import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const maxDuration = 300;

/**
 * POST /api/ocr — прокси к OCR mini-service (порт 3011).
 *
 * Бинарный payload (ROADMAP п. 13): тело запроса — само изображение
 * (image/jpeg), без base64-обёртки в JSON. Тело пробрасывается в
 * OCR-сервис как есть (octet-stream): ноль промежуточных копий строки.
 *
 * tesseract.js не запускается внутри процесса Next (воркер-поток tesseract
 * рядом с next dev возвращает пустой результат), поэтому распознавание
 * выполняет отдельный сервис mini-services/ocr-service.
 *
 * Request:  image/jpeg (raw body)
 * Response: { words: [{ text, x0, y0, x1, y1, confidence }], text }
 */
const OCR_SERVICE_URL = "http://127.0.0.1:3011/ocr";

export async function POST(req: NextRequest) {
  try {
    const contentType = req.headers.get("content-type") || "";
    if (!contentType.startsWith("image/")) {
      return NextResponse.json(
        { error: "Ожидается изображение (Content-Type: image/*)" },
        { status: 400 },
      );
    }

    const imageBuffer = await req.arrayBuffer();

    const res = await fetch(OCR_SERVICE_URL, {
      method: "POST",
      headers: { "Content-Type": contentType },
      body: Buffer.from(imageBuffer),
      signal: AbortSignal.timeout(280_000),
      // Node fetch (undici) дублирует тело буфера минимально — это одна копия
      // против трёх при base64-JSON.
    } as RequestInit);

    const data = await res.json().catch(() => ({ error: "Некорректный ответ OCR-сервиса" }));
    if (!res.ok) {
      console.error("[api/ocr] ошибка сервиса:", data);
    }
    return NextResponse.json(data, { status: res.status });
  } catch (err) {
    console.error("[api/ocr] OCR-сервис недоступен:", err);
    return NextResponse.json(
      { error: "OCR-сервис недоступен: " + String(err instanceof Error ? err.message : err) },
      { status: 502 },
    );
  }
}
