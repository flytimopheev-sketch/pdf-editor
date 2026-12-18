import { PDFDocument, rgb, StandardFonts, degrees, PDFPage } from "pdf-lib";
import type { TextAnnotation, FragmentData } from "./pdf-store";

/** v2.1.4 (FIX 4): убрать подписи pdf-lib из метаданных — пользователь не
 *  должен видеть «pdf-lib (https://github.com/Hopding/pdf-lib)» в свойствах
 *  сохранённого файла (к тому же это утечка URL — против политики проекта). */
export function sanitizePdfMetadata(doc: PDFDocument): void {
  try { doc.setCreator(""); doc.setProducer(""); } catch { /* не критично */ }
}

/** Chunked base64 encoding — works for files of any size (unlike spread operator) */
export function uint8ArrayToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000; // 32KB chunks
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode.apply(null, Array.from(chunk));
  }
  return btoa(binary);
}

/** Decode base64 to Uint8Array */
export function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

// Map of common font names to pdf-lib standard fonts
export function getFontFamily(fontName: string): StandardFonts {
  // ВАЖНО: embedFont() ждёт ЗНАЧЕНИЕ enum ("Times-Roman"), а не ключ ("TimesRoman") —
  // иначе pdf-lib считает шрифт кастомным и требует fontkit.
  // v2.1.1 (пдф.txt п.3): популярные шрифты Windows и Linux/РЕД ОС сведены
  // к ближайшему стандартному шрифту PDF (serif → Times-Roman, sans →
  // Helvetica, mono → Courier) — встроенный текст остаётся корректным.
  const fontMap: Record<string, StandardFonts> = {
    // Windows
    "Times New Roman": StandardFonts.TimesRoman,
    "Arial": StandardFonts.Helvetica,
    "Calibri": StandardFonts.Helvetica,
    "Cambria": StandardFonts.TimesRoman,
    "Segoe UI": StandardFonts.Helvetica,
    "Tahoma": StandardFonts.Helvetica,
    "Verdana": StandardFonts.Helvetica,
    "Trebuchet MS": StandardFonts.Helvetica,
    "Georgia": StandardFonts.TimesRoman,
    "Impact": StandardFonts.Helvetica,
    "Comic Sans MS": StandardFonts.Courier,
    "Consolas": StandardFonts.Courier,
    "Courier New": StandardFonts.Courier,
    // Linux / РЕД ОС
    "Liberation Serif": StandardFonts.TimesRoman,
    "Liberation Sans": StandardFonts.Helvetica,
    "Liberation Mono": StandardFonts.Courier,
    "DejaVu Serif": StandardFonts.TimesRoman,
    "DejaVu Sans": StandardFonts.Helvetica,
    "DejaVu Sans Mono": StandardFonts.Courier,
    "PT Serif": StandardFonts.TimesRoman,
    "PT Sans": StandardFonts.Helvetica,
    "PT Mono": StandardFonts.Courier,
    "Noto Serif": StandardFonts.TimesRoman,
    "Noto Sans": StandardFonts.Helvetica,
    "Ubuntu": StandardFonts.Helvetica,
    // Классические (PDF)
    "Helvetica": StandardFonts.Helvetica,
    "Palatino": StandardFonts.TimesRoman,
    "Garamond": StandardFonts.TimesRoman,
    "Bookman": StandardFonts.TimesRoman,
  };
  return fontMap[fontName] || StandardFonts.Helvetica;
}

export function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
  if (!result) return { r: 0, g: 0, b: 0 };
  return {
    r: parseInt(result[1], 16) / 255,
    g: parseInt(result[2], 16) / 255,
    b: parseInt(result[3], 16) / 255,
  };
}

