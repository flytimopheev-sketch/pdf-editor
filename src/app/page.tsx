"use client";

import React, { useEffect, useRef, useCallback, useState } from "react";
import { PDFDocument, rgb, StandardFonts, degrees } from "pdf-lib";
import { usePdfEditorStore, type PlacedFragment, type EraserStroke, type DrawingStroke, type TextAnnotation, type MarkAnnotation, type StickyNote, type PageAdjustment, type OcrWordItem } from "@/lib/pdf-store";
import { ocrPage } from "@/lib/ocr-client";
// ROADMAP п. 3/5/6: слой внешних движков (Office→PDF, веб-страница→PDF,
// оптимизация сжатия qpdf/PyMuPDF). В веб-сборке клиент возвращает
// { available: false } — вызывающий код спокойно продолжает работу.
import {
  importOfficeDocument,
  webPageToPdf,
  optimizePdfBytes,
  onMenuOfficeImport,
  onMenuWebToPdf,
  type OptimizeLevel,
} from "@/lib/engines-client";
import { toast } from "@/hooks/use-toast";
import { Toolbar } from "@/components/pdf-editor/toolbar";
import { CanvasViewer } from "@/components/pdf-editor/canvas-viewer";
import { ThumbnailSidebar } from "@/components/pdf-editor/thumbnail-sidebar";
import { SaveAsDialog } from "@/components/pdf-editor/save-as-dialog";
// v2.1.6 (пдф.txt п.2/3): диалог сжатия и новогодняя тема (снегопад)
import { CompressDialog } from "@/components/pdf-editor/compress-dialog";
import { SnowfallOverlay } from "@/components/pdf-editor/snowfall-overlay";
import { StatusBar } from "@/components/pdf-editor/status-bar";
import { CommandPalette } from "@/components/pdf-editor/command-palette";
import { ShortcutsDialog, openShortcutsDialog } from "@/components/pdf-editor/shortcuts-dialog";
import { PropertiesDialog } from "@/components/pdf-editor/properties-dialog";
import { MenuBar } from "@/components/pdf-editor/menu-bar";
import { TabStrip } from "@/components/pdf-editor/tab-strip";
import { SettingsDialog } from "@/components/pdf-editor/settings-dialog";
import { AboutDialog } from "@/components/pdf-editor/about-dialog";
import { HelpDialog } from "@/components/pdf-editor/help-dialog";
import { applyColorModeToPageCanvas, hasColorMode } from "@/lib/color-mode";
import { recordRecent } from "@/lib/recents";
import { THEMES, applyTheme, getCurrentTheme } from "@/lib/themes";
import { requestSaveAs } from "@/lib/save-as";
import { t, useLang, getLang, setLang } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Badge } from "@/components/ui/badge";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Clipboard, Loader2, Crop, SunMedium, Printer, Contrast, Cpu, Globe,
} from "lucide-react";
import appPackage from "../../package.json";
import { wrapAnnotationLines } from "@/lib/text-metrics";
import { sampleEraserBackgroundColor, rectPerimeterPoints } from "@/lib/eraser-bg";
import { renderPageToCanvas, nearestRotation90 } from "@/lib/page-render";
import { applyFragmentEraserToImage } from "@/lib/fragment-erase";
import { pruneFragmentEraser } from "@/lib/pdf-store";
import { sanitizePdfMetadata } from "@/lib/pdf-utils";
// П.1/п.2 ROADMAP: нативное редактирование текста (движок + координатные хелперы)
import {
  applyNativeTextEdits,
  pdfRectToViewerRect,
  type NativeFallback,
} from "@/lib/pdf-text-edit";

/** Цвет {r,g,b} 0..1 → CSS rgb() для канвас-слоёв сохранения */
function nativeColorToCss(c: { r: number; g: number; b: number }): string {
  const ch = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255)));
  return `rgb(${ch(c.r)}, ${ch(c.g)}, ${ch(c.b)})`;
}

const FONT_MAP: Record<string, string> = {
  "Times New Roman": "TimesRoman",
  "Arial": "Helvetica",
  "Helvetica": "Helvetica",
  "Courier New": "Courier",
  "Georgia": "TimesRoman",
  "Verdana": "Helvetica",
  "Palatino": "TimesRoman",
  "Garamond": "TimesRoman",
  "Bookman": "TimesRoman",
  "Comic Sans MS": "Courier",
};

// Темы — общий модуль src/lib/themes.ts (v2.1.0: окно «Настройки»)

function hexToRgb(hex: string) {
  const r = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
  if (!r) return { r: 0, g: 0, b: 0 };
  return { r: parseInt(r[1], 16) / 255, g: parseInt(r[2], 16) / 255, b: parseInt(r[3], 16) / 255 };
}

function dataUrlToBytes(dataUrl: string): Uint8Array {
  const base64 = dataUrl.split(",")[1] || "";
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}


/**
 * П.28 (сохранение): цвет фона страницы под штрихом ластика.
 * v2.1.4 (FIX 1): алгоритм общий с экраном (src/lib/eraser-bg.ts).
 * v2.1.3 пробовал «моду цвета» — в плотном тексте кольцо сэмплов попадало
 * в анти-алиасные пиксели букв, мода загрязнялась и заплатка серела:
 * «на экране стирает чисто, а после сохранения серые пятна». Общий сэмплер
 * добавил фильтр сэмплов по яркости (95-й перцентиль), поэтому экран
 * и сохранение теперь дают один и тот же чистый цвет бумаги.
 */
function sampleEraserBgForSave(
  compCanvas: HTMLCanvasElement,
  points: Array<{ x: number; y: number }>,
  radiusPx: number,
  renderScale: number,
): string {
  const ctx = compCanvas.getContext("2d");
  if (!ctx || points.length === 0) return "rgb(255, 255, 255)";
  // Точки штриха — в координатах документа; сэмплер работает в пикселях канваса
  const pxPoints = points.map((p) => ({ x: p.x * renderScale, y: p.y * renderScale }));
  return sampleEraserBackgroundColor(ctx, compCanvas.width, compCanvas.height, pxPoints, radiusPx);
}

/** Auto-crop white edges from a canvas */
function autoCropCanvas(sourceCanvas: HTMLCanvasElement): HTMLCanvasElement {
  const ctx = sourceCanvas.getContext("2d");
  if (!ctx) return sourceCanvas;

  const w = sourceCanvas.width;
  const h = sourceCanvas.height;
  if (w === 0 || h === 0) return sourceCanvas;

  const imageData = ctx.getImageData(0, 0, w, h);
  const data = imageData.data;
  const threshold = 248;

  // Scan from top
  let top = h;
  for (let y = 0; y < h; y++) {
    let found = false;
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (data[i] < threshold || data[i + 1] < threshold || data[i + 2] < threshold) {
        top = y;
        found = true;
        break;
      }
    }
    if (found) break;
  }

  // Scan from bottom
  let bottom = 0;
  for (let y = h - 1; y >= 0; y--) {
    let found = false;
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (data[i] < threshold || data[i + 1] < threshold || data[i + 2] < threshold) {
        bottom = y + 1;
        found = true;
        break;
      }
    }
    if (found) break;
  }

  // Scan from left
  let left = w;
  for (let x = 0; x < w; x++) {
    let found = false;
    for (let y = top; y < bottom; y++) {
      const i = (y * w + x) * 4;
      if (data[i] < threshold || data[i + 1] < threshold || data[i + 2] < threshold) {
        left = x;
        found = true;
        break;
      }
    }
    if (found) break;
  }

  // Scan from right
  let right = 0;
  for (let x = w - 1; x >= 0; x--) {
    let found = false;
    for (let y = top; y < bottom; y++) {
      const i = (y * w + x) * 4;
      if (data[i] < threshold || data[i + 1] < threshold || data[i + 2] < threshold) {
        right = x + 1;
        found = true;
        break;
      }
    }
    if (found) break;
  }

  if (top >= bottom || left >= right) return sourceCanvas;

  const margin = 5;
  top = Math.max(0, top - margin);
  left = Math.max(0, left - margin);
  right = Math.min(w, right + margin);
  bottom = Math.min(h, bottom + margin);

  const cropW = right - left;
  const cropH = bottom - top;

  const cropped = document.createElement("canvas");
  cropped.width = cropW;
  cropped.height = cropH;
  const cropCtx = cropped.getContext("2d")!;
  cropCtx.drawImage(sourceCanvas, left, top, cropW, cropH, 0, 0, cropW, cropH);

  return cropped;
}

/** Центровая обрезка канваса до targetW×targetH (v2.1.7).
 *  «Тонкий поворот» (±1°) увеличивает канвас до описанного прямоугольника —
 *  обрезаем его обратно к исходному размеру страницы по центру. */
function centerCropCanvas(src: HTMLCanvasElement, targetW: number, targetH: number): HTMLCanvasElement {
  const w = Math.max(1, Math.min(targetW, src.width));
  const h = Math.max(1, Math.min(targetH, src.height));
  const sx = Math.floor((src.width - w) / 2);
  const sy = Math.floor((src.height - h) / 2);
  const out = document.createElement("canvas");
  out.width = w;
  out.height = h;
  const ctx = out.getContext("2d");
  if (!ctx) return src;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(src, sx, sy, w, h, 0, 0, w, h);
  return out;
}

/** Rotate a canvas by given degrees */
function rotateCanvas(sourceCanvas: HTMLCanvasElement, angleDeg: number): HTMLCanvasElement {
  const ctx = sourceCanvas.getContext("2d");
  if (!ctx) return sourceCanvas;

  const radians = (angleDeg * Math.PI) / 180;
  const cos = Math.abs(Math.cos(radians));
  const sin = Math.abs(Math.sin(radians));
  const newW = Math.ceil(sourceCanvas.width * cos + sourceCanvas.height * sin);
  const newH = Math.ceil(sourceCanvas.width * sin + sourceCanvas.height * cos);

  const rotCanvas = document.createElement("canvas");
  rotCanvas.width = newW;
  rotCanvas.height = newH;
  const rotCtx = rotCanvas.getContext("2d")!;
  rotCtx.fillStyle = "#ffffff";
  rotCtx.fillRect(0, 0, newW, newH);
  rotCtx.translate(newW / 2, newH / 2);
  rotCtx.rotate(radians);
  rotCtx.drawImage(sourceCanvas, -sourceCanvas.width / 2, -sourceCanvas.height / 2);

  return rotCanvas;
}

/** Render a single pdfjs page at high resolution */
async function renderPageHighRes(
  pdfJsDoc: any,
  pageNum: number,
  renderScale: number
): Promise<HTMLCanvasElement> {
  const page = await pdfJsDoc.getPage(pageNum);
  const viewport = page.getViewport({ scale: renderScale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Cannot get 2d context");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport }).promise;
  return canvas;
}

/** Render text annotation to PNG bytes — реальные метрики measureText (п.27) */
function renderTextToPng(annotation: { text: string; font: string; fontSize: number; color: string }): Uint8Array {
  const padding = 4;
  const fontCss = `${annotation.fontSize}px ${annotation.font}, sans-serif`;

  const measure = document.createElement("canvas").getContext("2d");
  if (!measure) return new Uint8Array(0);
  measure.font = fontCss;

  // Реальная ширина строки вместо оценки «0.55 × длина»
  let textWidth = 0;
  const rawLines = annotation.text.split("\n");
  for (const line of rawLines) {
    const w = measure.measureText(line).width;
    if (w > textWidth) textWidth = w;
  }
  const lineHeight = annotation.fontSize * 1.25;
  const textHeight = rawLines.length * lineHeight;

  const canvasW = Math.ceil(textWidth + padding * 2);
  const canvasH = Math.ceil(textHeight + padding * 2);

  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, canvasW);
  canvas.height = Math.max(1, canvasH);
  const ctx = canvas.getContext("2d");
  if (!ctx) return new Uint8Array(0);

  // Transparent background, text with specified color
  ctx.font = fontCss;
  ctx.fillStyle = annotation.color;
  ctx.textBaseline = "top";
  let ty = padding + annotation.fontSize * 0.15;
  for (const line of rawLines) {
    ctx.fillText(line, padding, ty);
    ty += lineHeight;
  }

  const dataUrl = canvas.toDataURL("image/png");
  return dataUrlToBytes(dataUrl);
}

/** Transform fragment coordinates between rotation spaces (for save) */
function transformCoordsForSave(
  fx: number, fy: number, fw: number, fh: number,
  fromRot: number, toRot: number,
  pw: number, ph: number
): { x: number; y: number; w: number; h: number } {
  if (fromRot === toRot) return { x: fx, y: fy, w: fw, h: fh };

  // Convert from viewport coords at fromRot to canonical PDF coords (TL origin, scale 1)
  let cx: number, cy: number;
  switch (fromRot) {
    case 0: cx = fx + fw / 2; cy = fy + fh / 2; break;
    case 90: cx = fy + fh / 2; cy = pw - (fx + fw / 2); break;
    case 180: cx = pw - (fx + fw / 2); cy = ph - (fy + fh / 2); break;
    case 270: cx = ph - (fy + fh / 2); cy = fx + fw / 2; break;
    default: return { x: fx, y: fy, w: fw, h: fh };
  }

  // Convert from canonical PDF coords to viewport coords at toRot
  let newX: number, newY: number, newW: number, newH: number;
  switch (toRot) {
    case 0: newX = cx - fw / 2; newY = cy - fh / 2; newW = fw; newH = fh; break;
    case 90: newX = ph - cy - fh / 2; newY = cx - fw / 2; newW = fh; newH = fw; break;
    case 180: newX = pw - cx - fw / 2; newY = ph - cy - fh / 2; newW = fw; newH = fh; break;
    case 270: newX = cy - fh / 2; newY = pw - cx - fw / 2; newW = fh; newH = fw; break;
    default: return { x: fx, y: fy, w: fw, h: fh };
  }

  return { x: newX, y: newY, w: newW, h: newH };
}

function wrapStickyText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const out: string[] = [];
  for (const rawLine of text.split("\n")) {
    if (!rawLine) {
      out.push("");
      continue;
    }
    let line = "";
    for (const word of rawLine.split(/\s+/)) {
      const test = line ? line + " " + word : word;
      if (ctx.measureText(test).width <= maxWidth || !line) {
        line = test;
      } else {
        out.push(line);
        line = word;
      }
    }
    out.push(line);
  }
  return out;
}

/** Draw a sticky note onto a canvas (same look as the editor overlay).
 *  v2.1.4 (FIX 3): нейтральный лаконичный стиль вместо «мультяшных»
 *  пастельных цветов — белая карточка, тонкая рамка zinc-200, светлая
 *  шапка zinc-50 с линией zinc-100, текст zinc-700. Поле note.color
 *  больше не влияет на вид (в данных остаётся ради совместимости undo). */
function drawStickyOnCanvas(ctx: CanvasRenderingContext2D, note: StickyNote, renderScale: number) {
  const x = note.x * renderScale;
  const y = note.y * renderScale;
  const w = note.width * renderScale;
  const h = Math.max(note.height, 80) * renderScale;
  const headerH = 17 * renderScale;
  const radius = 5 * renderScale;
  const pad = 6 * renderScale;

  const path = new Path2D();
  path.moveTo(x + radius, y);
  path.arcTo(x + w, y, x + w, y + h, radius);
  path.arcTo(x + w, y + h, x, y + h, radius);
  path.arcTo(x, y + h, x, y, radius);
  path.arcTo(x, y, x + w, y, radius);
  path.closePath();

  ctx.save();
  ctx.fillStyle = "#ffffff";
  ctx.fill(path);
  // Шапка не должна выступать за скруглённые углы — рисуем внутри clip'а
  ctx.clip(path);
  ctx.fillStyle = "#fafafa"; // zinc-50
  ctx.fillRect(x, y, w, headerH);
  ctx.fillStyle = "#f4f4f5"; // zinc-100
  ctx.fillRect(x, y + headerH, w, 1 * renderScale);
  ctx.restore();

  // Рамка поверх — после restore, чтобы не обрезалась clip'ом
  ctx.save();
  ctx.lineWidth = 1 * renderScale;
  ctx.strokeStyle = "#e4e4e7"; // zinc-200
  ctx.stroke(path);
  ctx.restore();

  ctx.save();
  ctx.fillStyle = "#3f3f46"; // zinc-700
  ctx.font = `${11 * renderScale}px Arial, sans-serif`;
  ctx.textBaseline = "top";
  const lines = wrapStickyText(ctx, note.text || "", w - pad * 2);
  let ty = y + headerH + pad * 0.5;
  for (const ln of lines) {
    if (ty > y + h - pad) break;
    ctx.fillText(ln, x + pad, ty);
    ty += 13 * renderScale;
  }
  ctx.restore();
}

interface CompositePageOptions {
  renderScale: number;
  rotation: number; // normalized total rotation for the viewport
  adjustment?: PageAdjustment | null;
  fragments?: PlacedFragment[];
  eraserStrokes?: EraserStroke[];
  /** v2.1.5 (пдф.txt п.5): ластик слоя — Record<fragmentId, EraserStroke[]>
   *  (штрихи в битмапных координатах фрагментов, стёртое — прозрачно) */
  fragmentEraser?: Record<string, EraserStroke[]>;
  drawingStrokes?: DrawingStroke[];
  textAnnotations?: TextAnnotation[];
  marks?: MarkAnnotation[];
  stickyNotes?: StickyNote[];
}

/**
 * Renders one PDF page and bakes every annotation "layer" onto it:
 * brightness/contrast → eraser → pen → marks → fragments → text → sticky notes.
 * Used by save, compress, auto-crop and crop-to-selection.
 */