export async function exportPdf(
  originalPdfBytes: Uint8Array | ArrayBuffer,
  pageRotations: Record<number, number>,
  textAnnotations: TextAnnotation[],
  clipboardFragments: Array<{ fragment: FragmentData; pageIndex: number; x: number; y: number }>,
  removedPages: Set<number>
): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.load(originalPdfBytes);
  const pages = pdfDoc.getPages();

  // Apply rotations
  for (const [pageIndexStr, rotation] of Object.entries(pageRotations)) {
    const pageIndex = parseInt(pageIndexStr) - 1; // 1-indexed to 0-indexed
    if (pageIndex >= 0 && pageIndex < pages.length) {
      const page = pages[pageIndex];
      const currentRotation = page.getRotation().angle;
      page.setRotation(degrees(currentRotation + rotation));
    }
  }

  // Add text annotations
  for (const annotation of textAnnotations) {
    const pageIndex = annotation.pageIndex - 1;
    if (pageIndex >= 0 && pageIndex < pages.length) {
      const page = pages[pageIndex];
      const { width, height } = page.getSize();
      const fontFamily = getFontFamily(annotation.font);
      const font = await pdfDoc.embedFont(fontFamily);
      const color = hexToRgb(annotation.color);

      // Convert from canvas coordinates (top-left origin) to PDF coordinates (bottom-left origin)
      const pdfY = height - annotation.y;

      try {
        page.drawText(annotation.text, {
          x: annotation.x,
          y: pdfY - annotation.fontSize,
          size: annotation.fontSize,
          font,
          color: rgb(color.r, color.g, color.b),
        });
      } catch {
        // Skip if text drawing fails
      }
    }
  }

  // Embed fragments (pasted images)
  for (const item of clipboardFragments) {
    const pageIndex = item.pageIndex - 1;
    if (pageIndex >= 0 && pageIndex < pages.length) {
      const page = pages[pageIndex];
      const { width: pageWidth, height: pageHeight } = page.getSize();
      
      try {
        const imageBytes = Uint8Array.from(atob(item.fragment.imageData.split(",")[1] || ""), (c) => c.charCodeAt(0));
        const image = await pdfDoc.embedPng(imageBytes);
        
        const pdfY = pageHeight - item.y - (item.fragment.height / item.fragment.sourcePageHeight) * pageHeight;
        const scaledWidth = (item.fragment.width / item.fragment.sourcePageWidth) * pageWidth;
        const scaledHeight = (item.fragment.height / item.fragment.sourcePageHeight) * pageHeight;
        
        page.drawImage(image, {
          x: item.x,
          y: pdfY,
          width: scaledWidth,
          height: scaledHeight,
        });
      } catch {
        // Skip if image embedding fails
      }
    }
  }

  // v2.1.4 (FIX 4): чистим подписи pdf-lib перед сохранением
  sanitizePdfMetadata(pdfDoc);
  return pdfDoc.save();
}

export async function compressPdf(
  pdfBytes: Uint8Array | ArrayBuffer,
  quality: "low" | "medium" | "high" = "medium"
): Promise<Uint8Array> {
  // Load and re-save to clean up the PDF structure
  const pdfDoc = await PDFDocument.load(pdfBytes);
  
  // Remove metadata for compression
  pdfDoc.setTitle("");
  pdfDoc.setAuthor("");
  pdfDoc.setSubject("");
  pdfDoc.setKeywords([]);
  pdfDoc.setProducer("");
  pdfDoc.setCreator("");
  
  // Save with different compression settings
  const saveOptions = quality === "low" 
    ? { useObjectStreams: true } 
    : { useObjectStreams: true };
    
  return pdfDoc.save(saveOptions);
}

/**
 * Захват фрагмента канваса. Возвращает Promise<objectURL> —
 * Blob вместо base64 (ROADMAP п. 14: минус ~37 % памяти и ноль
 * копий строки). URL регистрируется в fragment-store реестре.
 */
export async function captureCanvasFragment(
  canvas: HTMLCanvasElement,
  x: number,
  y: number,
  width: number,
  height: number
): Promise<string> {
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";
  
  const imageData = ctx.getImageData(x, y, width, height);
  
  // Create a temporary canvas for the fragment
  const tempCanvas = document.createElement("canvas");
  tempCanvas.width = width;
  tempCanvas.height = height;
  const tempCtx = tempCanvas.getContext("2d");
  if (!tempCtx) return "";
  
  tempCtx.putImageData(imageData, 0, 0);
  
  const blob = await new Promise<Blob>((resolve, reject) =>
    tempCanvas.toBlob((b) => (b ? resolve(b) : reject(new Error("toBlob failed"))), "image/png")
  );
  const { registerBlobUrl } = await import("./fragment-store");
  return registerBlobUrl(blob);
}

export function pickColorFromCanvas(
  canvas: HTMLCanvasElement,
  x: number,
  y: number
): string {
  const ctx = canvas.getContext("2d");
  if (!ctx) return "#000000";
  
  const pixel = ctx.getImageData(x, y, 1, 1).data;
  const hex = "#" +
    pixel[0].toString(16).padStart(2, "0") +
    pixel[1].toString(16).padStart(2, "0") +
    pixel[2].toString(16).padStart(2, "0");
  
  return hex;
}