async function compositePageCanvas(
  pdfJsDoc: any,
  pageNum: number,
  opts: CompositePageOptions
): Promise<HTMLCanvasElement> {
  const {
    renderScale, rotation,
    adjustment = null,
    fragments = [], eraserStrokes = [], fragmentEraser, drawingStrokes = [],
    textAnnotations = [], marks = [], stickyNotes = [],
  } = opts;

  const pdfjsPage = await pdfJsDoc.getPage(pageNum);
  // Учитываем /Rotate метаданные страницы: итоговый поворот = метаданные + пользовательский
  const baseRotation = ((pdfjsPage.rotate || 0) % 360 + 360) % 360;
  const effRotation = ((baseRotation + rotation) % 360 + 360) % 360;
  // v2.1.5 (пдф.txt п.1): произвольный угол через page-render.ts — прямой
  // getViewport({ rotation: effRotation }) у pdf.js 4.9 бросает
  // «Invalid rotation» для не-кратных 90° (тонкий поворот ±1°)
  const pageCanvas = await renderPageToCanvas(pdfjsPage, renderScale, effRotation);
  const origViewport = pdfjsPage.getViewport({ scale: 1, rotation: 0 });

  const compCanvas = document.createElement("canvas");
  compCanvas.width = pageCanvas.width;
  compCanvas.height = pageCanvas.height;
  const ctx = compCanvas.getContext("2d")!;

  // 1. Страница с яркостью/контрастом/режимом цвета (v2.1.0)
  {
    const filterParts: string[] = [];
    if (adjustment) {
      if (adjustment.brightness !== 0 || adjustment.contrast !== 0) {
        filterParts.push(
          `brightness(${1 + adjustment.brightness / 100}) contrast(${1 + adjustment.contrast / 100})`,
        );
      }
      if (hasColorMode(adjustment.colorMode)) {
        // Серый — точный CSS-фильтр; ч/б — приближённо (точная бинаризация ниже)
        filterParts.push(adjustment.colorMode === "gray" ? "grayscale(1)" : "grayscale(1) contrast(8)");
      }
    }
    if (filterParts.length > 0) ctx.filter = filterParts.join(" ");
  }
  ctx.drawImage(pageCanvas, 0, 0);
  ctx.filter = "none";
  // Точная бинаризация ч/б (до наложения слоёв — подписи сохраняют цвет)
  if (adjustment?.colorMode === "bw") {
    applyColorModeToPageCanvas(compCanvas, "bw");
  }

  // 2. Eraser strokes — маскировка цветом фона страницы (п.28),
  // interpolated for smooth coverage
  for (const stroke of eraserStrokes) {
    // v2.1.5 (пдф.txt п.2): прямоугольная заплатка «Удалить выделенный фрагмент» —
    // выделенная область заливается цветом бумаги (сэмплы по периметру)
    if (stroke.rect) {
      const radiusPx = Math.max(8, 12) * renderScale;
      ctx.fillStyle = sampleEraserBgForSave(
        compCanvas,
        rectPerimeterPoints(stroke.rect),
        radiusPx,
        renderScale,
      );
      ctx.fillRect(
        stroke.rect.x * renderScale,
        stroke.rect.y * renderScale,
        stroke.rect.width * renderScale,
        stroke.rect.height * renderScale,
      );
      continue;
    }
    if (stroke.points.length === 0) continue;
    const halfBrush = (stroke.brushSize / 2) * renderScale;
    // Цвет фона берём с краёв штриха на compCanvas (пейдж уже нарисован)
    ctx.fillStyle = sampleEraserBgForSave(compCanvas, stroke.points, halfBrush, renderScale);
    for (let j = 0; j < stroke.points.length; j++) {
      const px = stroke.points[j].x * renderScale;
      const py = stroke.points[j].y * renderScale;
      ctx.beginPath();
      ctx.arc(px, py, halfBrush, 0, Math.PI * 2);
      ctx.fill();
      if (j < stroke.points.length - 1) {
        const p1x = stroke.points[j].x * renderScale;
        const p1y = stroke.points[j].y * renderScale;
        const p2x = stroke.points[j + 1].x * renderScale;
        const p2y = stroke.points[j + 1].y * renderScale;
        const dist = Math.sqrt((p2x - p1x) ** 2 + (p2y - p1y) ** 2);
        const step = Math.max(halfBrush * 0.3, 1);
        const steps = Math.ceil(dist / step);
        for (let si = 1; si < steps; si++) {
          const t = si / steps;
          ctx.beginPath();
          ctx.arc(p1x + (p2x - p1x) * t, p1y + (p2y - p1y) * t, halfBrush, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  }

  // 3. Pen strokes + кисти в стиле Photoshop (осветление/затемнение/сглаживание)
  for (const stroke of drawingStrokes) {
    if (stroke.points.length < 2) continue;
    const kind = stroke.kind || "pen";

    if (kind === "smooth") {
      // Сглаживание: блюр содержимого compCanvas под штрихом через маску
      const radius = Math.max(2, stroke.width * renderScale * 0.5);
      const blur = document.createElement("canvas");
      blur.width = compCanvas.width;
      blur.height = compCanvas.height;
      const bctx = blur.getContext("2d");
      if (bctx) {
        bctx.filter = `blur(${radius}px)`;
        bctx.drawImage(compCanvas, 0, 0);
        bctx.filter = "none";
        // Маска штриха
        const mask = document.createElement("canvas");
        mask.width = compCanvas.width;
        mask.height = compCanvas.height;
        const mctx = mask.getContext("2d");
        if (mctx) {
          mctx.strokeStyle = "#ffffff";
          mctx.lineWidth = stroke.width * renderScale;
          mctx.lineCap = "round";
          mctx.lineJoin = "round";
          mctx.beginPath();
          mctx.moveTo(stroke.points[0].x * renderScale, stroke.points[0].y * renderScale);
          for (let j = 1; j < stroke.points.length; j++) {
            mctx.lineTo(stroke.points[j].x * renderScale, stroke.points[j].y * renderScale);
          }
          mctx.stroke();
          bctx.globalCompositeOperation = "destination-in";
          bctx.drawImage(mask, 0, 0);
          bctx.globalCompositeOperation = "source-over";
          ctx.drawImage(blur, 0, 0);
        }
      }
      continue;
    }

    ctx.save();
    if (kind === "lighten" || kind === "darken") {
      ctx.strokeStyle = kind === "lighten" ? "rgba(255, 255, 255, 0.30)" : "rgba(0, 0, 0, 0.30)";
      ctx.lineWidth = stroke.width * renderScale * 1.8;
    } else {
      ctx.strokeStyle = stroke.color;
      ctx.lineWidth = stroke.width * renderScale;
    }
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(stroke.points[0].x * renderScale, stroke.points[0].y * renderScale);
    for (let j = 1; j < stroke.points.length; j++) {
      ctx.lineTo(stroke.points[j].x * renderScale, stroke.points[j].y * renderScale);
    }
    ctx.stroke();
    ctx.restore();
  }

  // 4. Marks (highlight / underline / strikethrough)
  for (const mark of marks) {
    const mx = mark.x * renderScale;
    const my = mark.y * renderScale;
    const mw = mark.width * renderScale;
    const mh = mark.height * renderScale;
    ctx.save();
    if (mark.tool === "highlight") {
      ctx.fillStyle = mark.color || "rgba(250, 204, 21, 0.4)";
      ctx.globalAlpha = 0.4;
      ctx.fillRect(mx, my, mw, mh);
    } else if (mark.tool === "underline") {
      ctx.strokeStyle = mark.color || "#000000";
      ctx.lineWidth = 2 * renderScale;
      ctx.beginPath();
      ctx.moveTo(mx, my + mh);
      ctx.lineTo(mx + mw, my + mh);
      ctx.stroke();
    } else if (mark.tool === "strikethrough") {
      ctx.strokeStyle = mark.color || "#000000";
      ctx.lineWidth = 2 * renderScale;
      ctx.beginPath();
      ctx.moveTo(mx, my + mh / 2);
      ctx.lineTo(mx + mw, my + mh / 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  // 5. Fragments — position transformed + image rotated to match page rotation
  const pw = origViewport.width;
  const ph = origViewport.height;
  for (const fp of fragments) {
    try {
      const img = new Image();
      img.src = fp.fragment.imageData;
      await new Promise<void>((res) => {
        img.onload = () => res();
        img.onerror = () => res();
      });
      if (img.naturalWidth === 0) continue;

      // v2.1.5 (пдф.txt п.5): ластик слоя — штрихи в битмапе фрагмента;
      // стёртые пиксели прозрачны (destination-out), документ виден сквозь них
      const fragStrokes = fragmentEraser?.[fp.id];
      let drawImg: HTMLImageElement | HTMLCanvasElement = img;
      if (fragStrokes && fragStrokes.length > 0) {
        drawImg = applyFragmentEraserToImage(img, fragStrokes, fp.fragment.width, fp.fragment.height);
      }

      const placedRot = ((fp.placedRotation || 0) % 360 + 360) % 360;
      let drawX = fp.x;
      let drawY = fp.y;
      let drawW = fp.width;
      let drawH = fp.height;

      // Координаты фрагмента хранятся в системе viewport с эффективным поворотом
      // (метаданные /Rotate + пользовательский) на момент размещения
      const effPlacedRot = ((baseRotation + placedRot) % 360 + 360) % 360;
      if (effPlacedRot !== effRotation) {
        const t = transformCoordsForSave(fp.x, fp.y, fp.width, fp.height, effPlacedRot, effRotation, pw, ph);
        drawX = t.x;
        drawY = t.y;
        drawW = t.w;
        drawH = t.h;
      }

      const deltaRot = ((effRotation - effPlacedRot) % 360 + 360) % 360;
      if (deltaRot !== 0 && deltaRot % 90 === 0) {
        ctx.save();
        ctx.translate(
          drawX * renderScale + (drawW * renderScale) / 2,
          drawY * renderScale + (drawH * renderScale) / 2
        );
        ctx.rotate((deltaRot * Math.PI) / 180);
        ctx.drawImage(
          drawImg,
          -(drawW * renderScale) / 2,
          -(drawH * renderScale) / 2,
          drawW * renderScale,
          drawH * renderScale
        );
        ctx.restore();
      } else {
        ctx.drawImage(
          drawImg,
          drawX * renderScale,
          drawY * renderScale,
          drawW * renderScale,
          drawH * renderScale
        );
      }
    } catch (err) {
      console.warn("Не удалось встроить фрагмент:", err);
    }
  }

  // 6. Text annotations — автоперенос по ширине страницы (п.27)
  // v2.1.3 (пдф.txt п.2): textBaseline="top" — текст начинается ТОЧНО в точке
  // клика (верхний левый угол), как в редакторе и как в renderTextToPng.
  // Раньше базовая линия была в точке клика и текст «уезжал» на строку выше.
  for (const a of textAnnotations) {
    ctx.save();
    ctx.font = `${a.fontSize * renderScale}px ${a.font}, sans-serif`;
    ctx.fillStyle = a.color;
    ctx.textBaseline = "top";
    ctx.globalAlpha = 0.8;
    const maxWidth = Math.max(40, pw * renderScale - a.x * renderScale - 4);
    const lines = wrapAnnotationLines(ctx, a.text, maxWidth);
    let ty = a.y * renderScale;
    const lineHeight = a.fontSize * renderScale * 1.25;
    for (const line of lines) {
      ctx.fillText(line, a.x * renderScale, ty);
      ty += lineHeight;
    }
    ctx.restore();
  }

  // 7. Sticky notes
  for (const note of stickyNotes) {
    drawStickyOnCanvas(ctx, note, renderScale);
  }

  // v2.1.7 (пдф.txt п.1): «тонкий поворот» (±1°) при сохранении больше не
  // меняет размер страницы. Раньше сохранялся весь описанный прямоугольник
  // повёрнутой страницы: A4 595×842 превращался в 610×852 с белыми
  // клиньями по углам — выглядело так, будто «поворот на 1° не работает».
  // Теперь приводим страницу к исходному размеру (размерам при ближайшем
  // кратном 90° угле) центровой обрезкой: содержимое остаётся повёрнутым,
  // геометрия файла — как у оригинала.
  if (rotation !== 0 && effRotation % 90 !== 0) {
    const q90 = nearestRotation90(effRotation);
    const baseViewport = pdfjsPage.getViewport({ scale: 1, rotation: q90 });
    return centerCropCanvas(
      compCanvas,
      Math.round(baseViewport.width * renderScale),
      Math.round(baseViewport.height * renderScale),
    );
  }

  return compCanvas;
}

/**
 * Сборка итогового PDF: все слои (рисунок, текст, ластик, повороты и т.д.)
 * вшиваются в документ. Файл собирается ЛЕНИВО — только после того,
 * как пользователь подтвердил сохранение в диалоге «Сохранить как».
 */
async function buildPdfBlob(targetSource: "primary" | "secondary"): Promise<Blob> {
  const s = usePdfEditorStore.getState();
  const pdfBytes = targetSource === "primary" ? s.pdfFile : s.secondaryPdfFile;
  const rotations = targetSource === "primary" ? s.pageRotations : {};
  const annotations = s.textAnnotations.filter((a) => a.source === targetSource);
  const fragments = s.placedFragments.filter((f) => f.source === targetSource);
  const eraserStrokes = s.eraserStrokes.filter((st) => st.source === targetSource);
  const drawingStrokes = s.drawingStrokes.filter((st) => st.source === targetSource);
  const markAnnotations = s.markAnnotations.filter((m) => m.source === targetSource);
  const stickyNotes = s.stickyNotes.filter((n) => n.source === targetSource);
  const adjustments = targetSource === "primary" ? s.pageAdjustments : {};
  // v2.1.5 (пдф.txt п.5): ластик слоя — весь рекорд (ключи = id фрагментов,
  // composite берёт штрихи по fp.id)
  const fragmentEraser = s.fragmentEraser;
  const pdfJsDoc = targetSource === "primary" ? s.pdfJsDoc : s.secondaryPdfJsDoc;

  if (!pdfBytes || !pdfJsDoc) throw new Error("Документ не открыт");

  // ══ П.1/п.2 ROADMAP: НАТИВНЫЕ ПРАВКИ ТЕКСТА ══
  // До растеризации/копирования страниц правки применяются к ИСХОДНЫМ
  // байтам документа (пересборка content stream). Страницы, где после
  // этого нет оверлеев, копируются «как есть» и остаются векторными —
  // текст в файле действительно заменён, а не нарисован поверх картинки.
  // Учитываются только правки, привязанные к текущим байтам (pdfFileRef):
  // после структурных операций (склейка/обрезка/удаление страниц) устаревшие
  // правки отбрасываются, а после undo, вернувшего те же байты, живут снова.
  const nativeRecords = targetSource === "primary"
    ? s.nativeTextEdits.filter((r) => r.pdfFileRef === s.pdfFile)
    : [];
  let effectiveBytes = pdfBytes;
  let nativeFallbacks: NativeFallback[] = [];
  if (nativeRecords.length > 0) {
    try {
      const nativeRes = await applyNativeTextEdits(pdfBytes, nativeRecords);
      effectiveBytes = nativeRes.bytes;
      nativeFallbacks = nativeRes.fallback;
    } catch (err) {
      // Движок не бросает исключений, но перестрахуемся: без нативных правок
      // документ сохраняется как раньше (правки уходят в fallback ниже)
      console.warn("Нативные правки текста не применены:", err);
    }
  }
  const nativeBytesChanged = effectiveBytes !== pdfBytes;

  // Для растеризации страниц нужен pdf.js-документ из ПРАВЛЕННЫХ байтов —
  // иначе в JPEG уйдёт исходный (неправленный) текст. Временный документ
  // создаётся только если байты действительно менялись.
  let renderJsDoc: any = pdfJsDoc;
  let tempJsDoc: { destroy?: () => void } | null = null;

  try {
    if (nativeBytesChanged) {
      try {
        const pdfjsLib = await import("pdfjs-dist");
        pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
          "pdfjs-dist/build/pdf.worker.min.mjs",
          import.meta.url,
        ).toString();
        tempJsDoc = await pdfjsLib.getDocument({ data: effectiveBytes.slice() }).promise;
        renderJsDoc = tempJsDoc;
      } catch (err) {
        // Не смогли открыть правленные байты для рендера — растеризация
        // пойдёт по оригиналу (нативные правки останутся в векторных копиях)
        console.warn("Рендер правленных байтов недоступен:", err);
        renderJsDoc = pdfJsDoc;
      }
    }

    const pdfDoc = await PDFDocument.load(effectiveBytes);
    const newDoc = await PDFDocument.create();
    const renderScale = 3; // High quality (~216 DPI)
    const pageCount = pdfJsDoc.numPages;
    // Respect manual page order for the primary document
    const order =
      targetSource === "primary" && s.pageOrder.length === pageCount
        ? s.pageOrder
        : Array.from({ length: pageCount }, (_, i) => i + 1);

    for (const i of order) {
      const rot = rotations[i] || 0;
      const normalizedRot = ((rot % 360) + 360) % 360;
      const pageFragments = fragments.filter((f) => f.pageIndex === i);
      const pageEraserStrokes = eraserStrokes.filter((st) => st.pageIndex === i);
      const pageDrawingStrokes = drawingStrokes.filter((st) => st.pageIndex === i);
      const pageAnnotations = annotations.filter((a) => a.pageIndex === i);
      const pageMarks = markAnnotations.filter((m) => m.pageIndex === i);
      const pageStickyNotes = stickyNotes.filter((n) => n.pageIndex === i);
      const pageAdj = adjustments[i];

      // ══ П.2: FALLBACK-правки нативного текста этой страницы ══
      // Движок не смог переписать текст нативно (некодируемые символы или
      // смена гарнитуры) — исходный текст в потоке НЕ тронут. Закрываем его
      // заплаткой цвета фона (механизм ластика) и рисуем новый текст
      // оверлеем (механизм текстового слоя) через compositePageCanvas.
      const pageFallbacks = nativeFallbacks.filter((f) => f.page === i);
      const nativePatchRects: EraserStroke[] = [];
      const nativeOverlayTexts: TextAnnotation[] = [];
      if (pageFallbacks.length > 0) {
        try {
          const pdfjsPage = await renderJsDoc.getPage(i);
          const baseRot = ((pdfjsPage.rotate || 0) % 360 + 360) % 360;
          const effRot = ((baseRot + normalizedRot) % 360 + 360) % 360;
          const plPage = pdfDoc.getPage(i - 1);
          const { width: mbw, height: mbh } = plPage.getSize();
          for (const f of pageFallbacks) {
            // Заплатка: блок исходного текста (origX/origY) с запасом на
            // выносные элементы — прямоугольная заплатка ластика
            const pad = Math.max(1, f.obj.size * 0.1);
            const patch = pdfRectToViewerRect(
              f.obj.origX - pad,
              f.obj.origY - f.obj.size * 0.3,
              f.obj.width + 2 * pad,
              f.obj.size * 1.35,
              effRot, mbw, mbh,
            );
            nativePatchRects.push({
              id: `ntf-${f.id}`,
              source: targetSource,
              pageIndex: i,
              points: [],
              brushSize: 0,
              rect: { x: patch.x, y: patch.y, width: patch.w, height: patch.h },
            });
            // Оверлей-текст: ЗАПРОШЕННЫЙ текст на запрошенной позиции (x/y);
            // textBaseline="top" — отступ ~0.8 кегля возвращает базовую линию
            const baseView = pdfRectToViewerRect(f.obj.x, f.obj.y, 0, 0, effRot, mbw, mbh);
            nativeOverlayTexts.push({
              id: `ntf-t-${f.id}`,
              source: targetSource,
              pageIndex: i,
              x: baseView.x,
              y: baseView.y - f.obj.size * 0.8,
              text: f.obj.text,
              font: s.currentFont,
              fontSize: f.obj.size,
              color: nativeColorToCss(f.obj.colorRGB),
            });
          }
        } catch (err) {
          // Без координат страницы fallback не синтезировать — молча пропускаем
          console.warn("Fallback нативной правки не синтезирован:", err);
        }
      }

      const hasModifications =
        pageFragments.length > 0 ||
        pageEraserStrokes.length > 0 ||
        pageDrawingStrokes.length > 0 ||
        pageAnnotations.length > 0 ||
        pageMarks.length > 0 ||
        pageStickyNotes.length > 0 ||
        nativePatchRects.length > 0 ||
        nativeOverlayTexts.length > 0 ||
        normalizedRot !== 0 ||
        !!pageAdj;

      if (hasModifications) {
        // === IMAGE MODE: render page and bake all annotation layers ===
        const compCanvas = await compositePageCanvas(renderJsDoc, i, {
          renderScale,
          rotation: normalizedRot,
          adjustment: pageAdj || null,
          fragments: pageFragments,
          eraserStrokes: [...pageEraserStrokes, ...nativePatchRects],
          fragmentEraser,
          drawingStrokes: pageDrawingStrokes,
          textAnnotations: [...pageAnnotations, ...nativeOverlayTexts],
          marks: pageMarks,
          stickyNotes: pageStickyNotes,
        });

        // Сохраняем страницу целиком — размеры итоговой страницы всегда
        // совпадают с оригиналом (при повороте ширина/высота меняются местами
        // автоматически за счёт viewport). Никакой обрезки пустых полей.
        const finalCanvas = compCanvas;

        // v2.1.4 (FIX 1): 0.95 вместо 0.92 — меньше артефактов сжатия (звон)
        // вокруг заплаток ластика на страницах с текстом.
        const jpgDataUrl = finalCanvas.toDataURL("image/jpeg", 0.95);
        const jpgBytes = dataUrlToBytes(jpgDataUrl);
        const pageW = finalCanvas.width / renderScale;
        const pageH = finalCanvas.height / renderScale;
        const newPage = newDoc.addPage([pageW, pageH]);
        const img = await newDoc.embedJpg(jpgBytes);
        newPage.drawImage(img, { x: 0, y: 0, width: pageW, height: pageH });
      } else {
        // No modifications — copy page as-is from original PDF (preserves vector content)
        const [copiedPage] = await newDoc.copyPages(pdfDoc, [i - 1]);
        newDoc.addPage(copiedPage);
      }
    }

    // v2.1.4 (FIX 4): не оставляем подписи pdf-lib в метаданных файла
    sanitizePdfMetadata(newDoc);
    const saved = await newDoc.save();
    return new Blob([saved as unknown as BlobPart], { type: "application/pdf" });
  } catch (err) {
    console.error("Ошибка сохранения:", err);
    throw new Error("Не удалось собрать PDF: " + String(err));
  } finally {
    // Временный pdf.js-документ правленных байтов больше не нужен
    if (tempJsDoc) {
      try {
        tempJsDoc.destroy?.();
      } catch {
        // уже освобождён — не критично
      }
    }
  }
}

/** Список страниц для экспорта: выделенные (в порядке документа) или все */
function getExportPages(s: {
  pdfJsDoc: { numPages: number } | null;
  totalPages: number;
  pageOrder: number[];
  pageSelections: number[];
}): { pages: number[]; hint: string } {
  const pageCount = s.pdfJsDoc?.numPages ?? s.totalPages;
  const order =
    s.pageOrder.length === pageCount
      ? s.pageOrder
      : Array.from({ length: pageCount }, (_, i) => i + 1);
  if (s.pageSelections.length > 0) {
    const sel = new Set(s.pageSelections);
    const pages = order.filter((p) => sel.has(p));
    return { pages, hint: `выбранные страницы: ${pages.join(", ")}` };
  }
  return { pages: order, hint: `все страницы (${pageCount})` };
}

/** Visual auto-crop: apply rotation + crop, then replace the PDF bytes.
 *  Pushes a history layer — fully reversible via Undo. */
async function autoCropCurrentPage() {
  const s = usePdfEditorStore.getState();
  const { pdfFile, pdfJsDoc, currentPage, pageRotations } = s;
  if (!pdfFile || !pdfJsDoc) return;

  const rot = pageRotations[currentPage] || 0;
  const normalizedRot = ((rot % 360) + 360) % 360;

  if (normalizedRot === 0) {
    alert("Нет поворота на текущей странице. Сначала поверните страницу на 1° или больше.");
    return;
  }

  // Layer BEFORE the destructive operation (includes old pdf bytes)
  s.pushHistory("Обрезка краёв страницы");
  s.setIsProcessing(true);
  try {
    const pdfjsLib = await import("pdfjs-dist");
    pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
      "pdfjs-dist/build/pdf.worker.min.mjs",
      import.meta.url
    ).toString();

    const origPdfLib = await PDFDocument.load(pdfFile);
    const renderScale = 3;
    const newDoc = await PDFDocument.create();
    const st = usePdfEditorStore.getState();

    for (let i = 1; i <= pdfJsDoc.numPages; i++) {
      const normRot = (((st.pageRotations[i] || 0) % 360) + 360) % 360;

      if (i === currentPage) {
        // Bake all annotation layers, then crop white edges
        const compCanvas = await compositePageCanvas(pdfJsDoc, i, {
          renderScale,
          rotation: normRot,
          adjustment: st.pageAdjustments[i] || null,
          fragments: st.placedFragments.filter((f) => f.source === "primary" && f.pageIndex === i),
          eraserStrokes: st.eraserStrokes.filter((e) => e.source === "primary" && e.pageIndex === i),
          fragmentEraser: st.fragmentEraser,
          drawingStrokes: st.drawingStrokes.filter((d) => d.source === "primary" && d.pageIndex === i),
          textAnnotations: st.textAnnotations.filter((a) => a.source === "primary" && a.pageIndex === i),
          marks: st.markAnnotations.filter((m) => m.source === "primary" && m.pageIndex === i),
          stickyNotes: st.stickyNotes.filter((n) => n.source === "primary" && n.pageIndex === i),
        });
        const cropped = autoCropCanvas(compCanvas);

        const jpgDataUrl = cropped.toDataURL("image/jpeg", 0.92);
        const jpgBytes = dataUrlToBytes(jpgDataUrl);
        const pageW = cropped.width / renderScale;
        const pageH = cropped.height / renderScale;
        const newPage = newDoc.addPage([pageW, pageH]);
        const img = await newDoc.embedJpg(jpgBytes);
        newPage.drawImage(img, { x: 0, y: 0, width: pageW, height: pageH });
      } else if (normRot !== 0 && normRot % 90 !== 0) {
        // Non-90 rotated page — render as image
        const compCanvas = await compositePageCanvas(pdfJsDoc, i, {
          renderScale,
          rotation: normRot,
          adjustment: st.pageAdjustments[i] || null,
        });
        const cropped = autoCropCanvas(compCanvas);
        const jpgDataUrl = cropped.toDataURL("image/jpeg", 0.92);
        const jpgBytes = dataUrlToBytes(jpgDataUrl);
        const pageW = cropped.width / renderScale;
        const pageH = cropped.height / renderScale;
        const newPage = newDoc.addPage([pageW, pageH]);
        const img = await newDoc.embedJpg(jpgBytes);
        newPage.drawImage(img, { x: 0, y: 0, width: pageW, height: pageH });
      } else {
        // Copy page from original PDF
        const [copiedPage] = await newDoc.copyPages(origPdfLib, [i - 1]);
        const newPage = newDoc.addPage(copiedPage);
        if (normRot !== 0) {
          const curRot = newPage.getRotation().angle;
          newPage.setRotation(degrees(curRot + normRot));
        }
      }
    }

    // v2.1.4 (FIX 4): чистим метаданные pdf-lib
    sanitizePdfMetadata(newDoc);
    const saved = await newDoc.save();
    const newBytes = new Uint8Array(saved);

    // Reload the PDF
    const doc = await pdfjsLib.getDocument({ data: newBytes.slice() }).promise;
    const totalPages = doc.numPages;
    const pageOrder = Array.from({ length: totalPages }, (_, i) => i + 1);
    const cur = usePdfEditorStore.getState();
    const cropPage = currentPage;

    // Clear only the cropped page's annotations (they are baked into the image now);
    // other pages keep their layers
    const keepPrimary = <T extends { source: string; pageIndex: number }>(arr: T[]) =>
      arr.filter((a) => a.source !== "primary" || a.pageIndex !== cropPage);

    // v2.1.5: слои фрагментов вшитой страницы уходят вместе с фрагментами
    const keptFragmentsAfterCrop = keepPrimary(cur.placedFragments);

    const newAdjustments = { ...cur.pageAdjustments };
    delete newAdjustments[cropPage];
    const newRotations = { ...cur.pageRotations };
    delete newRotations[cropPage];

    usePdfEditorStore.setState({
      pdfFile: newBytes,
      pdfJsDoc: doc,
      totalPages,
      docVersion: cur.docVersion + 1,
      pageOrder,
      currentPage: Math.min(cur.currentPage, totalPages),
      pageRotations: newRotations,
      textAnnotations: keepPrimary(cur.textAnnotations),
      placedFragments: keptFragmentsAfterCrop,
      fragmentEraser: pruneFragmentEraser(cur.fragmentEraser, keptFragmentsAfterCrop),
      eraserStrokes: keepPrimary(cur.eraserStrokes),
      drawingStrokes: keepPrimary(cur.drawingStrokes),
      markAnnotations: keepPrimary(cur.markAnnotations),
      stickyNotes: keepPrimary(cur.stickyNotes),
      pageAdjustments: newAdjustments,
      isProcessing: false,
    });
    // П.17: битмапы прежних байтов не нужны
    const { invalidatePageCache } = await import("@/lib/pdf-cache");
    invalidatePageCache("primary");
  } catch (err) {
    console.error("Ошибка обрезки:", err);
    alert("Ошибка при обрезке краёв: " + String(err));
    s.setIsProcessing(false);
  }
}

/** Crop the current page to the captured fragment selection.
 *  Pushes a history layer — fully reversible via Undo. */
async function cropToSelection() {
  const s = usePdfEditorStore.getState();
  const frag = s.selectedFragment;
  if (!frag || !s.pdfFile || !s.pdfJsDoc) return;

  const pageIdx = frag.sourcePageIndex;
  if (!pageIdx || pageIdx < 1 || pageIdx > s.totalPages) {
    alert("Фрагмент относится к другой странице или документу.");
    return;
  }

  s.pushHistory("Обрезка до выделения");
  s.setIsProcessing(true);
  try {
    const pdfjsLib = await import("pdfjs-dist");
    pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
      "pdfjs-dist/build/pdf.worker.min.mjs",
      import.meta.url
    ).toString();

    const origPdfLib = await PDFDocument.load(s.pdfFile);
    const renderScale = 3;
    const newDoc = await PDFDocument.create();
    const st = usePdfEditorStore.getState();

    for (let i = 1; i <= s.pdfJsDoc.numPages; i++) {
      const normRot = (((st.pageRotations[i] || 0) % 360) + 360) % 360;

      if (i === pageIdx) {
        // Bake annotation layers, then slice to the selected rect
        const compCanvas = await compositePageCanvas(s.pdfJsDoc, i, {
          renderScale,
          rotation: normRot,
          adjustment: st.pageAdjustments[i] || null,
          fragments: st.placedFragments.filter((f) => f.source === "primary" && f.pageIndex === i),
          eraserStrokes: st.eraserStrokes.filter((e) => e.source === "primary" && e.pageIndex === i),
          fragmentEraser: st.fragmentEraser,
          drawingStrokes: st.drawingStrokes.filter((d) => d.source === "primary" && d.pageIndex === i),
          textAnnotations: st.textAnnotations.filter((a) => a.source === "primary" && a.pageIndex === i),
          marks: st.markAnnotations.filter((m) => m.source === "primary" && m.pageIndex === i),
          stickyNotes: st.stickyNotes.filter((n) => n.source === "primary" && n.pageIndex === i),
        });

        const sx = Math.max(0, Math.round(frag.x * renderScale));
        const sy = Math.max(0, Math.round(frag.y * renderScale));
        const sw = Math.min(compCanvas.width - sx, Math.round(frag.width * renderScale));
        const sh = Math.min(compCanvas.height - sy, Math.round(frag.height * renderScale));

        if (sw <= 0 || sh <= 0) {
          alert("Область выделения некорректна.");
          s.setIsProcessing(false);
          return;
        }

        const sliced = document.createElement("canvas");
        sliced.width = sw;
        sliced.height = sh;
        sliced.getContext("2d")!.drawImage(compCanvas, sx, sy, sw, sh, 0, 0, sw, sh);

        const jpgDataUrl = sliced.toDataURL("image/jpeg", 0.92);
        const jpgBytes = dataUrlToBytes(jpgDataUrl);
        const pageW = sw / renderScale;
        const pageH = sh / renderScale;
        const newPage = newDoc.addPage([pageW, pageH]);
        const img = await newDoc.embedJpg(jpgBytes);
        newPage.drawImage(img, { x: 0, y: 0, width: pageW, height: pageH });
      } else if (normRot !== 0 && normRot % 90 !== 0) {
        const compCanvas = await compositePageCanvas(s.pdfJsDoc, i, {
          renderScale,
          rotation: normRot,
          adjustment: st.pageAdjustments[i] || null,
        });
        const jpgDataUrl = compCanvas.toDataURL("image/jpeg", 0.92);
        const jpgBytes = dataUrlToBytes(jpgDataUrl);
        const pageW = compCanvas.width / renderScale;
        const pageH = compCanvas.height / renderScale;
        const newPage = newDoc.addPage([pageW, pageH]);
        const img = await newDoc.embedJpg(jpgBytes);
        newPage.drawImage(img, { x: 0, y: 0, width: pageW, height: pageH });
      } else {
        const [copiedPage] = await newDoc.copyPages(origPdfLib, [i - 1]);
        const newPage = newDoc.addPage(copiedPage);
        if (normRot !== 0) {
          const curRot = newPage.getRotation().angle;
          newPage.setRotation(degrees(curRot + normRot));
        }
      }
    }

    // v2.1.4 (FIX 4): чистим метаданные pdf-lib
    sanitizePdfMetadata(newDoc);
    const saved = await newDoc.save();
    const newBytes = new Uint8Array(saved);
    const doc = await pdfjsLib.getDocument({ data: newBytes.slice() }).promise;
    const totalPages = doc.numPages;
    const pageOrder = Array.from({ length: totalPages }, (_, i) => i + 1);
    const cur = usePdfEditorStore.getState();
    const cropPage = pageIdx;

    const keepPrimary = <T extends { source: string; pageIndex: number }>(arr: T[]) =>
      arr.filter((a) => a.source !== "primary" || a.pageIndex !== cropPage);

    // v2.1.5: слои фрагментов вшитой страницы уходят вместе с фрагментами
    const keptFragmentsAfterSlice = keepPrimary(cur.placedFragments);

    const newAdjustments = { ...cur.pageAdjustments };
    delete newAdjustments[cropPage];
    const newRotations = { ...cur.pageRotations };
    delete newRotations[cropPage];

    usePdfEditorStore.setState({
      pdfFile: newBytes,
      pdfJsDoc: doc,
      totalPages,
      docVersion: cur.docVersion + 1,
      pageOrder,
      currentPage: Math.min(cur.currentPage, totalPages),
      pageRotations: newRotations,
      textAnnotations: keepPrimary(cur.textAnnotations),
      placedFragments: keptFragmentsAfterSlice,
      fragmentEraser: pruneFragmentEraser(cur.fragmentEraser, keptFragmentsAfterSlice),
      eraserStrokes: keepPrimary(cur.eraserStrokes),
      drawingStrokes: keepPrimary(cur.drawingStrokes),
      markAnnotations: keepPrimary(cur.markAnnotations),
      stickyNotes: keepPrimary(cur.stickyNotes),
      pageAdjustments: newAdjustments,
      selectedFragment: null,
      isProcessing: false,
    });
    // П.17: битмапы прежних байтов не нужны
    const { invalidatePageCache } = await import("@/lib/pdf-cache");
    invalidatePageCache("primary");
  } catch (err) {
    console.error("Ошибка обрезки до выделения:", err);
    alert("Ошибка при обрезке до выделения: " + String(err));
    s.setIsProcessing(false);
  }
}

/** Apply brightness/contrast to an offscreen canvas */
function applyBrightnessContrast(
  sourceCanvas: HTMLCanvasElement,
  brightness: number,
  contrast: number
): HTMLCanvasElement {
  if (brightness === 0 && contrast === 0) return sourceCanvas;

  const w = sourceCanvas.width;
  const h = sourceCanvas.height;
  const result = document.createElement("canvas");
  result.width = w;
  result.height = h;
  const ctx = result.getContext("2d")!;

  // Use CSS filter string for fast processing
  const filterStr = `brightness(${1 + brightness / 100}) contrast(${1 + contrast / 100})`;
  ctx.filter = filterStr;
  ctx.drawImage(sourceCanvas, 0, 0);
  ctx.filter = "none";

  return result;
}

/** Analyze page brightness/contrast and return computed adjustments */
function analyzePageBrightness(
  imageData: ImageData
): { brightnessAdjust: number; contrastAdjust: number; info: string } {
  const data = imageData.data;
  const step = 4;
  let totalBrightness = 0;
  let minVal = 255;
  let maxVal = 0;
  let darkCount = 0;
  let midCount = 0;
  let lightCount = 0;
  let sampleCount = 0;

  // Build a simple histogram (10 bins)
  const histogram = new Array(10).fill(0);

  for (let i = 0; i < data.length; i += 4 * step) {
    const gray = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
    totalBrightness += gray;
    if (gray < minVal) minVal = gray;
    if (gray > maxVal) maxVal = gray;
    if (gray < 80) darkCount++;
    else if (gray > 200) lightCount++;
    else midCount++;
    histogram[Math.min(9, Math.floor(gray / 26))]++;
    sampleCount++;
  }

  const avgBrightness = totalBrightness / sampleCount;
  const darkRatio = darkCount / sampleCount;
  const lightRatio = lightCount / sampleCount;
  const midRatio = midCount / sampleCount;
  const dynamicRange = maxVal - minVal;

  // --- Smart detection: white-background vs dark scan ---
  // White-background documents: most pixels are white (lightRatio > 0.5)
  // Dark scans: most pixels are dark (darkRatio > 0.3)
  const isWhiteBg = lightRatio > 0.45;
  const isDarkScan = darkRatio > 0.3 && lightRatio < 0.2;

  let brightnessAdjust = 0;
  let contrastAdjust = 0;
  let info = "";

  if (isWhiteBg) {
    // --- White background document ---
    // Target average: ~225 (mostly white with dark text)
    // Only adjust if significantly off
    if (avgBrightness < 180) {
      // Grayish / yellowed scan — needs brightening
      brightnessAdjust = Math.min(60, (225 - avgBrightness) * 0.5);
      info = "Обнаружен светлый документ — повышение яркости";
    } else if (avgBrightness > 245) {
      // Almost pure white — already perfect
      brightnessAdjust = 0;
      contrastAdjust = 0;
      info = "Документ в хорошем состоянии";
    } else {
      // 180-245 range — slightly adjust
      brightnessAdjust = Math.min(15, Math.max(-10, (225 - avgBrightness) * 0.15));
      info = "Минимальная коррекция яркости";
    }

    // Contrast: for white bg, check if text is readable
    if (dynamicRange < 120) {
      contrastAdjust = Math.min(40, (160 - dynamicRange) * 0.4);
      info += ", усиление контраста";
    } else {
      contrastAdjust = 0; // Good contrast already
    }
  } else if (isDarkScan) {
    // --- Dark scan (inverted text, dark background) ---
    // Target average: ~160-180 (visible but not blown out)
    if (avgBrightness < 100) {
      brightnessAdjust = Math.min(80, (160 - avgBrightness) * 0.7);
      info = "Обнаружен тёмный скан — значительное повышение яркости";
    } else if (avgBrightness < 140) {
      brightnessAdjust = Math.min(50, (165 - avgBrightness) * 0.5);
      info = "Тёмный скан — повышение яркости";
    } else {
      brightnessAdjust = Math.min(20, (170 - avgBrightness) * 0.3);
      info = "Тёмный скан — лёгкая коррекция";
    }

    // Contrast for dark scans
    if (dynamicRange < 100) {
      contrastAdjust = Math.min(50, (150 - dynamicRange) * 0.5);
      info += ", усиление контраста";
    }
  } else {
    // --- Mixed or mid-tone document ---
    // Target average: ~170
    if (avgBrightness < 120) {
      brightnessAdjust = Math.min(60, (170 - avgBrightness) * 0.6);
      info = "Документ затемнён — повышение яркости";
    } else if (avgBrightness > 200) {
      brightnessAdjust = Math.max(-40, (170 - avgBrightness) * 0.4);
      info = "Документ слишком светлый — снижение яркости";
    } else {
      brightnessAdjust = Math.round((170 - avgBrightness) * 0.2);
      info = "Минимальная коррекция";
    }

    // Contrast
    if (dynamicRange < 120) {
      contrastAdjust = Math.min(45, (150 - dynamicRange) * 0.45);
      info += ", усиление контраста";
    } else if (dynamicRange > 230) {
      contrastAdjust = 0;
    } else {
      contrastAdjust = Math.min(10, Math.round((180 - dynamicRange) * 0.1));
    }
  }

  // Clamp values
  brightnessAdjust = Math.round(Math.max(-100, Math.min(100, brightnessAdjust)));
  contrastAdjust = Math.round(Math.max(-100, Math.min(100, contrastAdjust)));

  // If both near zero, nothing to do
  if (Math.abs(brightnessAdjust) < 2 && Math.abs(contrastAdjust) < 2) {
    brightnessAdjust = 0;
    contrastAdjust = 0;
    info = "Коррекция не требуется — документ уже в хорошем состоянии";
  }

  return { brightnessAdjust, contrastAdjust, info };
}

/** Auto-correct a page: analyze brightness/contrast and apply optimal values */
async function autoCorrectCurrentPage() {
  const s = usePdfEditorStore.getState();
  const { pdfFile, pdfJsDoc, currentPage, pageRotations, pageAdjustments } = s;
  if (!pdfFile || !pdfJsDoc) return;

  s.setIsProcessing(true);
  try {
    const pdfjsLib = await import("pdfjs-dist");
    pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
      "pdfjs-dist/build/pdf.worker.min.mjs",
      import.meta.url
    ).toString();

    // Render page at high resolution
    // v2.1.5 (пдф.txt п.1): произвольный угол через page-render.ts
    const renderScale = 2;
    const page = await pdfJsDoc.getPage(currentPage);
    const rot = pageRotations[currentPage] || 0;
    const normalizedRot = (((page.rotate || 0) + rot) % 360 + 360) % 360;
    const canvas = await renderPageToCanvas(page, renderScale, normalizedRot);
    const ctx = canvas.getContext("2d")!;

    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const { brightnessAdjust, contrastAdjust, info } = analyzePageBrightness(imageData);

    if (brightnessAdjust === 0 && contrastAdjust === 0) {
      alert(info);
      s.setIsProcessing(false);
      return;
    }

    // Store the adjustment (additive to existing)
    const existing = pageAdjustments[currentPage] || { brightness: 0, contrast: 0 };
    s.setPageAdjustment(currentPage, {
      brightness: Math.max(-100, Math.min(100, existing.brightness + brightnessAdjust)),
      contrast: Math.max(-100, Math.min(100, existing.contrast + contrastAdjust)),
    });

    s.setIsProcessing(false);
  } catch (err) {
    console.error("Ошибка автокоррекции:", err);
    alert("Ошибка при автокоррекции: " + String(err));
    s.setIsProcessing(false);
  }
}

/** Параметры сжатия PDF (v2.1.6, пдф.txt п.2 — как в FineReader) */
export interface PdfCompressSettings {
  /** Целевой DPI растра страниц (72–300) */
  dpi: number;
  /** Качество JPEG 0..1 */
  quality: number;
  /** Цветовой режим: цветной / оттенки серого / чёрно-белый */
  mode: "color" | "gray" | "bw";
}

/** Сборка сжатого PDF (страницы → изображения с заданным DPI и качеством).
 *  v2.1.6 (пдф.txt п.2): добавлены качество JPEG и цветовой режим
 *  (оттенки серого / ч-б дают дополнительное сжатие для сканов) —
 *  как в FineReader: большие файлы сжимаются в разы при сохранении
 *  читаемости текста. */
async function buildCompressedPdfBlob(
  dpi: number,
  quality = 0.85,
  mode: "color" | "gray" | "bw" = "color",
): Promise<Blob> {
  const s = usePdfEditorStore.getState();
  const { pdfFile, pdfJsDoc } = s;
  if (!pdfFile || !pdfJsDoc) throw new Error("Документ не открыт");

  try {
    const newDoc = await PDFDocument.create();
    const scaleFactor = dpi / 72;
    const pageCount = pdfJsDoc.numPages;
    const st = usePdfEditorStore.getState();
    const order =
      s.pageOrder.length === pageCount
        ? s.pageOrder
        : Array.from({ length: pageCount }, (_, i) => i + 1);

    for (const i of order) {
      const rot = st.pageRotations[i] || 0;
      const normalizedRot = ((rot % 360) + 360) % 360;

      // v2.1.6: цветовой режим сжатия — Inject в регулировки страницы
      // (оттенки серого / бинаризация выполняются существующим кодом composite)
      const userAdj = st.pageAdjustments[i] || null;
      let adj = userAdj;
      if (mode === "gray") {
        adj = { ...(userAdj || { brightness: 0, contrast: 0 }), colorMode: "gray" };
      } else if (mode === "bw") {
        adj = { ...(userAdj || { brightness: 0, contrast: 0 }), colorMode: "bw" };
      }

      // Bake all annotation layers so compression never loses edits
      let finalCanvas = await compositePageCanvas(pdfJsDoc, i, {
        renderScale: scaleFactor,
        rotation: normalizedRot,
        adjustment: adj,
        fragments: st.placedFragments.filter((f) => f.source === "primary" && f.pageIndex === i),
        eraserStrokes: st.eraserStrokes.filter((e) => e.source === "primary" && e.pageIndex === i),
        fragmentEraser: st.fragmentEraser,
        drawingStrokes: st.drawingStrokes.filter((d) => d.source === "primary" && d.pageIndex === i),
        textAnnotations: st.textAnnotations.filter((a) => a.source === "primary" && a.pageIndex === i),
        marks: st.markAnnotations.filter((m) => m.source === "primary" && m.pageIndex === i),
        stickyNotes: st.stickyNotes.filter((n) => n.source === "primary" && n.pageIndex === i),
      });

      // v2.1.7: обрезка к исходному размеру выполняется внутри
      // compositePageCanvas — сохраняется и здесь, и при обычном сохранении;
      // прежний autoCropCanvas резал по контенту и менял размер страницы.
      const jpegDataUrl = finalCanvas.toDataURL("image/jpeg", quality);
      const jpegBytes = dataUrlToBytes(jpegDataUrl);

      const pageW = finalCanvas.width / scaleFactor;
      const pageH = finalCanvas.height / scaleFactor;
      const newPage = newDoc.addPage([pageW, pageH]);
      const image = await newDoc.embedJpg(jpegBytes);
      newPage.drawImage(image, {
        x: 0,
        y: 0,
        width: pageW,
        height: pageH,
      });
    }

    // v2.1.4 (FIX 4): чистим метаданные pdf-lib
    sanitizePdfMetadata(newDoc);
    const saved = await newDoc.save();
    return new Blob([saved as unknown as BlobPart], { type: "application/pdf" });
  } catch (err) {
    console.error("Ошибка сжатия:", err);
    throw new Error("Не удалось сжать PDF: " + String(err));
  }
}

/**
 * ROADMAP п. 5: сборка сжатого PDF встроенным пресетом (buildCompressedPdfBlob)
 * + попытка усилить результат внешним движком (qpdf / PyMuPDF, IPC
 * «optimize-pdf-bytes»). Встроенный пресет — эталон и полный fallback:
 * движки опциональны, поэтому при их отсутствии (веб-сборка, нет qpdf/
 * python-модулей), ошибке или бо́льшем размере результата тихо используется
 * встроенный результат — без тостов об ошибках.
 */
async function buildCompressedPdfBlobWithEngine(
  dpi: number,
  quality: number,
  mode: "color" | "gray" | "bw",
  level: OptimizeLevel,
): Promise<Blob> {
  const builtinBlob = await buildCompressedPdfBlob(dpi, quality, mode);
  const builtin = new Uint8Array(await builtinBlob.arrayBuffer());
  try {
    const opt = await optimizePdfBytes(builtin, level);
    if (opt.ok && opt.bytes && opt.bytes.byteLength < builtin.byteLength) {
      toast({
        title: t("Сжатие усилено внешним движком"),
        description: t("Сжатие: движок {0}, {1} → {2}", [
          opt.engine === "qpdf" ? "qpdf" : "PyMuPDF",
          formatFileSize(opt.before ?? builtin.byteLength),
          formatFileSize(opt.after ?? opt.bytes.byteLength),
        ]),
      });
      return new Blob([opt.bytes as unknown as BlobPart], { type: "application/pdf" });
    }
  } catch {
    // движок опционален — тихо остаёмся на встроенном результате
  }
  return new Blob([builtin as unknown as BlobPart], { type: "application/pdf" });
}

/** Экспорт страниц (с вшитыми слоями) как PNG/JPG внутри ZIP.
 *  Если страницы выделены в панели миниатюр — экспортируются только они. */
async function buildImagesZipBlob(format: "png" | "jpg"): Promise<Blob> {
  const s = usePdfEditorStore.getState();
  const { pdfJsDoc } = s;
  if (!pdfJsDoc) throw new Error("Документ не открыт");
  try {
    const JSZip = (await import("jszip")).default;
    const zip = new JSZip();
    const base = (s.fileName || "документ").replace(/\.pdf$/i, "");
    const { pages } = getExportPages(s);
    const st = usePdfEditorStore.getState();

    for (let idx = 0; idx < pages.length; idx++) {
      const phys = pages[idx];
      const rot = st.pageRotations[phys] || 0;
      const normalizedRot = ((rot % 360) + 360) % 360;
      const canvas = await compositePageCanvas(pdfJsDoc, phys, {
        renderScale: 2,
        rotation: normalizedRot,
        adjustment: st.pageAdjustments[phys] || null,
        fragments: st.placedFragments.filter((f) => f.source === "primary" && f.pageIndex === phys),
        eraserStrokes: st.eraserStrokes.filter((e) => e.source === "primary" && e.pageIndex === phys),
        fragmentEraser: st.fragmentEraser,
        drawingStrokes: st.drawingStrokes.filter((d) => d.source === "primary" && d.pageIndex === phys),
        textAnnotations: st.textAnnotations.filter((a) => a.source === "primary" && a.pageIndex === phys),
        marks: st.markAnnotations.filter((m) => m.source === "primary" && m.pageIndex === phys),
        stickyNotes: st.stickyNotes.filter((n) => n.source === "primary" && n.pageIndex === phys),
      });
      const blob = await new Promise<Blob | null>((res) =>
        canvas.toBlob(res, format === "png" ? "image/png" : "image/jpeg", 0.92)
      );
      if (blob) {
        zip.file(`${base}_стр_${String(phys).padStart(2, "0")}.${format}`, blob);
      }
    }

    return await zip.generateAsync({ type: "blob" });
  } catch (err) {
    console.error("Ошибка экспорта изображений:", err);
    throw new Error("Не удалось экспортировать изображения: " + String(err));
  }
}

/**
 * Строки текста страницы (сверху вниз): из текстового слоя pdfjs,
 * а для страниц-сканов — из OCR (распознаётся автоматически и кэшируется).
 * Используется экспортом Word / Excel.
 */
async function getPageTextLinesOrdered(
  pdfJsDoc: { getPage: (n: number) => Promise<any> },
  pageNum: number,
): Promise<string[]> {
  const page = await pdfJsDoc.getPage(pageNum);
  const tc = await page.getTextContent();

  const lines = new Map<number, Array<{ x: number; str: string }>>();
  let hasText = false;
  for (const raw of tc.items as any[]) {
    const str: string = raw.str || "";
    if (!str.trim()) continue;
    hasText = true;
    const x = raw.transform?.[4] ?? 0;
    const y = raw.transform?.[5] ?? 0;
    const key = Math.round(y / 2) * 2;
    if (!lines.has(key)) lines.set(key, []);
    lines.get(key)!.push({ x, str });
  }

  // Нет текстового слоя — подключаем OCR (кэш store или распознавание сейчас)
  if (!hasText) {
    const st = usePdfEditorStore.getState();
    let ocr: Record<number, OcrWordItem[]> =
      st.ocrDocVersion === st.docVersion ? { ...st.ocrResults } : {};

    if (!(pageNum in ocr)) {
      try {
        const words = await ocrPage(pdfJsDoc, pageNum);
        ocr = { ...ocr, [pageNum]: words };
        const cur = usePdfEditorStore.getState();
        cur.setOcrResults(cur.docVersion, ocr);
      } catch (err) {
        console.error("OCR (экспорт) ошибка:", err);
        ocr = { ...ocr, [pageNum]: [] };
      }
    }

    for (const w of ocr[pageNum] ?? []) {
      const key = Math.round(w.y / 2) * 2;
      if (!lines.has(key)) lines.set(key, []);
      lines.get(key)!.push({ x: w.x, str: w.text });
    }
  }

  const sortedKeys = Array.from(lines.keys()).sort((a, b) => b - a);
  return sortedKeys
    .map((key) => {
      const items = lines.get(key)!.sort((a, b) => a.x - b.x);
      return items.map((it) => it.str).join(" ").replace(/\s+/g, " ").trim();
    })
    .filter(Boolean);
}

/** Экспорт текста (постранично, построчно) в Word .docx.
 *  Если страницы выделены — экспортируются только они. Для сканов используется OCR. */
async function buildWordBlob(): Promise<Blob> {
  const s = usePdfEditorStore.getState();
  const { pdfJsDoc } = s;
  if (!pdfJsDoc) throw new Error("Документ не открыт");
  try {
    const { Document, Packer, Paragraph, TextRun, PageBreak } = await import("docx");
    const children: Array<InstanceType<typeof Paragraph>> = [];
    const { pages } = getExportPages(s);

    for (let idx = 0; idx < pages.length; idx++) {
      const i = pages[idx];
      const lineTexts = await getPageTextLinesOrdered(pdfJsDoc, i);

      if (lineTexts.length === 0) {
        children.push(new Paragraph({ children: [new TextRun({ text: `[Страница ${i}: нет текста]`, italics: true, color: "888888" })] }));
      }
      for (const text of lineTexts) {
        children.push(new Paragraph({ children: [new TextRun(text)] }));
      }

      if (idx < pages.length - 1) {
        children.push(new Paragraph({ children: [new PageBreak()] }));
      }
    }

    const doc = new Document({ sections: [{ children }] });
    return await Packer.toBlob(doc);
  } catch (err) {
    console.error("Ошибка экспорта Word:", err);
    throw new Error("Не удалось экспортировать в Word: " + String(err));
  }
}

/** Экспорт текста (постранично) в Excel .xlsx (exceljs — без уязвимостей CVE xlsx@0.18).
 *  Если страницы выделены — экспортируются только они. Для сканов используется OCR. */
async function buildExcelBlob(): Promise<Blob> {
  const s = usePdfEditorStore.getState();
  const { pdfJsDoc } = s;
  if (!pdfJsDoc) throw new Error("Документ не открыт");
  try {
    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    wb.creator = "Редактор PDF";
    const { pages } = getExportPages(s);

    for (const i of pages) {
      const lineTexts = await getPageTextLinesOrdered(pdfJsDoc, i);

      const ws = wb.addWorksheet(`Стр ${i}`.slice(0, 31));
      ws.addRow([`Страница ${i}`]);
      ws.addRow([""]);
      for (const text of lineTexts) {
        ws.addRow([text]);
      }
      // Читаемая ширина колонки
      ws.columns = [{ width: 100 }];
    }

    const buf = await wb.xlsx.writeBuffer();
    return new Blob([buf as unknown as BlobPart], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
  } catch (err) {
    console.error("Ошибка экспорта Excel:", err);
    throw new Error("Не удалось экспортировать в Excel: " + String(err));
  }
}

/** Detect blank pages (no annotations, almost no ink) and delete them */
async function deleteBlankPages() {
  const s = usePdfEditorStore.getState();
  const { pdfJsDoc } = s;
  if (!pdfJsDoc) return;
  s.setIsProcessing(true);
  try {
    const blank: number[] = [];
    const st = usePdfEditorStore.getState();
    // Pixel darker than 200 = real ink (text/lines). A truly blank/scan-noise page
    // has almost none; even a single short title line exceeds this ratio.
    const inkThreshold = 0.0005; // < 0.05% dark pixels → blank
    const renderScale = 1;

    for (let i = 1; i <= pdfJsDoc.numPages; i++) {
      // Pages with annotation layers are never considered blank
      const hasLayers =
        st.placedFragments.some((f) => f.source === "primary" && f.pageIndex === i) ||
        st.eraserStrokes.some((e) => e.source === "primary" && e.pageIndex === i) ||
        st.drawingStrokes.some((d) => d.source === "primary" && d.pageIndex === i) ||
        st.textAnnotations.some((a) => a.source === "primary" && a.pageIndex === i) ||
        st.markAnnotations.some((m) => m.source === "primary" && m.pageIndex === i) ||
        st.stickyNotes.some((n) => n.source === "primary" && n.pageIndex === i);
      if (hasLayers) continue;

      const canvas = await renderPageHighRes(pdfJsDoc, i, renderScale);
      const ctx = canvas.getContext("2d");
      if (!ctx) continue;
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let dark = 0;
      const total = canvas.width * canvas.height;
      for (let p = 0; p < data.length; p += 4) {
        if (data[p] < 200 || data[p + 1] < 200 || data[p + 2] < 200) dark++;
      }
      if (dark / total < inkThreshold) blank.push(i);
    }

    s.setIsProcessing(false);

    if (blank.length === 0) {
      alert("Пустых страниц не найдено.");
      return;
    }
    const ok = confirm(
      `Найдено пустых страниц: ${blank.length}\n\nНомера: ${blank.join(", ")}\n\nУдалить их?`
    );
    if (ok) {
      await usePdfEditorStore.getState().deletePages(blank);
    }
  } catch (err) {
    console.error("Ошибка поиска пустых страниц:", err);
    alert("Ошибка при поиске пустых страниц: " + String(err));
    s.setIsProcessing(false);
  }
}

/** Печать: рендерит ВСЕ выбранные страницы (или весь документ) для предпросмотра.
 *  Страницы собираются по одной в dataURL (canvas освобождается после каждой),
 *  учитываются и пользовательский поворот, и /Rotate метаданные страницы. */
async function renderPrintPreview(
  onPageDone?: (done: number, total: number) => void
): Promise<string[] | null> {
  const s = usePdfEditorStore.getState();
  if (!s.pdfJsDoc) return null;
  const { pages } = getExportPages(s);
  if (pages.length === 0) return null;

  const results: string[] = [];
  try {
    for (let i = 0; i < pages.length; i++) {
      const pageNum = pages[i];
      const rotation = ((s.pageRotations[pageNum] || 0) % 360 + 360) % 360;
      const page = await s.pdfJsDoc.getPage(pageNum);
      // Учитываем /Rotate метаданные страницы
      const totalRotation = (((page.rotate || 0) + rotation) % 360 + 360) % 360;
      const scale = 2;
      // v2.1.5 (пдф.txt п.1): произвольный угол через page-render.ts —
      // прямой getViewport бросает «Invalid rotation» для не-кратных 90°
      const canvas = await renderPageToCanvas(page, scale, totalRotation);
      results.push(canvas.toDataURL("image/jpeg", 0.92));
      canvas.width = 0;
      canvas.height = 0;
      onPageDone?.(i + 1, pages.length);
    }
    return results;
  } catch (err) {
    console.error("Ошибка печати:", err);
    return null;
  }
}

/** Человекочитаемый размер файла (КБ/МБ) — как в compress-dialog.tsx */
function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "—";
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
  return `${Math.round(bytes / 1024)} КБ`;
}

/**
 * Общий путь «открыть PDF из байтов» (ROADMAP п. 3/6): нативное меню/диалог/
 * argv (open-pdf-file, consume-pending-file), Office-импорт и «Веб-страница
 * в PDF» — все грузят документ через store.loadPdf и сообщают результат тостом.
 */
function openPdfBytesAsDocument(name: string, data: Uint8Array): void {
  try {
    const buffer = data.slice().buffer as ArrayBuffer;
    usePdfEditorStore
      .getState()
      .loadPdf(buffer, name || "документ.pdf")
      .then(() => toast({ title: "Документ открыт", description: name }));
  } catch (err) {
    toast({
      variant: "destructive",
      title: "Не удалось открыть файл",
      description: String(err),
    });
  }
}

/** Флаг: конвертация Office-документа уже идёт (не запускать повторно) */
let officeImportBusy = false;

/**
 * ROADMAP п. 3: «Открыть Office-документ…» (Ctrl+Alt+O, нативное меню +
 * строка меню + палитра команд). Диалог выбора Word/Excel/PowerPoint/ODF/
 * RTF/CSV и конвертация внешним движком (LibreOffice / MS Office, IPC
 * «import-office-doc») — может занять до ~3 минут, поэтому показываем
 * toast-индикатор (его можно закрыть вручную). Результат открывается тем
 * же путём, что и обычный PDF-файл (openPdfBytesAsDocument).
 *
 * Недавние НЕ записываем намеренно: у результата нет постоянного пути
 * (временный PDF удаляется после конвертации), а путь источника — не PDF,
 * и «Файл → Открыть недавние» пытался бы открыть .docx как PDF.
 */
async function runOfficeImport(): Promise<void> {
  if (officeImportBusy) return;
  officeImportBusy = true;
  const progress = toast({
    title: t("Преобразование Office-документа…"),
    description: t("Конвертация выполняется внешним движком и может занять до 3 минут"),
  });
  try {
    const res = await importOfficeDocument();
    if (!res.available) {
      // Веб-сборка: слоя движков нет (см. engines-client.ts)
      toast({ title: t("Доступно в приложении для РЕД ОС") });
      return;
    }
    if (res.canceled) return; // пользователь закрыл диалог выбора файла
    if (!res.ok || !res.bytes) {
      toast({
        variant: "destructive",
        title: t("Не удалось преобразовать Office-документ"),
        description: res.error || t("Проверьте, что установлен LibreOffice."),
      });
      return;
    }
    openPdfBytesAsDocument(res.fileName || "документ.pdf", res.bytes);
  } finally {
    officeImportBusy = false;
    progress.dismiss();
  }
}

/** Окно диагностики памяти (п.18): метрики Electron + браузера */
function MemoryMetricsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [data, setData] = useState<{
    metrics: Array<{ pid: number; type: string; title: string; memory: { workingSet?: number; peakWorkingSet?: number; jsHeapUsedSize?: number } }>;
    process: { rss: number; heapUsed: number; heapTotal: number; external: number; arrayBuffers: number; uptime: number; versions: { electron: string; node: string } };
  } | null>(null);

  const refresh = useCallback(async () => {
    const api = (window as unknown as { electronAPI?: { getMemoryMetrics?: () => Promise<unknown> } }).electronAPI;
    if (api?.getMemoryMetrics) {
      const d = await api.getMemoryMetrics() as { metrics: never[]; process: never };
      setData(d as never);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    const id = setTimeout(() => {
      void refresh();
    }, 0);
    return () => clearTimeout(id);
  }, [open, refresh]);

  const mb = (bytes?: number) =>
    bytes === undefined ? "—" : (bytes / 1024 / 1024).toFixed(1) + " МБ";

  return (
    <Dialog open={open} onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent className="max-w-md" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <Cpu className="h-4 w-4 text-emerald-600" /> {t("Память (диагностика)")}
          </DialogTitle>
          <DialogDescription className="sr-only">{t("Метрики процесса")}</DialogDescription>
        </DialogHeader>
        {data ? (
          <div className="space-y-3 text-xs">
            <div className="rounded-lg border border-slate-200 divide-y divide-slate-100">
              <div className="flex justify-between px-3 py-1.5"><span className="text-slate-500">RSS (main)</span><span className="font-mono">{mb(data.process.rss)}</span></div>
              <div className="flex justify-between px-3 py-1.5"><span className="text-slate-500">JS heap</span><span className="font-mono">{mb(data.process.heapUsed)} / {mb(data.process.heapTotal)}</span></div>
              <div className="flex justify-between px-3 py-1.5"><span className="text-slate-500">external</span><span className="font-mono">{mb(data.process.external)}</span></div>
              <div className="flex justify-between px-3 py-1.5"><span className="text-slate-500">arrayBuffers</span><span className="font-mono">{mb(data.process.arrayBuffers)}</span></div>
              <div className="flex justify-between px-3 py-1.5"><span className="text-slate-500">uptime</span><span className="font-mono">{Math.floor(data.process.uptime / 60)} мин {data.process.uptime % 60} с</span></div>
              <div className="flex justify-between px-3 py-1.5"><span className="text-slate-500">Electron / Node</span><span className="font-mono">{data.process.versions.electron} / {data.process.versions.node}</span></div>
            </div>
            <div className="max-h-40 overflow-y-auto rounded-lg border border-slate-200 divide-y divide-slate-100">
              {data.metrics.map((m, i) => (
                <div key={`${m.pid}-${i}`} className="flex justify-between px-3 py-1.5">
                  <span className="text-slate-500 truncate">{m.type}{m.title ? ` · ${m.title}` : ""} (pid {m.pid})</span>
                  <span className="font-mono shrink-0">
                    {mb(m.memory.workingSet)}{m.memory.jsHeapUsedSize ? ` · heap ${mb(m.memory.jsHeapUsedSize)}` : ""}
                  </span>
                </div>
              ))}
            </div>
            <p className="text-[10px] text-slate-400">
              Методика замеров: docs/memory-profiler.md (п. 18 ROADMAP)
            </p>
          </div>
        ) : (
          <p className="text-xs text-slate-400 py-6 text-center">
            {typeof window !== "undefined" && (window as unknown as { electronAPI?: { getMemoryMetrics?: unknown } }).electronAPI?.getMemoryMetrics
              ? "..."
              : "Доступно только в настольной сборке (Electron)"}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={refresh}>{t("Обновить")}</Button>
          <Button size="sm" onClick={onClose}>{t("Закрыть")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * ROADMAP п. 6: окно «Веб-страница в PDF» (Ctrl+Shift+U, нативное меню +
 * строка меню + палитра команд). Адрес конвертируется скрытым окном
 * Chromium в main-процессе (IPC «web-to-pdf»); результат открывается
 * как обычный PDF-документ (openPdfBytesAsDocument).
 */
function WebToPdfDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);

  const handleConvert = useCallback(async () => {
    const target = url.trim();
    if (!target || busy) return;
    setBusy(true);
    try {
      const res = await webPageToPdf(target);
      if (!res.available) {
        // Веб-сборка: слоя движков нет (см. engines-client.ts)
        toast({ title: t("Доступно в приложении для РЕД ОС") });
        return;
      }
      if (!res.ok || !res.bytes) {
        toast({
          variant: "destructive",
          title: t("Не удалось преобразовать веб-страницу"),
          description: res.error || t("Проверьте адрес и подключение к интернету."),
        });
        return;
      }
      onClose();
      setUrl("");
      openPdfBytesAsDocument(res.suggestedName || "веб-страница.pdf", res.bytes);
    } finally {
      setBusy(false);
    }
  }, [url, busy, onClose]);

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!busy && !o) onClose(); }}>
      <DialogContent className="max-w-md" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <Globe className="h-4 w-4 text-emerald-600" /> {t("Веб-страница в PDF")}
          </DialogTitle>
          <DialogDescription>
            {t("Страница будет преобразована в PDF с сохранением текста, изображений и макета")}
          </DialogDescription>
        </DialogHeader>
        <Input
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://"
          inputMode="url"
          autoFocus
          disabled={busy}
          className="h-9 text-sm"
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void handleConvert();
            }
          }}
        />
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => { onClose(); setUrl(""); }} disabled={busy}>
            {t("Отмена")}
          </Button>
          <Button
            className="bg-emerald-600 hover:bg-emerald-700 text-white gap-1.5"
            disabled={busy || !url.trim()}
            onClick={() => void handleConvert()}
          >
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {busy ? t("Преобразование веб-страницы…") : t("Преобразовать")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** П.21: переключатель языка интерфейса (ru/en) */
/** Переключатель языка был в шапке — теперь в меню «Настройка» и окне «Настройки» (v2.1.0) */

export default function HomePage() {
  useLang();
  // П.16: точечные селекторы вместо подписки на весь store
  const pdfFile = usePdfEditorStore((s) => s.pdfFile);
  const fileName = usePdfEditorStore((s) => s.fileName);
  const totalPages = usePdfEditorStore((s) => s.totalPages);
  const currentPage = usePdfEditorStore((s) => s.currentPage);
  const clipboardFragment = usePdfEditorStore((s) => s.clipboardFragment);
  const pickedColor = usePdfEditorStore((s) => s.pickedColor);
  const isProcessing = usePdfEditorStore((s) => s.isProcessing);
  const pageRotations = usePdfEditorStore((s) => s.pageRotations);
  const pageAdjustments = usePdfEditorStore((s) => s.pageAdjustments);
  const uiMode = usePdfEditorStore((s) => s.uiMode);
  const clearPageAdjustment = usePdfEditorStore((s) => s.clearPageAdjustment);

  const containerRef = useRef<HTMLDivElement>(null);
  const [printPreviewPages, setPrintPreviewPages] = useState<string[] | null>(null);
  const printPreviewBusyRef = useRef(false);
  const [printPreviewBusy, setPrintPreviewBusy] = useState(false);
  const [printPreviewProgress, setPrintPreviewProgress] = useState(0);
  const [memoryDialogOpen, setMemoryDialogOpen] = useState(false);
  // ROADMAP п. 6: окно «Веб-страница в PDF» (нативное меню Ctrl+Shift+U /
  // строка меню / палитра команд)
  const [webToPdfOpen, setWebToPdfOpen] = useState(false);
  const [helpDialogOpen, setHelpDialogOpen] = useState(false);
  const isElectron = typeof window !== "undefined" && !!(window as unknown as { electronAPI?: { isElectron?: boolean } }).electronAPI?.isElectron;
  const [activeTheme, setActiveTheme] = useState<string>(() => {
    if (typeof window === "undefined") return "light";
    return getCurrentTheme();
  });

  // Тема применяется и из окна «Настройки» — синхронизируем локальное состояние
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === "pdf-editor-theme" && e.newValue) setActiveTheme(e.newValue);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  // Event listeners for save / compress / crop / exports
  // Все операции с файлом на выходе проходят через диалог «Сохранить как» —
  // пользователь всегда указывает имя и место сохранения перед записью файла.
  useEffect(() => {
    const stripPdf = (name: string) => (name || "документ").replace(/\.pdf$/i, "");

    const handleSave = () => {
      const s = usePdfEditorStore.getState();
      if (!s.pdfFile || !s.pdfJsDoc) return;
      requestSaveAs({
        title: "Сохранить PDF-документ",
        defaultName: `${stripPdf(s.fileName)}_редактированный.pdf`,
        accept: { "application/pdf": [".pdf"] },
        typeLabel: "PDF документ",
        scopeHint: `все слои изменений будут вшиты в PDF · ${s.totalPages} стр.`,
        getBlob: () => buildPdfBlob("primary"),
        onSaved: () => usePdfEditorStore.getState().markSaved(),
      });
    };
    // v2.1.6 (пдф.txt п.2): событие «pdf-compress» теперь открывает диалог
    // сжатия (см. compress-dialog.tsx), а сюда приходит «pdf-compress-run»
    // с выбранными настройками — дальше стандартный диалог «Сохранить как».
    const handleCompressRun = (e: Event) => {
      const detail = (e as CustomEvent).detail as PdfCompressSettings | undefined;
      const dpi = detail?.dpi || 150;
      const quality = typeof detail?.quality === "number" ? detail.quality : 0.85;
      const mode = detail?.mode === "gray" || detail?.mode === "bw" ? detail.mode : "color";
      // ROADMAP п. 5: уровень для внешнего движка — пресет «максимальное
      // сжатие» (96 DPI) → "max", остальные пресеты (100/150/200/300 DPI)
      // → "standard". Встроенная сборка сжатия не меняется.
      const engineLevel: OptimizeLevel = dpi <= 100 ? "max" : "standard";
      const s = usePdfEditorStore.getState();
      if (!s.pdfFile || !s.pdfJsDoc) return;
      requestSaveAs({
        title: `Сжать PDF (${dpi} DPI)`,
        defaultName: `${stripPdf(s.fileName)}_${dpi}dpi.pdf`,
        accept: { "application/pdf": [".pdf"] },
        typeLabel: "PDF документ",
        scopeHint: "страницы будут преобразованы в изображения со слоями",
        getBlob: () => buildCompressedPdfBlobWithEngine(dpi, quality, mode, engineLevel),
      });
    };
    const handleCrop = () => autoCropCurrentPage();
    const handleAutoCorrect = () => autoCorrectCurrentPage();
    const handlePrintEv = async () => {
      if (printPreviewBusyRef.current) return;
      printPreviewBusyRef.current = true;
      setPrintPreviewBusy(true);
      setPrintPreviewProgress(0);
      const pages = await renderPrintPreview((done, total) => setPrintPreviewProgress(total > 0 ? Math.round((done / total) * 100) : 0));
      setPrintPreviewBusy(false);
      printPreviewBusyRef.current = false;
      if (pages && pages.length > 0) setPrintPreviewPages(pages);
    };
    // Закрытие документа (кнопка тулбара, меню, Ctrl+W) — v2.1.0: закрытие АКТИВНОЙ ВКЛАДКИ
    const handleCloseDocumentEv = () => {
      const s = usePdfEditorStore.getState();
      if (!s.pdfFile) return;
      if (s.hasUnsavedChanges && !confirm("Закрыть документ без сохранения?\n\nНесохранённые изменения будут потеряны.")) return;
      void s.closeTab(s.activeTabId);
    };
    // «Сохранить как…» — тот же диалог (в приложении сохранение всегда с указанием имени/места)
    const handleSaveAsEv = () => handleSave();
    const handleExportImage = (e: Event) => {
      const format = (e as CustomEvent).detail?.format === "jpg" ? "jpg" : "png";
      const s = usePdfEditorStore.getState();
      if (!s.pdfJsDoc) return;
      const { hint } = getExportPages(s);
      requestSaveAs({
        title: "Экспорт страниц в изображения",
        defaultName: `${stripPdf(s.fileName)}_изображения.zip`,
        accept: { "application/zip": [".zip"] },
        typeLabel: "ZIP архив",
        scopeHint: `${hint} · формат ${format.toUpperCase()}`,
        getBlob: () => buildImagesZipBlob(format),
      });
    };
    const handleExportWordEv = () => {
      const s = usePdfEditorStore.getState();
      if (!s.pdfJsDoc) return;
      const { hint } = getExportPages(s);
      requestSaveAs({
        title: "Экспорт текста в Word",
        defaultName: `${stripPdf(s.fileName)}.docx`,
        accept: {
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document": [".docx"],
        },
        typeLabel: "Документ Word (.docx)",
        scopeHint: hint,
        getBlob: () => buildWordBlob(),
      });
    };
    const handleExportExcelEv = () => {
      const s = usePdfEditorStore.getState();
      if (!s.pdfJsDoc) return;
      const { hint } = getExportPages(s);
      requestSaveAs({
        title: "Экспорт текста в Excel",
        defaultName: `${stripPdf(s.fileName)}.xlsx`,
        accept: {
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": [".xlsx"],
        },
        typeLabel: "Книга Excel (.xlsx)",
        scopeHint: `${hint} · каждая страница — отдельный лист`,
        getBlob: () => buildExcelBlob(),
      });
    };
    const handleDeleteBlank = () => deleteBlankPages();
    const handleCropToSelectionEv = () => cropToSelection();

    window.addEventListener("pdf-save", handleSave);
    window.addEventListener("pdf-save-as", handleSaveAsEv);
    window.addEventListener("pdf-close-document", handleCloseDocumentEv);
    window.addEventListener("pdf-compress-run", handleCompressRun);
    window.addEventListener("pdf-autocrop", handleCrop);
    window.addEventListener("pdf-autocorrect", handleAutoCorrect);
    window.addEventListener("pdf-print", handlePrintEv);
    window.addEventListener("pdf-export-image", handleExportImage);
    window.addEventListener("pdf-export-word", handleExportWordEv);
    window.addEventListener("pdf-export-excel", handleExportExcelEv);
    window.addEventListener("pdf-auto-delete-blank", handleDeleteBlank);
    window.addEventListener("pdf-crop-to-selection", handleCropToSelectionEv);
    return () => {
      window.removeEventListener("pdf-save", handleSave);
      window.removeEventListener("pdf-save-as", handleSaveAsEv);
      window.removeEventListener("pdf-close-document", handleCloseDocumentEv);
      window.removeEventListener("pdf-compress-run", handleCompressRun);
      window.removeEventListener("pdf-autocrop", handleCrop);
      window.removeEventListener("pdf-autocorrect", handleAutoCorrect);
      window.removeEventListener("pdf-print", handlePrintEv);
      window.removeEventListener("pdf-export-image", handleExportImage);
      window.removeEventListener("pdf-export-word", handleExportWordEv);
      window.removeEventListener("pdf-export-excel", handleExportExcelEv);
      window.removeEventListener("pdf-auto-delete-blank", handleDeleteBlank);
      window.removeEventListener("pdf-crop-to-selection", handleCropToSelectionEv);
    };
  }, []);

  // Init pdfjs worker
  useEffect(() => {
    import("pdfjs-dist").then((pdfjsLib) => {
      pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
        "pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url
      ).toString();
    });
  }, []);

  // Мост для Electron-главного процесса: проверка несохранённых изменений при закрытии окна
  useEffect(() => {
    (window as unknown as { __pdfEditor?: unknown }).__pdfEditor = {
      hasUnsavedChanges: () => usePdfEditorStore.getState().hasUnsavedChanges,
      hasDocument: () => !!usePdfEditorStore.getState().pdfFile,
      save: () => window.dispatchEvent(new CustomEvent("pdf-save")),
      version: appPackage.version,
    };
    return () => {
      delete (window as unknown as { __pdfEditor?: unknown }).__pdfEditor;
    };
  }, []);

  // ── IPC-мост с main-процессом Electron: меню, открытие файлов (диалог/argv/недавние)
  useEffect(() => {
    const api = (window as unknown as {
      electronAPI?: {
        isElectron?: boolean;
        onMenuAction?: (cb: (action: string) => void) => () => void;
        onOpenPdfFile?: (cb: (name: string, data: Uint8Array) => void) => () => void;
        consumePendingFile?: () => Promise<{ name: string; data: Uint8Array } | null>;
      };
    }).electronAPI;
    if (!api?.isElectron) return;

    // v2.1.8 (ROADMAP п. 3/6): общий путь «открыть PDF из байтов» вынесен в
    // openPdfBytesAsDocument — его же используют Office-импорт и «Веб-страница в PDF»
    const openFromBytes = openPdfBytesAsDocument;

    const offMenu = api.onMenuAction?.((action: string) => {
      switch (action) {
        case "save":
          window.dispatchEvent(new CustomEvent("pdf-save"));
          break;
        case "append":
          window.dispatchEvent(new CustomEvent("pdf-append"));
          break;
        case "close-document":
          window.dispatchEvent(new CustomEvent("pdf-close-document"));
          break;
        case "about":
          window.dispatchEvent(new CustomEvent("pdf-about-dialog"));
          break;
        case "help":
          window.dispatchEvent(new CustomEvent("pdf-help-dialog"));
          break;
        case "settings":
          window.dispatchEvent(new CustomEvent("pdf-settings-dialog"));
          break;
      }
    });

    const offOpen = api.onOpenPdfFile?.((name: string, data: Uint8Array) =>
      openFromBytes(name, data)
    );

    // Файл, переданный при запуске приложения (argv / двойной клик по .pdf)
    api.consumePendingFile?.().then((pending) => {
      if (pending?.data) openFromBytes(pending.name, pending.data);
    });

    return () => {
      offMenu?.();
      offOpen?.();
    };
  }, []);

  // ── ROADMAP п. 3/6: Office-документ → PDF и веб-страница → PDF.
  // Триггеры: нативное меню Electron («Файл → Открыть Office-документ…» /
  // «Веб-страница в PDF…», Ctrl+Alt+O / Ctrl+Shift+U) и те же пункты строки
  // меню и палитры команд (события окна «pdf-office-import» / «pdf-web-to-pdf»).
  useEffect(() => {
    const onOfficeImport = () => void runOfficeImport();
    const onWebToPdf = () => setWebToPdfOpen(true);
    window.addEventListener("pdf-office-import", onOfficeImport);
    window.addEventListener("pdf-web-to-pdf", onWebToPdf);
    const offOfficeMenu = onMenuOfficeImport(onOfficeImport);
    const offWebMenu = onMenuWebToPdf(onWebToPdf);
    return () => {
      window.removeEventListener("pdf-office-import", onOfficeImport);
      window.removeEventListener("pdf-web-to-pdf", onWebToPdf);
      offOfficeMenu();
      offWebMenu();
    };
  }, []);

  // ── П.14: шаблоны подписей из IndexedDB (+ миграция старого localStorage)
  useEffect(() => {
    void usePdfEditorStore.getState().loadSignatureTemplatesFromIdb();
  }, []);

  // ── П.19: состояние сохранения → main-процесс через IPC (без executeJavaScript-опроса)
  useEffect(() => {
    const api = (window as unknown as {
      electronAPI?: { notifySaveState?: (state: { hasDocument: boolean; hasUnsavedChanges: boolean }) => void };
    }).electronAPI;
    if (!api?.notifySaveState) return;
    const push = () => {
      const st = usePdfEditorStore.getState();
      api.notifySaveState!({ hasDocument: !!st.pdfFile, hasUnsavedChanges: st.hasUnsavedChanges });
    };
    push();
    const unsub = usePdfEditorStore.subscribe(push);
    return unsub;
  }, []);

  // ── П.18: меню «Справка → Память (диагностика)» → окно метрик; v2.1.0: Инструкция
  useEffect(() => {
    const onMemoryMetrics = () => setMemoryDialogOpen(true);
    const onHelp = () => setHelpDialogOpen(true);
    window.addEventListener("pdf-memory-metrics", onMemoryMetrics);
    window.addEventListener("pdf-help-dialog", onHelp);
    return () => {
      window.removeEventListener("pdf-memory-metrics", onMemoryMetrics);
      window.removeEventListener("pdf-help-dialog", onHelp);
    };
  }, []);

  // ── П.21: переключение языка (из палитры команд)
  useEffect(() => {
    const onToggleLang = () => {
      const next = getLang() === "ru" ? "en" : "ru";
      setLang(next);
    };
    window.addEventListener("pdf-toggle-lang", onToggleLang);
    return () => window.removeEventListener("pdf-toggle-lang", onToggleLang);
  }, []);

  // ── Перетаскивание PDF-файлов на окно (v2.1.0): каждый PDF — в СВОЮ ВКЛАДКУ.
  // Склейка осталась отдельной командой «Добавить PDF» (Ctrl+Shift+O / Файл → Добавить).
  useEffect(() => {
    const onDragOver = (e: DragEvent) => {
      e.preventDefault();
    };
    const onDrop = (e: DragEvent) => {
      e.preventDefault();
      const files = Array.from(e.dataTransfer?.files || []);
      const pdfs = files.filter(
        (f) => f.type === "application/pdf" || /\.pdf$/i.test(f.name)
      );
      if (pdfs.length === 0) return;
      // v2.1.1 (правка 1): в Electron ≥ 32 File.path удалён — путь через
      // webUtils.getPathForFile (preload), чтобы «Показать в папке» /
      // «Отправить по почте» знали, откуда открыт документ.
      {
        const api = (
          window as unknown as {
            electronAPI?: { getPathForFile?: (file: File) => string | null };
          }
        ).electronAPI;
        for (const f of pdfs) {
          let path: string | null = null;
          try {
            path =
              api?.getPathForFile?.(f) ||
              (f as File & { path?: string }).path ||
              null;
          } catch {
            path = null;
          }
          recordRecent(f.name, path);
        }
      }
      (async () => {
        for (const pdf of pdfs) {
          try {
            const buffer = await pdf.arrayBuffer();
            await usePdfEditorStore.getState().openDocumentInTab(buffer, pdf.name);
          } catch (err) {
            toast({
              variant: "destructive",
              title: "Не удалось открыть файл",
              description: String(err),
            });
          }
        }
        toast({
          title: pdfs.length === 1 ? "Документ открыт в новой вкладке" : `Открыто вкладок: ${pdfs.length}`,
        });
      })();
    };
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("drop", onDrop);
    };
  }, []);

  const setCurrentPage = usePdfEditorStore((s) => s.setCurrentPage);
  const goToPage = (p: number) => { if (p >= 1 && p <= totalPages) setCurrentPage(p); };

  const currentRotation = pageRotations[currentPage] || 0;
  const normRotation = ((currentRotation % 360) + 360) % 360;
  const hasRotation = normRotation !== 0;
  const currentAdj = pageAdjustments[currentPage] || null;

  return (
    <div className="h-screen flex flex-col bg-slate-50" ref={containerRef}>
      {/* ─── Header: главное меню (Файл/Правка/Инструменты/Настройка/Справка) + логотип + имя файла ─── */}
      <header
        className="relative flex items-center justify-between gap-3 px-3 py-1.5 border-b border-slate-200/60 shrink-0 overflow-hidden"
        style={{ background: "var(--app-header-bg)" }}
      >
        {/* Decorative glow */}
        <div className="pointer-events-none absolute -top-20 left-1/3 h-40 w-80 rounded-full bg-emerald-300/15 blur-3xl" />
        <div className="relative flex items-center gap-2.5 min-w-0">
          {/* Строка меню приложения (v2.1.0) */}
          <MenuBar />
          <div className="h-6 w-px bg-slate-200/80 shrink-0" aria-hidden="true" />
          {/* Logo icon */}
          <div className="relative group shrink-0">
            <div className="h-8 w-8 rounded-lg overflow-hidden shadow-md shadow-emerald-500/25 ring-1 ring-black/10 transition-transform duration-200 group-hover:scale-105">
              <img src="/logo-new2.png" alt={t("Редактор PDF")} className="h-full w-full object-cover" />
            </div>
            <div className="absolute inset-0 rounded-lg ring-1 ring-inset ring-white/25 pointer-events-none" />
          </div>
          <div className="min-w-0 hidden sm:block">
            {/* П.8 ROADMAP: имя открытого файла; подзаголовок — страница N из M */}
            <h1
              className="text-sm font-bold text-slate-800 tracking-tight truncate max-w-[280px] leading-tight"
              title={fileName || t("Редактор PDF")}
            >
              {fileName || t("Редактор PDF")}
            </h1>
            <p className="text-[10px] text-slate-600 font-medium leading-tight hidden md:block">
              {pdfFile ? t("Страница {0} из {1}", [String(currentPage), String(totalPages)]) : t("Профессиональное редактирование документов")}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {isProcessing && (
            <div className="flex items-center gap-1.5 text-xs text-emerald-600 bg-emerald-50 px-2.5 py-1.5 rounded-lg border border-emerald-200/60">
              <Loader2 className="h-3 w-3 animate-spin" /> {t("Обработка...")}
            </div>
          )}
          {clipboardFragment && (
            <Badge variant="secondary" className="text-[10px] px-2.5 py-0.5 bg-violet-50 text-violet-700 border-violet-200/80 rounded-full font-medium">
              <Clipboard className="h-3 w-3 mr-1" /> {t("В буфере")}
            </Badge>
          )}
          {hasRotation && (
            <Badge variant="secondary" className="text-[10px] px-2.5 py-0.5 bg-violet-50 text-violet-700 border-violet-200/80 rounded-full font-medium">
              <Crop className="h-3 w-3 mr-1" /> {normRotation}°
            </Badge>
          )}
          {currentAdj && (currentAdj.brightness !== 0 || currentAdj.contrast !== 0) && (
            <Badge
              variant="secondary"
              className="text-[10px] px-2.5 py-0.5 bg-sky-50 text-sky-700 border-sky-200/80 rounded-full font-medium cursor-pointer hover:bg-sky-100 transition-colors"
              onClick={() => clearPageAdjustment(currentPage)}
              title={t("Сброс яркости / контраста")}
            >
              <SunMedium className="h-3 w-3 mr-1" /> Ярк:{currentAdj.brightness > 0 ? "+" : ""}{currentAdj.brightness} Конт:{currentAdj.contrast > 0 ? "+" : ""}{currentAdj.contrast}
            </Badge>
          )}
          {currentAdj?.colorMode && (
            <Badge
              variant="secondary"
              className="text-[10px] px-2.5 py-0.5 bg-slate-100 text-slate-700 border-slate-300/80 rounded-full font-medium cursor-pointer hover:bg-slate-200 transition-colors"
              onClick={() => usePdfEditorStore.getState().setPageColorMode(currentPage, null)}
              title={t("Нажмите, чтобы вернуть цвет странице")}
            >
              <Contrast className="h-3 w-3 mr-1" />
              {currentAdj.colorMode === "gray" ? t("Оттенки серого") : t("Чёрно-белый")}
            </Badge>
          )}
          {pickedColor && pdfFile && (
            <div className="flex items-center gap-1.5 bg-slate-50 px-2 py-1 rounded-lg border border-slate-200/60 shadow-sm">
              <div className="w-4 h-4 rounded-md shadow-sm ring-1 ring-black/10" style={{ backgroundColor: pickedColor }} />
              <span className="text-[10px] font-mono text-slate-500 font-medium">{pickedColor}</span>
            </div>
          )}
        </div>
      </header>

      {/* ─── Вкладки документов (v2.1.0 — вместо кнопки «Второй документ») ─── */}
      <TabStrip />

      {/* Toolbar */}
      <Toolbar />

      {/* ─── Main content area ─── */}
      <div className="flex flex-1 overflow-hidden">
        {/* Thumbnails sidebar */}
        {pdfFile && (
          <div className="w-[120px] border-r border-slate-200/60 bg-slate-50 flex flex-col shrink-0">
            <div className="text-[10px] font-semibold text-slate-500 uppercase tracking-widest px-2.5 py-2 border-b border-slate-100">
              Страницы
            </div>
            <ThumbnailSidebar target="primary" />
          </div>
        )}

        {/* Main viewer */}
        <div className="flex-1 flex flex-col overflow-hidden min-w-0 bg-slate-100">
          <CanvasViewer source="primary" />
          {pdfFile && <StatusBar />}
        </div>

      </div>

      {/* Диалог «Сохранить как» — спрашивает имя/место перед сохранением и экспортом */}
      <SaveAsDialog />

      {/* v2.1.6 (пдф.txt п.2): диалог «Сжать PDF» — пресеты DPI/качества как в FineReader */}
      <CompressDialog />

      {/* v2.1.6 (пдф.txt п.3): снегопад — активен только в теме «Новогодняя» */}
      <SnowfallOverlay />

      {/* П.26: палитра команд (Ctrl+K) */}
      <CommandPalette />

      {/* П.37: окно горячих клавиш с поиском */}
      <ShortcutsDialog />

      {/* v2.1.1 (пдф.txt п.2): окно «Свойства» документа — из меню «Файл» */}
      <PropertiesDialog />

      {/* v2.1.0: окно «Настройки» (тема, язык, горячие клавиши) — из меню «Настройка» */}
      <SettingsDialog />

      {/* v2.1.0: окно «О программе» — из меню «Справка» */}
      <AboutDialog />

      {/* v2.1.0: окно «Инструкция как пользоваться» — из меню «Справка» */}
      <HelpDialog open={helpDialogOpen} onClose={() => setHelpDialogOpen(false)} />

      {/* П.18: окно метрик памяти (меню «Справка» в Electron) */}
      <MemoryMetricsDialog open={memoryDialogOpen} onClose={() => setMemoryDialogOpen(false)} />

      {/* ROADMAP п. 6: окно «Веб-страница в PDF» (нативное меню Ctrl+Shift+U / строка меню) */}
      <WebToPdfDialog open={webToPdfOpen} onClose={() => setWebToPdfOpen(false)} />

      {/* Предпросмотр печати — внутри приложения, без новых окон. Все страницы сразу. */}
      <Dialog open={!!printPreviewPages || printPreviewBusy} onOpenChange={(o) => { if (!o && !printPreviewBusy) setPrintPreviewPages(null); }}>
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle>
              {t("Предпросмотр печати")} — {printPreviewPages ? `${printPreviewPages.length} ${printPreviewPages.length === 1 ? "страница" : "стр."}` : "подготовка..."}
            </DialogTitle>
            <DialogDescription className="sr-only">
              Просмотр страниц перед печатью.
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-[58vh] overflow-y-auto rounded-lg bg-slate-100 p-4 flex flex-col items-center gap-4 ed-fade-in">
            {printPreviewBusy ? (
              <div className="flex flex-col items-center gap-3 py-12">
                <div className="h-10 w-10 rounded-full border-4 border-emerald-200 border-t-emerald-500 animate-spin" />
                <p className="text-sm font-medium text-slate-600">{t("Рендер страниц...")} {printPreviewProgress}%</p>
              </div>
            ) : (
              printPreviewPages?.map((url, i) => (
                <img
                  key={i}
                  src={url}
                  alt={`Предпросмотр печати — страница ${i + 1}`}
                  className="max-w-full bg-white shadow-lg"
                />
              ))
            )}
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setPrintPreviewPages(null)} disabled={printPreviewBusy}>
              Закрыть
            </Button>
            <Button
              className="bg-emerald-600 hover:bg-emerald-700 text-white"
              disabled={!printPreviewPages || printPreviewBusy}
              onClick={() => {
                if (!printPreviewPages) return;
                const iframe = document.createElement("iframe");
                iframe.style.position = "fixed";
                iframe.style.right = "0";
                iframe.style.bottom = "0";
                iframe.style.width = "0";
                iframe.style.height = "0";
                iframe.style.border = "0";
                iframe.title = "Печать";
                document.body.appendChild(iframe);
                const doc = iframe.contentWindow?.document;
                if (doc) {
                  const images = printPreviewPages
                    .map((url, i) => `<img src="${url}" style="display:block;width:100%;margin:0 auto;${i < printPreviewPages.length - 1 ? "page-break-after:always;" : ""}"/>`)
                    .join("");
                  doc.open();
                  doc.write(
                    `<html><head><title>Печать</title><style>@page{margin:10mm}body{margin:0}img{max-width:100%}</style></head><body>${images}<script>window.onload=function(){window.focus();window.print();}<\/script></body></html>`
                  );
                  doc.close();
                }
                setTimeout(() => { iframe.remove(); }, 120000);
              }}
            >
              <Printer className="h-4 w-4 mr-1" /> {t("Печать всех страниц")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Processing overlay */}
      {isProcessing && (
        <div className="fixed inset-0 bg-black/10 backdrop-blur-[2px] z-50 flex items-center justify-center">
          <div className="bg-slate-50 rounded-2xl shadow-2xl p-8 flex flex-col items-center gap-4 border border-slate-200/50">
            <div className="relative">
              <div className="h-12 w-12 rounded-full border-4 border-emerald-200 border-t-emerald-500 animate-spin" />
            </div>
            <div className="text-center">
              <p className="text-sm font-semibold text-slate-700">{t("Обработка PDF")}</p>
              <p className="text-xs text-slate-400 mt-0.5">{t("Пожалуйста, подождите...")}</p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
