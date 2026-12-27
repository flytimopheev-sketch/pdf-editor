"use client";

import React, {
  useRef,
  useEffect,
  useState,
  useCallback,
  useMemo,
} from "react";
import {
  usePdfEditorStore,
  type TextAnnotation,
  type FragmentData,
  type PlacedFragment,
  type EraserStroke,
  type DrawingStroke,
  type MarkAnnotation,
  type StickyNote,
  type SearchMatch,
  type FlatSearchItem,
  type NativeTextRecord,
} from "@/lib/pdf-store";
// П.1/п.2 ROADMAP: нативная правка текста — движок + координатные хелперы
import {
  extractNativeTextObjects,
  viewerPointToPdf,
  pdfRectToViewerRect,
  viewerDeltaToPdf,
  type NativeTextObject,
  type NativeTextColor,
} from "@/lib/pdf-text-edit";
import { captureCanvasFragment, pickColorFromCanvas } from "@/lib/pdf-utils";
import { binarizePixels, applyColorModeToPageCanvas } from "@/lib/color-mode";
import { sampleEraserBackgroundColor, rectPerimeterPoints } from "@/lib/eraser-bg";
import { renderPageToCanvas, getPageRenderDims } from "@/lib/page-render";
import { applyFragmentEraserToImage } from "@/lib/fragment-erase";
import { pageCacheKey, getCachedBitmap, setCachedBitmap } from "@/lib/pdf-cache";
import { wrapAnnotationLines, measureAnnotationBlock } from "@/lib/text-metrics";
import { useToast } from "@/hooks/use-toast";
import { Loader2, CopyPlus, Trash2, ArrowUpToLine, Move, GripVertical, X } from "lucide-react";
import { t, useLang } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
// v2.1.6 (пдф.txt п.3): новогоднее оформление приветственного экрана
import { NewYearDecor, useNewYearTheme } from "./newyear-decor";

interface CanvasViewerProps {
  source: "primary" | "secondary";
}

// Толщина пера и размер ластика хранятся в глобальном store (настройки в тулбаре)
// v2.1.4 (FIX 3): заметки — нейтральный лаконичный стиль; поле note.color
// больше не влияет на вид (остаётся в данных ради совместимости undo).
// Цвета карточки: белый/zinc-200 (светлая) и zinc-900/zinc-700 (тёмная тема).
// Сохранение (drawStickyOnCanvas в page.tsx) рисует ту же нейтральную карточку.

/**
 * Убирает управляющие символы из вставляемого текста — источник «мусора»
 * вида \u20\u (мерцающих рамок/квадратиков) при вставке выделенного текста.
 * Перевод строки и табуляция сохраняются.
 */
function sanitizePastedText(raw: string): string {
  return raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, "");
}

// ── Нативная правка текста (п.1/п.2): модульные хелперы ─────────────

/** Цвет {r,g,b} 0..1 → CSS rgb() для канваса и полей ввода */
function nativeColorToCss(c: NativeTextColor): string {
  const ch = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255)));
  return `rgb(${ch(c.r)}, ${ch(c.g)}, ${ch(c.b)})`;
}

/** CSS #rrggbb / rgb() → {r,g,b} 0..1 (для записи цвета правки) */
function cssToNativeColor(css: string): NativeTextColor | null {
  const hex = css.trim().match(/^#([0-9a-f]{6})$/i);
  if (hex) {
    const n = parseInt(hex[1], 16);
    return { r: ((n >> 16) & 255) / 255, g: ((n >> 8) & 255) / 255, b: (n & 255) / 255 };
  }
  const rgb = css.match(/rgba?\((\d+)[,\s]+(\d+)[,\s]+(\d+)/);
  if (rgb) {
    return { r: +rgb[1] / 255, g: +rgb[2] / 255, b: +rgb[3] / 255 };
  }
  return null;
}

/**
 * Блок текстового объекта в координатах PDF (y-вверх): базовая линия ±
 * запас на выносные элементы (ascender/descender ~0.3 кегля).
 */
function nativeObjectPdfBox(obj: NativeTextObject): { x: number; y: number; w: number; h: number } {
  const pad = Math.max(1, obj.size * 0.1);
  return {
    x: obj.x - pad,
    y: obj.y - obj.size * 0.3,
    w: obj.width + 2 * pad,
    h: obj.size * 1.35,
  };
}

/** Расстояние от точки до прямоугольника (0 — внутри) */
function pointRectDistance(px: number, py: number, r: { x: number; y: number; w: number; h: number }): number {
  const dx = Math.max(r.x - px, 0, px - (r.x + r.w));
  const dy = Math.max(r.y - py, 0, py - (r.y + r.h));
  return Math.sqrt(dx * dx + dy * dy);
}

/**
 * Ближайший текстовый объект к точке PDF (в пределах threshold) —
 * для клика инструментом «Правка текста (нативно)».
 */
function nearestNativeObject(
  objects: NativeTextObject[],
  px: number,
  py: number,
  threshold: number,
): NativeTextObject | null {
  let best: NativeTextObject | null = null;
  let bestDist = Infinity;
  for (const obj of objects) {
    const d = pointRectDistance(px, py, nativeObjectPdfBox(obj));
    if (d < bestDist) {
      bestDist = d;
      best = obj;
    }
  }
  return bestDist <= threshold ? best : null;
}

/**
 * Сглаживание (как «смаз» в Photoshop): размывает изображение страницы под
 * штрихом кисти. Берёт снимок «под штрихом» (страница + уже нарисованные слои),
 * блюрит его и накладывает через маску формы штриха — идемпотентно при
 * перерисовке слоёв с нуля.
 *
 * Оптимизация: scratch-канвасы переиспользуются, а результат блюра кэшируется
 * на время рисования ОДНОГО штриха (при рисовании «низ» не меняется — меняется
 * только маска). Раньше на каждый mousemove создавались 3 полных канваса
 * + дорогой blur-проход.
 */
let scratchSnap: HTMLCanvasElement | null = null;
let scratchMask: HTMLCanvasElement | null = null;
let scratchOut: HTMLCanvasElement | null = null;
let smoothBlurCache: {
  key: string;
  w: number;
  h: number;
  radius: number;
  canvas: HTMLCanvasElement;
} | null = null;

function getScratchCanvas(ref: HTMLCanvasElement | null, w: number, h: number): HTMLCanvasElement | null {
  if (!ref) return null;
  if (ref.width !== w || ref.height !== h) {
    ref.width = w;
    ref.height = h;
  }
  return ref;
}

/** Сбросить кэш блюра (например, при смене документа/страницы) */
export function resetSmoothBrushCache(): void {
  smoothBlurCache = null;
}

// ── П.28: чистая маскировка — ластик красит цветом фона страницы ──────
// Вместо белых «заплаток» (на тёмных/серых сканах они бросаются в глаза)
// цвет берётся с краёв штриха — реальный фон страницы под ластиком.
// v2.1.4 (FIX 1): алгоритм вынесен в src/lib/eraser-bg.ts и общий с
// сохранением — заплатка в файле теперь гарантированно совпадает с превью
// и не сереет на плотном тексте (фильтр сэмплов по яркости).
const eraserBgCache = new Map<string, string>();

function sampleBackgroundColor(
  pageCanvas: HTMLCanvasElement | null,
  cacheKey: string,
  points: Array<{ x: number; y: number }>,
  radiusPx: number,
  scale: number,
): string {
  const cached = eraserBgCache.get(cacheKey);
  if (cached) return cached;
  const fallback = "rgb(255, 255, 255)";
  if (!pageCanvas || points.length === 0) return fallback;
  const ctx = pageCanvas.getContext("2d");
  if (!ctx) return fallback;
  // Точки приходят в координатах документа — переводим в пиксели канваса
  const pxPoints = points.map((p) => ({ x: p.x * scale, y: p.y * scale }));
  const color = sampleEraserBackgroundColor(ctx, pageCanvas.width, pageCanvas.height, pxPoints, radiusPx);
  if (eraserBgCache.size > 500) eraserBgCache.clear();
  eraserBgCache.set(cacheKey, color);
  return color;
}

// v2.1.5 (пдф.txt п.5): кэш «стёртых» канвасов слоёв фрагментов (ластик слоя).
// Ключ — id фрагмента + версия штрихов + размер битмапа; канвас с прозрачными
// дырками строится в applyFragmentEraserToImage. Ограничен по числу записей.
const erasedFragmentCanvasCache = new Map<string, HTMLCanvasElement>();

function getErasedFragmentCanvas(
  fp: { id: string; fragment: { width: number; height: number } },
  img: HTMLImageElement | HTMLCanvasElement,
  strokes: EraserStroke[],
): HTMLCanvasElement {
  const key = `${fp.id}|${strokes.length}|${strokes[strokes.length - 1]?.id ?? ""}|${Math.round(fp.fragment.width)}x${Math.round(fp.fragment.height)}`;
  const hit = erasedFragmentCanvasCache.get(key);
  if (hit) return hit;
  const canvas = applyFragmentEraserToImage(img, strokes, fp.fragment.width, fp.fragment.height);
  if (erasedFragmentCanvasCache.size > 8) erasedFragmentCanvasCache.clear();
  erasedFragmentCanvasCache.set(key, canvas);
  return canvas;
}

function drawSmoothStrokeLive(
  overlayCtx: CanvasRenderingContext2D,
  bgCanvas: HTMLCanvasElement | null,
  overlayCanvas: HTMLCanvasElement | null,
  points: Array<{ x: number; y: number }>,
  width: number,
  scale: number,
  cacheKey?: string
) {
  if (!overlayCanvas || points.length < 2) return;
  const w = overlayCanvas.width;
  const h = overlayCanvas.height;
  const radius = Math.max(2, width * scale * 0.5);

  // 1-2. Снимок «под штрихом» + блюр — кэшируется на время штриха
  let blur: HTMLCanvasElement;
  if (
    cacheKey &&
    smoothBlurCache &&
    smoothBlurCache.key === cacheKey &&
    smoothBlurCache.w === w &&
    smoothBlurCache.h === h &&
    smoothBlurCache.radius === radius
  ) {
    blur = smoothBlurCache.canvas;
  } else {
    const snap = getScratchCanvas(scratchSnap || (scratchSnap = document.createElement("canvas")), w, h);
    const sctx = snap?.getContext("2d");
    if (!snap || !sctx) return;
    sctx.clearRect(0, 0, w, h);
    if (bgCanvas) sctx.drawImage(bgCanvas, 0, 0);
    sctx.drawImage(overlayCanvas, 0, 0);

    blur = document.createElement("canvas");
    blur.width = w;
    blur.height = h;
    const bctx = blur.getContext("2d");
    if (!bctx) return;
    bctx.filter = `blur(${radius}px)`;
    bctx.drawImage(snap, 0, 0);
    bctx.filter = "none";

    if (cacheKey) {
      smoothBlurCache = { key: cacheKey, w, h, radius, canvas: blur };
    }
  }

  // 3. Маска штриха — толстая линия по точкам (scratch-канвас)
  const mask = getScratchCanvas(scratchMask || (scratchMask = document.createElement("canvas")), w, h);
  const mctx = mask?.getContext("2d");
  if (!mask || !mctx) return;
  mctx.clearRect(0, 0, w, h);
  mctx.strokeStyle = "#ffffff";
  mctx.lineWidth = width * scale;
  mctx.lineCap = "round";
  mctx.lineJoin = "round";
  mctx.beginPath();
  mctx.moveTo(points[0].x * scale, points[0].y * scale);
  for (let i = 1; i < points.length; i++) {
    mctx.lineTo(points[i].x * scale, points[i].y * scale);
  }
  mctx.stroke();

  // 4. Блюр ∩ маска → на overlay (кэшированный блюр не мутируем —
  //    собираем в отдельный scratch-канвас)
  const out = getScratchCanvas(scratchOut || (scratchOut = document.createElement("canvas")), w, h);
  const octx = out?.getContext("2d");
  if (!out || !octx) return;
  octx.clearRect(0, 0, w, h);
  octx.drawImage(blur, 0, 0);
  octx.globalCompositeOperation = "destination-in";
  octx.drawImage(mask, 0, 0);
  octx.globalCompositeOperation = "source-over";
  overlayCtx.drawImage(out, 0, 0);
}

export function CanvasViewer({ source }: CanvasViewerProps) {
  useLang();
  // v2.1.6: активна ли новогодняя тема (снежная сценка в пустом состоянии)
  const isNewYear = useNewYearTheme();
  // П.16: точечные селекторы вместо подписки на весь store.
  // Действия zustand стабильны — их селекторы не вызывают перерисовку.
  const store = {
    pdfJsDoc: usePdfEditorStore((s) => s.pdfJsDoc),
    secondaryPdfJsDoc: usePdfEditorStore((s) => s.secondaryPdfJsDoc),
    currentPage: usePdfEditorStore((s) => (source === "primary" ? s.currentPage : s.secondaryCurrentPage)),
    zoomLevel: usePdfEditorStore((s) => s.zoomLevel),
    activeTool: usePdfEditorStore((s) => s.activeTool),
    pageRotations: usePdfEditorStore((s) => s.pageRotations),
    pageAdjustments: usePdfEditorStore((s) => s.pageAdjustments),
    docVersion: usePdfEditorStore((s) => s.docVersion),
    uiMode: usePdfEditorStore((s) => s.uiMode),
    placedFragments: usePdfEditorStore((s) => s.placedFragments),
    stickyNotes: usePdfEditorStore((s) => s.stickyNotes),
    drawingStrokes: usePdfEditorStore((s) => s.drawingStrokes),
    eraserStrokes: usePdfEditorStore((s) => s.eraserStrokes),
    // v2.1.5 (пдф.txt п.5): ластик слоя — штрихи по id фрагмента
    fragmentEraser: usePdfEditorStore((s) => s.fragmentEraser),
    markAnnotations: usePdfEditorStore((s) => s.markAnnotations),
    textAnnotations: usePdfEditorStore((s) => s.textAnnotations),
    flatSearchItems: usePdfEditorStore((s) => s.flatSearchItems),
    searchCurrentMatchIndex: usePdfEditorStore((s) => s.searchCurrentMatchIndex),
    penWidth: usePdfEditorStore((s) => s.penWidth),
    eraserSize: usePdfEditorStore((s) => s.eraserSize),
    currentTextColor: usePdfEditorStore((s) => s.currentTextColor),
    currentFont: usePdfEditorStore((s) => s.currentFont),
    currentFontSize: usePdfEditorStore((s) => s.currentFontSize),
    clipboardFragment: usePdfEditorStore((s) => s.clipboardFragment),
    selectedFragment: usePdfEditorStore((s) => s.selectedFragment),
    fileName: usePdfEditorStore((s) => s.fileName),
    secondaryFileName: usePdfEditorStore((s) => s.secondaryFileName),
    // П.1/п.2 ROADMAP: байты документа и отложенные нативные правки текста
    pdfFile: usePdfEditorStore((s) => s.pdfFile),
    nativeTextEdits: usePdfEditorStore((s) => s.nativeTextEdits),
    // Действия zustand стабильны — перерисовки не вызывают
    pushHistory: usePdfEditorStore((s) => s.pushHistory),
    addPlacedFragment: usePdfEditorStore((s) => s.addPlacedFragment),
    updatePlacedFragment: usePdfEditorStore((s) => s.updatePlacedFragment),
    removePlacedFragment: usePdfEditorStore((s) => s.removePlacedFragment),
    bringFragmentToFront: usePdfEditorStore((s) => s.bringFragmentToFront),
    addEraserStroke: usePdfEditorStore((s) => s.addEraserStroke),
    // v2.1.5 (пдф.txt п.5): ластик слоя
    addFragmentEraserStroke: usePdfEditorStore((s) => s.addFragmentEraserStroke),
    addDrawingStroke: usePdfEditorStore((s) => s.addDrawingStroke),
    removeDrawingStroke: usePdfEditorStore((s) => s.removeDrawingStroke),
    addStickyNote: usePdfEditorStore((s) => s.addStickyNote),
    updateStickyNote: usePdfEditorStore((s) => s.updateStickyNote),
    removeStickyNote: usePdfEditorStore((s) => s.removeStickyNote),
    addMarkAnnotation: usePdfEditorStore((s) => s.addMarkAnnotation),
    removeMarkAnnotation: usePdfEditorStore((s) => s.removeMarkAnnotation),
    addTextAnnotation: usePdfEditorStore((s) => s.addTextAnnotation),
    updateTextAnnotation: usePdfEditorStore((s) => s.updateTextAnnotation),
    removeTextAnnotation: usePdfEditorStore((s) => s.removeTextAnnotation),
    setActiveTool: usePdfEditorStore((s) => s.setActiveTool),
    setPickedColor: usePdfEditorStore((s) => s.setPickedColor),
    setSelectedFragment: usePdfEditorStore((s) => s.setSelectedFragment),
    setClipboardFragment: usePdfEditorStore((s) => s.setClipboardFragment),
    copyFragment: usePdfEditorStore((s) => s.copyFragment),
    setZoomLevel: usePdfEditorStore((s) => s.setZoomLevel),
    undo: usePdfEditorStore((s) => s.undo),
    redo: usePdfEditorStore((s) => s.redo),
  };
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);

  const imageCacheRef = useRef<Map<string, HTMLImageElement>>(new Map());
  // П.1/п.2: базовый поворот страницы (/Rotate метаданные) и размеры MediaBox —
  // заполняются при рендере страницы; нужны для перевода doc↔PDF координат
  const baseRotationRef = useRef(0);
  const mediaDimsRef = useRef({ pw: 0, ph: 0 });

  // Lazy history push for drag-like interactions:
  // the "layer" is pushed once on the first actual move, further moves are silent
  const fragInteractionRef = useRef<{ pushed: boolean; label: string } | null>(null);
  const stickyInteractionRef = useRef<{ pushed: boolean } | null>(null);
  // v2.1.4 (FIX 3): текст заметки до открытия попапа — для кнопки «Отмена»
  const stickyOriginalTextRef = useRef<string>("");
  // v2.1.4 (FIX 3): ручное распознавание двойного нажатия на заметке —
  // preventDefault на pointerdown подавляет compat-события мыши, и нативный
  // dblclick в некоторых движках не срабатывает
  const lastStickyTapRef = useRef<{ id: string | null; time: number }>({ id: null, time: 0 });
  // v2.1.3: отложенный слой истории для перетаскивания текста
  const textInteractionRef = useRef<{ pushed: boolean } | null>(null);

  const [rendering, setRendering] = useState(false);
  const [canvasSize, setCanvasSize] = useState({ width: 0, height: 0 });
  const [pageDims, setPageDims] = useState({ width: 0, height: 0 });
  const [selectionRect, setSelectionRect] = useState<{
    startX: number;
    startY: number;
    endX: number;
    endY: number;
  } | null>(null);
  const [isDrawing, setIsDrawing] = useState(false);
  const [textPosition, setTextPosition] = useState<{ x: number; y: number } | null>(null);
  const [editingAnnotation, setEditingAnnotation] = useState<TextAnnotation | null>(null);
  const [textInput, setTextInput] = useState("");
  // v2.1.3 (пдф.txt п.2): перетаскивание текстовой аннотации.
  // viaTool — драг начался при активном инструменте «Текст»;
  // moved — курсор реально сдвинулся (иначе клик открывает редактор).
  const [draggingText, setDraggingText] = useState<{
    id: string;
    offsetX: number;
    offsetY: number;
    startX: number;
    startY: number;
    moved: boolean;
    viaTool: boolean;
  } | null>(null);
  // v2.1.4 (FIX 2): выбранная текстовая аннотация — стрелки клавиатуры
  // двигают её (1 pt, Shift+стрелки — 10 pt), как у выделенного фрагмента
  const [selectedTextId, setSelectedTextId] = useState<string | null>(null);

  // ── Нативная правка текста (п.1/п.2 ROADMAP) ──
  // Кэш извлечённых объектов: ключ "docVersion:page" — сам инвалидируется
  // при смене документа/байтов (docVersion растёт на каждое обновление).
  const nativeTextCacheRef = useRef<Map<string, NativeTextObject[]>>(new Map());
  const [nativeObjects, setNativeObjects] = useState<NativeTextObject[]>([]);
  // Выбранный объект (рамка-выделение) и черновик правки (диалог)
  const [nativeSelected, setNativeSelected] = useState<NativeTextObject | null>(null);
  const [nativeDialogOpen, setNativeDialogOpen] = useState(false);
  const [nativeDraftText, setNativeDraftText] = useState("");
  const [nativeDraftSize, setNativeDraftSize] = useState("12");
  const [nativeDraftColor, setNativeDraftColor] = useState("#000000");
  // Накопленное смещение выбранного объекта (PDF units, y-вверх).
  // Живёт как pending до «Применить»; «Отмена» сбрасывает.
  const [nativePending, setNativePending] = useState({ dx: 0, dy: 0 });
  // Живое перетаскивание выделенного объекта (старт в пикселях канваса).
  // moved — курсор реально сдвинулся (иначе клик переоткрывает диалог).
  const [nativeDragging, setNativeDragging] = useState<{
    startX: number;
    startY: number;
    baseDx: number;
    baseDy: number;
    moved: boolean;
  } | null>(null);
  const [capturing, setCapturing] = useState(false);

  // Drop-zone (empty state, primary only): PDF или изображения можно перетащить
  const isPrimary = source === "primary";
  const [dropActive, setDropActive] = useState(false);
  const { toast } = useToast();

  const handleEmptyDrop = useCallback(
    async (ev: React.DragEvent) => {
      ev.preventDefault();
      setDropActive(false);
      if (source !== "primary") return;
      const files = Array.from(ev.dataTransfer.files || []);
      if (!files.length) return;
      const images = files.filter((f) => f.type.startsWith("image/"));
      const pdf = files.find(
        (f) => f.type === "application/pdf" || /\.pdf$/i.test(f.name),
      );
      try {
        if (images.length > 0) {
          const { convertAndOpenImages } = await import("@/lib/image-to-pdf");
          const res = await convertAndOpenImages(images);
          toast({
            title: res.appended
              ? "Изображения добавлены в документ"
              : "Изображения преобразованы в PDF",
            description: `${res.pageCount} ${res.pageCount === 1 ? "страница" : "стр."} готово`,
          });
        } else if (pdf) {
          const buffer = await pdf.arrayBuffer();
          await usePdfEditorStore.getState().loadPdf(buffer, pdf.name);
        }
      } catch (err) {
        toast({
          variant: "destructive",
          title: "Не удалось открыть файл",
          description: String(err instanceof Error ? err.message : err),
        });
      }
    },
    [source, toast],
  );

  // Eraser state
  const [isErasing, setIsErasing] = useState(false);
  const [currentEraserStroke, setCurrentEraserStroke] = useState<
    Array<{ x: number; y: number }>
  >([]);

  // v2.1.5 (пдф.txt п.5): ластик слоя — стирание внутри ВЫБРАННОГО фрагмента.
  // Точки в БИТМАПНЫХ координатах фрагмента; brushSize конвертируется в
  // битмап при завершении жеста (дырки масштабируются вместе с фрагментом).
  const [isFragErasing, setIsFragErasing] = useState(false);
  const [currentFragEraser, setCurrentFragEraser] = useState<{
    fragId: string;
    points: Array<{ x: number; y: number }>;
  } | null>(null);
  const fragEraseToastShownRef = useRef(false);

  // Индикатор области кисти (ластик / перо / осветление / затемнение / сглаживание):
  // текущая позиция мыши в пикселях канваса — рисуем круг-курсор на оверлее
  const [brushCursor, setBrushCursor] = useState<{ x: number; y: number } | null>(null);

  // Pen / free drawing state
  const [isPenDrawing, setIsPenDrawing] = useState(false);
  const [currentPenStroke, setCurrentPenStroke] = useState<
    Array<{ x: number; y: number }>
  >([]);
  // Толщина пера и ластика теперь в глобальном store — настраиваются в тулбаре

  // Mark drawing state (highlight / underline / strikethrough)
  const [isMarkDrawing, setIsMarkDrawing] = useState(false);

  // Sticky note editing / drag state
  const [editingStickyId, setEditingStickyId] = useState<string | null>(null);
  const [stickyDragState, setStickyDragState] = useState<{
    id: string;
    offsetX: number;
    offsetY: number;
  } | null>(null);

  // Fragment selection / drag / resize
  const [selectedPlacedId, setSelectedPlacedId] = useState<string | null>(null);
  const [draggingFragment, setDraggingFragment] = useState<{
    id: string;
    offsetX: number;
    offsetY: number;
  } | null>(null);
  const [resizingFragment, setResizingFragment] = useState<{
    id: string;
    handle: "nw" | "ne" | "sw" | "se" | "n" | "s" | "e" | "w";
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    origW: number;
    origH: number;
  } | null>(null);

  // ---------- Source-specific state ----------
  const doc = source === "primary" ? store.pdfJsDoc : store.secondaryPdfJsDoc;
  // currentPage в bundle уже выбран по source (primary/secondary)
  const currentPage = store.currentPage;
  const zoom = store.zoomLevel;
  const activeTool = store.activeTool;
  const pageRotations = store.pageRotations;
  const pageAdjustments = store.pageAdjustments;
  const docVersion = store.docVersion;

  // Кисть в стиле Photoshop: активная кисть может быть осветлением/затемнением/сглаживанием
  const brushToolKind: DrawingStroke["kind"] =
    activeTool === "lighten" || activeTool === "darken" || activeTool === "smooth"
      ? activeTool
      : "pen";

  // ---------- Filtered arrays ----------
  const myFragments = useMemo(
    () =>
      store.placedFragments.filter(
        (f) => f.source === source && f.pageIndex === currentPage
      ),
    [store.placedFragments, source, currentPage]
  );

  const myStickyNotes = useMemo(
    () => store.stickyNotes.filter((n) => n.source === source && n.pageIndex === currentPage),
    [store.stickyNotes, source, currentPage]
  );

  // v2.1.3 (пдф.txt п.2): аннотации текста этой страницы — для хит-теста,
  // перетаскивания и повторного редактирования
  const myTextAnnotations = useMemo(
    () => store.textAnnotations.filter((a) => a.source === source && a.pageIndex === currentPage),
    [store.textAnnotations, source, currentPage]
  );

  const myDrawingStrokes = useMemo(
    () =>
      store.drawingStrokes.filter(
        (s) => s.source === source && s.pageIndex === currentPage
      ),
    [store.drawingStrokes, source, currentPage]
  );

  const myEraserStrokes = useMemo(
    () =>
      store.eraserStrokes.filter(
        (s) => s.source === source && s.pageIndex === currentPage
      ),
    [store.eraserStrokes, source, currentPage]
  );

  const myMarkAnnotations = useMemo(
    () => store.markAnnotations.filter((m) => m.source === source && m.pageIndex === currentPage),
    [store.markAnnotations, source, currentPage]
  );

  const mySearchItems = useMemo(
    () => store.flatSearchItems.filter((item) => item.pageIndex === currentPage),
    [store.flatSearchItems, currentPage]
  );

  // Compute global index offset for search items on this page
  const searchGlobalOffset = useMemo(() => {
    let offset = 0;
    for (const item of store.flatSearchItems) {
      if (item.pageIndex === currentPage) break;
      offset++;
    }
    return offset;
  }, [store.flatSearchItems, currentPage]);

  // ---------- Computed values ----------
  const rotation = ((pageRotations[currentPage] || 0) % 360 + 360) % 360;
  const scale = zoom * 1.5;

  // ── Нативная правка текста (п.1/п.2) ──
  // Эффективный поворот страницы (метаданные /Rotate + пользовательский) и
  // размеры MediaBox — параметры координатных хелперов движка.
  // До первого рендера MediaBox выводится из pageDims (вьюпорт, повернутый).
  const effRotation = (((baseRotationRef.current + rotation) % 360) + 360) % 360;
  const mediaDims = useMemo(() => {
    if (mediaDimsRef.current.pw > 0 && mediaDimsRef.current.ph > 0) {
      return { pw: mediaDimsRef.current.pw, ph: mediaDimsRef.current.ph };
    }
    // pageDims — размеры вьюпорта: при 90°/270° ширина/высота поменялись местами
    if (rotation % 180 === 0) return { pw: pageDims.width, ph: pageDims.height };
    return { pw: pageDims.height, ph: pageDims.width };
    // mediaDimsRef — ref: читается безопасно, обновляется синхронно с рендером
  }, [pageDims.width, pageDims.height, rotation, docVersion, currentPage]);

  /**
   * Свести накопленные нативные правки этой страницы (как mergeEdits движка):
   * смещения суммируются, текст/кегль/цвет — последнее значение.
   * Учитываются только правки, привязанные к текущим байтам документа.
   */
  const nativeMergedEdits = useMemo(() => {
    const map = new Map<number, {
      kind: "replace" | "move" | "delete";
      newText?: string;
      size?: number;
      colorRGB?: NativeTextColor;
      dx: number;
      dy: number;
    }>();
    for (const r of store.nativeTextEdits) {
      if (r.pdfFileRef !== store.pdfFile || r.page !== currentPage) continue;
      let m = map.get(r.opIndex);
      if (!m) {
        m = { kind: "move", dx: 0, dy: 0 };
        map.set(r.opIndex, m);
      }
      m.dx += r.dx || 0;
      m.dy += r.dy || 0;
      if (r.newText !== undefined) m.newText = r.newText;
      if (r.size !== undefined && r.size > 0) m.size = r.size;
      if (r.colorRGB) m.colorRGB = r.colorRGB;
      if (r.kind === "delete") {
        m.kind = "delete";
        m.newText = undefined;
        m.size = undefined;
        m.colorRGB = undefined;
      } else {
        m.kind = m.newText !== undefined || m.size !== undefined || m.colorRGB !== undefined
          ? "replace"
          : "move";
      }
    }
    return map;
  }, [store.nativeTextEdits, store.pdfFile, currentPage]);

  /** Открыть диалог правки для выбранного объекта (предзаполнение черновика) */
  const openNativeDialog = (obj: NativeTextObject) => {
    const applied = nativeMergedEdits.get(obj.opIndex);
    setNativeSelected(obj);
    setNativeDraftText(applied?.newText ?? obj.text);
    setNativeDraftSize(String(Math.round((applied?.size ?? obj.size) * 10) / 10));
    setNativeDraftColor(nativeColorToCss(applied?.colorRGB ?? obj.colorRGB));
    setNativePending({ dx: 0, dy: 0 });
    setNativeDialogOpen(true);
  };

  /** Закрыть диалог без применения («Отмена») — pending-смещение сбрасывается */
  const closeNativeDialog = () => {
    setNativeDialogOpen(false);
    setNativeSelected(null);
    setNativePending({ dx: 0, dy: 0 });
  };

  /** «Применить»: заменить/переместить исходный текст (отложенная правка в store) */
  const handleNativeApply = () => {
    const obj = nativeSelected;
    if (!obj) return;
    const st = usePdfEditorStore.getState();
    if (!st.pdfFile) return;
    const size = parseFloat(nativeDraftSize.replace(",", "."));
    const colorRGB = cssToNativeColor(nativeDraftColor);
    const textChanged = nativeDraftText !== obj.text;
    const sizeChanged = Number.isFinite(size) && size > 0 && Math.abs(size - obj.size) > 0.25;
    const colorChanged =
      !!colorRGB &&
      (Math.abs(colorRGB.r - obj.colorRGB.r) > 0.02 ||
        Math.abs(colorRGB.g - obj.colorRGB.g) > 0.02 ||
        Math.abs(colorRGB.b - obj.colorRGB.b) > 0.02);
    const offset = Math.abs(nativePending.dx) > 0.01 || Math.abs(nativePending.dy) > 0.01;
    if (!textChanged && !sizeChanged && !colorChanged && !offset) {
      // Нечего менять
      closeNativeDialog();
      return;
    }
    const baseRecord = {
      id: `nte-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      page: obj.page,
      opIndex: obj.opIndex,
      dx: nativePending.dx,
      dy: nativePending.dy,
      baseFontName: obj.baseFontName,
      originalText: obj.text,
      originalSize: obj.size,
      originalColor: { ...obj.colorRGB },
      source: "primary" as const,
      docVersion: st.docVersion,
      pdfFileRef: st.pdfFile,
    };
    if (textChanged && nativeDraftText.length === 0) {
      // Пустой новый текст = удалить исходный объект целиком
      st.addNativeTextEdit({ ...baseRecord, kind: "delete" });
      toast({ title: t("Текст удалён из документа (нативно)") });
      setNativeDialogOpen(false);
      setNativeSelected(null);
      setNativePending({ dx: 0, dy: 0 });
      return;
    }
    const record: NativeTextRecord = {
      ...baseRecord,
      kind: textChanged || sizeChanged || colorChanged ? "replace" : "move",
      ...(textChanged ? { newText: nativeDraftText } : {}),
      ...(sizeChanged ? { size } : {}),
      ...(colorChanged && colorRGB ? { colorRGB } : {}),
    };
    st.addNativeTextEdit(record);
    toast({ title: t("Правка применена. Сохраните документ, чтобы вшить её в PDF.") });
    setNativeDialogOpen(false);
    setNativePending({ dx: 0, dy: 0 });
    // Выбор сохраняем — стрелки продолжают двигать объект (коалесинг в один слой)
  };

  /** «Удалить»: убрать исходный текст из потока (отложенная правка в store) */
  const handleNativeDelete = () => {
    const obj = nativeSelected;
    if (!obj) return;
    const st = usePdfEditorStore.getState();
    if (!st.pdfFile) return;
    st.addNativeTextEdit({
      id: `nte-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      page: obj.page,
      opIndex: obj.opIndex,
      kind: "delete",
      dx: 0,
      dy: 0,
      baseFontName: obj.baseFontName,
      originalText: obj.text,
      originalSize: obj.size,
      originalColor: { ...obj.colorRGB },
      source: "primary",
      docVersion: st.docVersion,
      pdfFileRef: st.pdfFile,
    });
    toast({ title: t("Текст удалён из документа (нативно)") });
    setNativeDialogOpen(false);
    setNativeSelected(null);
    setNativePending({ dx: 0, dy: 0 });
  };

  // ── Извлечение текстовых объектов страницы (п.1) ──
  // Кэш на (docVersion, страница); извлечение ленивое — только когда
  // инструмент активен или на странице есть применённые правки (для превью).
  useEffect(() => {
    if (source !== "primary" || !store.pdfFile) {
      setNativeObjects([]);
      return;
    }
    const hasEdits = store.nativeTextEdits.some(
      (r) => r.pdfFileRef === store.pdfFile && r.page === currentPage,
    );
    if (activeTool !== "native-text" && !hasEdits) {
      setNativeObjects([]);
      return;
    }
    const key = `${docVersion}:${currentPage}`;
    const cached = nativeTextCacheRef.current.get(key);
    if (cached) {
      setNativeObjects(cached);
      return;
    }
    let alive = true;
    extractNativeTextObjects(store.pdfFile, currentPage)
      .then((objs) => {
        if (!alive) return;
        if (nativeTextCacheRef.current.size > 32) nativeTextCacheRef.current.clear();
        nativeTextCacheRef.current.set(key, objs);
        setNativeObjects(objs);
      })
      .catch(() => {
        // движок не бросает исключений, но перестрахуемся
      });
    return () => {
      alive = false;
    };
  }, [source, store.pdfFile, store.nativeTextEdits, docVersion, currentPage, activeTool]);

  // Смена страницы/документа сбрасывает выбор и диалог нативной правки
  useEffect(() => {
    setNativeSelected(null);
    setNativeDialogOpen(false);
    setNativePending({ dx: 0, dy: 0 });
    setNativeDragging(null);
  }, [currentPage, source, docVersion]);

  // Уход с инструмента «Правка текста (нативно)» закрывает диалог/выбор
  useEffect(() => {
    if (activeTool !== "native-text") {
      setNativeDialogOpen(false);
      setNativeSelected(null);
      setNativePending({ dx: 0, dy: 0 });
      setNativeDragging(null);
    }
  }, [activeTool]);

  const currentAdjustment =
    source === "primary" ? pageAdjustments[currentPage] || null : null;
  // v2.1.0: режим цвета страницы (оттенки серого / чёрно-белое) — как CSS-фильтр.
  // Ч/б — ТОЛЬКО grayscale в CSS (точная бинаризация выполняется в renderPage,
  // см. applyBinarizeToCanvas) — иначе превью не совпадает с сохранением.
  const cssFilter = currentAdjustment
    ? [
        currentAdjustment.brightness || currentAdjustment.contrast
          ? `brightness(${1 + currentAdjustment.brightness / 100}) contrast(${
              1 + currentAdjustment.contrast / 100
            })`
          : "",
        currentAdjustment.colorMode === "gray" ? "grayscale(1)" : "",
      ]
        .filter(Boolean)
        .join(" ") || "none"
    : "none";

  // ---------- Preload fragment images ----------
  useEffect(() => {
    for (const fp of myFragments) {
      const src = fp.fragment.imageData;
      if (!src || imageCacheRef.current.has(src)) continue;
      const img = new Image();
      img.src = src;
      if (img.complete && img.naturalWidth > 0) {
        imageCacheRef.current.set(src, img);
      } else {
        img.onload = () => {
          imageCacheRef.current.set(src, img);
          drawOverlays();
        };
        img.onerror = () => {
          console.warn("Failed to load fragment image");
        };
      }
    }
  }, [myFragments]);

  // ---------- Render PDF page to canvas (with bitmap cache) ----------
  // v2.1.6 (пдф.txt п.1): generation-guard против гонки асинхронных рендеров.
  // Раньше при быстрых сменах поворота/страницы/масштаба два рендера шли
  // параллельно (await getPage…), и УСТАРЕВШИЙ завершался последним —
  // перезаписывал канвас старыми размерами/содержимым: страница визуально
  // «откатывалась» (выглядело как «поворот на 1° не работает»). Теперь:
  // 1) каждый рендер получает номер поколения; после каждого await
  //    проверяем актуальность — устаревший тихо выходит;
  // 2) сам рендер идёт в ОТДЕЛЬНЫЙ канвас, запись в живой канвас —
  //    синхронная и только если рендер всё ещё актуален.
  const renderGenRef = useRef(0);
  const renderPage = useCallback(async () => {
    if (!doc || !canvasRef.current) return;
    const gen = ++renderGenRef.current;
    // Self-heal: страница вне диапазона (например, после отмены добавленных страниц)
    if (currentPage > doc.numPages || currentPage < 1) {
      const safe = Math.max(1, Math.min(currentPage, doc.numPages || 1));
      if (source === "primary") usePdfEditorStore.getState().setCurrentPage(safe);
      else usePdfEditorStore.getState().setSecondaryCurrentPage(safe);
      return;
    }
    setRendering(true);

    try {
      const page = await doc.getPage(currentPage);
      // Пока ждали страницу мог начаться более новый рендер — не мешаем ему
      if (gen !== renderGenRef.current) return;
      // Учитываем /Rotate метаданные страницы: итог = метаданные + пользовательский
      const baseRotation = ((page.rotate || 0) % 360 + 360) % 360;
      const totalRotation = ((baseRotation + rotation) % 360 + 360) % 360;
      // П.1/п.2: базовый поворот и MediaBox страницы — для перевода
      // doc↔PDF координат в нативной правке текста (page.view = видимая область)
      baseRotationRef.current = baseRotation;
      try {
        const view = (page as { view?: number[] }).view;
        if (view && view.length === 4) {
          mediaDimsRef.current = { pw: view[2] - view[0], ph: view[3] - view[1] };
        }
      } catch {
        // не критично — останутся прежние/нулевые размеры (лучше fallback ниже)
      }
      // v2.1.5 (пдф.txt п.1): произвольный угол (тонкий поворот ±1°) больше не
      // роняет pdf.js («Invalid rotation») — рендер идёт через page-render.ts:
      // база кратна 90° + канвас-доворот на остаток.
      const canvas = canvasRef.current;
      const dims = getPageRenderDims(page, scale, totalRotation);
      canvas.width = dims.width;
      canvas.height = dims.height;
      setCanvasSize({ width: dims.width, height: dims.height });

      // Store original page dimensions (scale=1, rotation=0)
      const origViewport = page.getViewport({ scale: 1, rotation: 0 });
      setPageDims({ width: origViewport.width, height: origViewport.height });

      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      // Check cache (docVersion guards against stale bitmaps after document changes)
      const key = pageCacheKey(source, docVersion, currentPage, zoom, totalRotation);
      const cached = getCachedBitmap(key);
      if (cached && cached.width === Math.round(dims.width) && cached.height === Math.round(dims.height)) {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(cached, 0, 0);
      } else {
        // Render PDF page в отдельный канвас (кэш промахнулся — рендерим с доворотом);
        // запись в живой канвас ниже — только если рендер всё ещё актуален
        const rendered = await renderPageToCanvas(page, scale, totalRotation);
        if (gen !== renderGenRef.current) return;
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(rendered, 0, 0);
        // Cache as ImageBitmap
        try {
          const bitmap = await createImageBitmap(rendered);
          setCachedBitmap(key, bitmap);
        } catch {
          // ImageBitmap not supported in some contexts, skip cache
        }
      }

      // v2.1.0: точная бинаризация ч/б прямо в превью (CSS-контраст не даёт настоящий ч/б).
      // Кэш хранит цветной растровый вид — бинаризуем только видимую канву.
      if (currentAdjustment?.colorMode === "bw") {
        applyColorModeToPageCanvas(canvas, "bw");
      }

      if (gen !== renderGenRef.current) return;
      if (overlayCanvasRef.current) {
        overlayCanvasRef.current.width = dims.width;
        overlayCanvasRef.current.height = dims.height;
        drawOverlays();
      }
    } catch (err) {
      console.error("Error rendering page:", err);
    } finally {
      // Актуальный рендер сам снимет индикатор; устаревший не трогает его
      if (gen === renderGenRef.current) setRendering(false);
    }
  }, [doc, currentPage, zoom, rotation, source, scale, docVersion, currentAdjustment?.colorMode]);

  // ---------- Transform fragment coords between rotations ----------
  // Fragments are placed in viewport coords at a given rotation.
  // When rotation changes, we transform: viewport(rot1) → PDF canonical → viewport(rot2)
  const transformFragmentRotation = useCallback(
    (fx: number, fy: number, fw: number, fh: number, fromRot: number) => {
      const normFrom = ((fromRot % 360) + 360) % 360;
      const normTo = rotation;
      if (normFrom === normTo || pageDims.width === 0) return { x: fx, y: fy, w: fw, h: fh };

      const pw = pageDims.width; // original page width (at scale 1, rotation 0)
      const ph = pageDims.height;

      // Convert from viewport coords at fromRot to canonical PDF coords (TL origin, scale 1)
      let cx: number, cy: number; // center of fragment in canonical coords
      switch (normFrom) {
        case 0:
          cx = fx + fw / 2;
          cy = fy + fh / 2;
          break;
        case 90:
          cx = fy + fh / 2;
          cy = pw - (fx + fw / 2);
          break;
        case 180:
          cx = pw - (fx + fw / 2);
          cy = ph - (fy + fh / 2);
          break;
        case 270:
          cx = ph - (fy + fh / 2);
          cy = fx + fw / 2;
          break;
        default:
          // For non-90° rotations, no transform (rare case)
          return { x: fx, y: fy, w: fw, h: fh };
      }

      // Convert from canonical PDF coords to viewport coords at current rotation
      let newX: number, newY: number, newW: number, newH: number;
      switch (normTo) {
        case 0:
          newX = cx - fw / 2;
          newY = cy - fh / 2;
          newW = fw; newH = fh;
          break;
        case 90:
          newX = ph - cy - fh / 2;
          newY = cx - fw / 2;
          newW = fh; newH = fw;
          break;
        case 180:
          newX = pw - cx - fw / 2;
          newY = ph - cy - fh / 2;
          newW = fw; newH = fh;
          break;
        case 270:
          newX = cy - fh / 2;
          newY = pw - cx - fw / 2;
          newW = fh; newH = fw;
          break;
        default:
          return { x: fx, y: fy, w: fw, h: fh };
      }

      return { x: newX, y: newY, w: newW, h: newH };
    },
    [rotation, pageDims]
  );

  // ---------- Draw overlays ----------
  const drawOverlays = useCallback(() => {
    const overlayCanvas = overlayCanvasRef.current;
    if (!overlayCanvas) return;
    const ctx = overlayCanvas.getContext("2d");
    if (!ctx) return;

    ctx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);

    // --- Search highlighting ---
    // Text content coords are PDF-space (y from bottom) — flip to canvas space
    const pageH = pageDims.height;
    for (let i = 0; i < mySearchItems.length; i++) {
      const item = mySearchItems[i];
      const globalIndex = searchGlobalOffset + i;
      const isCurrent = globalIndex === store.searchCurrentMatchIndex;
      ctx.save();
      ctx.fillStyle = isCurrent
        ? "rgba(251, 146, 60, 0.45)"
        : "rgba(250, 204, 21, 0.35)";
      ctx.fillRect(
        item.x * scale,
        (pageH - item.y - item.height) * scale,
        item.width * scale,
        item.height * scale
      );
      if (isCurrent) {
        ctx.strokeStyle = "rgba(234, 88, 12, 0.9)";
        ctx.lineWidth = 2;
        ctx.strokeRect(
          item.x * scale,
          (pageH - item.y - item.height) * scale,
          item.width * scale,
          item.height * scale
        );
      }
      ctx.restore();
    }

    // --- Eraser strokes (saved) — маскировка цветом фона страницы (п.28) ---
    for (const stroke of myEraserStrokes) {
      // v2.1.5 (пдф.txt п.2): прямоугольная заплатка «Удалить выделенный фрагмент» —
      // выделенная область заливается цветом бумаги (сэмплы по периметру прямоугольника)
      if (stroke.rect) {
        ctx.save();
        const radiusPx = Math.max(8 * scale, 12);
        const bgColor = sampleBackgroundColor(
          canvasRef.current,
          `err|${stroke.id}|${source}|${currentPage}|${Math.round(scale * 100)}`,
          rectPerimeterPoints(stroke.rect),
          radiusPx,
          scale,
        );
        ctx.fillStyle = bgColor;
        ctx.fillRect(
          stroke.rect.x * scale,
          stroke.rect.y * scale,
          stroke.rect.width * scale,
          stroke.rect.height * scale,
        );
        ctx.restore();
        continue;
      }
      if (stroke.points.length < 1) continue;
      ctx.save();
      const radius = (stroke.brushSize / 2) * scale;
      const bgColor = sampleBackgroundColor(
        canvasRef.current,
        `er|${stroke.id}|${source}|${currentPage}|${Math.round(scale * 100)}`,
        stroke.points,
        radius,
        scale,
      );
      ctx.fillStyle = bgColor;
      for (const pt of stroke.points) {
        ctx.beginPath();
        ctx.arc(pt.x * scale, pt.y * scale, radius, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // --- Current eraser stroke being drawn ---
    if (isErasing && currentEraserStroke.length >= 1) {
      ctx.save();
      const radius = (store.eraserSize / 2) * scale;
      ctx.fillStyle = sampleBackgroundColor(
        canvasRef.current,
        `erc|${source}|${currentPage}|${Math.round(scale * 100)}`,
        currentEraserStroke,
        radius,
        scale,
      );
      for (const pt of currentEraserStroke) {
        ctx.beginPath();
        ctx.arc(pt.x * scale, pt.y * scale, radius, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // --- Mark annotations (highlight / underline / strikethrough) ---
    for (const mark of myMarkAnnotations) {
      const mx = mark.x * scale;
      const my = mark.y * scale;
      const mw = mark.width * scale;
      const mh = mark.height * scale;

      ctx.save();
      if (mark.tool === "highlight") {
        ctx.fillStyle = mark.color || "rgba(250, 204, 21, 0.4)";
        ctx.globalAlpha = 0.4;
        ctx.fillRect(mx, my, mw, mh);
      } else if (mark.tool === "underline") {
        ctx.strokeStyle = mark.color || "#000000";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(mx, my + mh);
        ctx.lineTo(mx + mw, my + mh);
        ctx.stroke();
      } else if (mark.tool === "strikethrough") {
        ctx.strokeStyle = mark.color || "#000000";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(mx, my + mh / 2);
        ctx.lineTo(mx + mw, my + mh / 2);
        ctx.stroke();
      }
      ctx.restore();
    }

    // --- Drawing strokes (pen / lighten / darken / smooth) ---
    for (const stroke of myDrawingStrokes) {
      if (stroke.points.length < 2) continue;
      const kind = stroke.kind || "pen";
      if (kind === "smooth") {
        drawSmoothStrokeLive(ctx, canvasRef.current, overlayCanvasRef.current, stroke.points, stroke.width, scale);
        continue;
      }
      ctx.save();
      if (kind === "lighten" || kind === "darken") {
        ctx.strokeStyle = kind === "lighten" ? "rgba(255, 255, 255, 0.30)" : "rgba(0, 0, 0, 0.30)";
        ctx.lineWidth = stroke.width * scale * 1.8;
      } else {
        ctx.strokeStyle = stroke.color;
        ctx.lineWidth = stroke.width * scale;
      }
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.beginPath();
      ctx.moveTo(stroke.points[0].x * scale, stroke.points[0].y * scale);
      for (let i = 1; i < stroke.points.length; i++) {
        ctx.lineTo(stroke.points[i].x * scale, stroke.points[i].y * scale);
      }
      ctx.stroke();
      ctx.restore();
    }

    // --- Current brush stroke being drawn (перо/осветление/затемнение/сглаживание) ---
    if (isPenDrawing && currentPenStroke.length >= 2) {
      if (brushToolKind === "smooth") {
        // Ключ кэша блюра: пока штрих рисуется, «низ» (страница + завершённые
        // слои) не меняется — блюр пересчитывать не нужно, обновляется только маска
        const smoothCacheKey = `smooth|${source}|${currentPage}|${scale}|${overlayCanvas.width}|${overlayCanvas.height}|${myDrawingStrokes.length}|${myEraserStrokes.length}`;
        drawSmoothStrokeLive(ctx, canvasRef.current, overlayCanvasRef.current, currentPenStroke, store.penWidth, scale, smoothCacheKey);
      } else {
        ctx.save();
        if (brushToolKind === "lighten" || brushToolKind === "darken") {
          ctx.strokeStyle = brushToolKind === "lighten" ? "rgba(255, 255, 255, 0.30)" : "rgba(0, 0, 0, 0.30)";
          ctx.lineWidth = store.penWidth * scale * 1.8;
        } else {
          ctx.strokeStyle = store.currentTextColor;
          ctx.lineWidth = store.penWidth * scale;
        }
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.beginPath();
        ctx.moveTo(currentPenStroke[0].x * scale, currentPenStroke[0].y * scale);
        for (let i = 1; i < currentPenStroke.length; i++) {
          ctx.lineTo(
            currentPenStroke[i].x * scale,
            currentPenStroke[i].y * scale
          );
        }
        ctx.stroke();
        ctx.restore();
      }
    }

    // --- Text annotations (primary only) — п.27: реальные метрики + автоперенос ---
    const annotations = store.textAnnotations.filter(
      (a) => a.pageIndex === currentPage && a.source === source
    );
    for (const annotation of annotations) {
      const scaledFontSize = annotation.fontSize * scale;
      ctx.save();
      ctx.font = `${scaledFontSize}px ${annotation.font}, serif`;
      ctx.fillStyle = annotation.color;
      // v2.1.3 (пдф.txt п.2): textBaseline="top" — текст начинается ровно в
      // точке клика (как в окне ввода и при сохранении), а не строкой выше
      ctx.textBaseline = "top";
      ctx.globalAlpha = 0.8;
      // Автоперенос по ширине страницы от точки вставки
      const maxWidth = Math.max(40, pageDims.width * scale - annotation.x * scale - 4);
      const lines = wrapAnnotationLines(ctx, annotation.text, maxWidth);
      let ty = annotation.y * scale;
      const lineHeight = scaledFontSize * 1.25;
      for (const line of lines) {
        ctx.fillText(line, annotation.x * scale, ty);
        ty += lineHeight;
      }
      // v2.1.3: пунктирная рамка у перетаскиваемого текста;
      // v2.1.4 (FIX 2): та же рамка у ВЫБРАННОГО текста (стрелки двигают его)
      if (draggingText?.id === annotation.id || selectedTextId === annotation.id) {
        const isDragged = draggingText?.id === annotation.id;
        let blockW = 0;
        try {
          for (const line of lines) {
            const w = ctx.measureText(line).width;
            if (w > blockW) blockW = w;
          }
        } catch {}
        ctx.setLineDash([5, 4]);
        ctx.strokeStyle = isDragged ? "#f59e0b" : "#3b82f6";
        ctx.lineWidth = 1.5;
        ctx.strokeRect(
          annotation.x * scale - 3,
          annotation.y * scale - 3,
          blockW + 6,
          lines.length * lineHeight + 6,
        );
      }
      ctx.restore();
    }

    // ── Нативная правка текста (п.1/п.2): превью будущих изменений ──
    // WYSIWYG к сохранению: оригинальный текст закрывается заплаткой цвета
    // фона (тем же сэмплером, что и при сохранении), новый текст рисуется
    // с тем же кеглем/цветом/смещением шрифтом-заменителем.
    if (source === "primary" && nativeObjects.length > 0) {
      const applied = nativeMergedEdits;
      const { pw: mdw, ph: mdh } = mediaDims;
      for (const obj of nativeObjects) {
        const isSel = nativeSelected?.opIndex === obj.opIndex && nativeSelected.page === obj.page;
        // Эффективное будущее состояние объекта: pending (диалог открыт)
        // приоритетнее уже применённых правок
        let kind: "replace" | "move" | "delete" | null = null;
        let text = obj.text;
        let size = obj.size;
        let color = obj.colorRGB;
        let dx = 0;
        let dy = 0;
        if (isSel) {
          const draftSize = parseFloat(nativeDraftSize.replace(",", "."));
          const draftColor = cssToNativeColor(nativeDraftColor);
          text = nativeDraftText;
          size = Number.isFinite(draftSize) && draftSize > 0 ? draftSize : obj.size;
          color = draftColor ?? obj.colorRGB;
          dx = nativePending.dx;
          dy = nativePending.dy;
          const textChanged = nativeDraftText !== obj.text;
          const sizeChanged = Number.isFinite(draftSize) && draftSize > 0 && Math.abs(draftSize - obj.size) > 0.25;
          const colorChanged = draftColor !== null &&
            (Math.abs(draftColor.r - obj.colorRGB.r) > 0.02 ||
              Math.abs(draftColor.g - obj.colorRGB.g) > 0.02 ||
              Math.abs(draftColor.b - obj.colorRGB.b) > 0.02);
          const offset = Math.abs(dx) > 0.01 || Math.abs(dy) > 0.01;
          if (textChanged || sizeChanged || colorChanged) kind = "replace";
          else if (offset) kind = "move";
        } else {
          const edit = applied.get(obj.opIndex);
          if (edit) {
            kind = edit.kind;
            text = edit.newText ?? obj.text;
            size = edit.size ?? obj.size;
            color = edit.colorRGB ?? obj.colorRGB;
            dx = edit.dx;
            dy = edit.dy;
          }
        }

        // 1) Заплатка фона поверх исходного текста (его уберёт пересборка потока
        //    или закроет оверлей при сохранении — превью повторяет результат)
        if (kind) {
          const coverPdf = nativeObjectPdfBox(obj);
          const coverView = pdfRectToViewerRect(coverPdf.x, coverPdf.y, coverPdf.w, coverPdf.h, effRotation, mdw, mdh);
          try {
            const radiusPx = Math.max(8 * scale, 12);
            const bgColor = sampleBackgroundColor(
              canvasRef.current,
              `nt|${obj.id}|${source}|${currentPage}|${Math.round(scale * 100)}`,
              // rectPerimeterPoints ждёт {width/height} — адаптируем наш {w/h}
              rectPerimeterPoints({ x: coverView.x, y: coverView.y, width: coverView.w, height: coverView.h }),
              radiusPx,
              scale,
            );
            ctx.save();
            ctx.fillStyle = bgColor;
            ctx.fillRect(coverView.x * scale, coverView.y * scale, coverView.w * scale, coverView.h * scale);
            ctx.restore();
          } catch {}
        }

        // 2) Новый текст (для replace/move) — на базовой линии со смещением
        if (kind && kind !== "delete" && text.length > 0) {
          const baseView = pdfRectToViewerRect(obj.x + dx, obj.y + dy, 0, 0, effRotation, mdw, mdh);
          ctx.save();
          // Шрифт-заменитель: имя встроенной гарнитуры как подсказка семейства
          ctx.font = `${size * scale}px "${obj.baseFontName}", sans-serif`;
          ctx.fillStyle = nativeColorToCss(color);
          ctx.textBaseline = "alphabetic";
          ctx.fillText(text, baseView.x * scale, baseView.y * scale);
          ctx.restore();
        }

        // 3) Рамка выделения — вокруг ЭФФЕКТИВНОГО блока (с учётом смещения)
        if (isSel) {
          const boxPdf = nativeObjectPdfBox(obj);
          const selView = pdfRectToViewerRect(boxPdf.x + dx, boxPdf.y + dy, boxPdf.w, boxPdf.h, effRotation, mdw, mdh);
          ctx.save();
          ctx.setLineDash([5, 4]);
          ctx.strokeStyle = nativeDragging ? "#f59e0b" : "#8b5cf6";
          ctx.lineWidth = 1.5;
          ctx.strokeRect(selView.x * scale, selView.y * scale, selView.w * scale, selView.h * scale);
          ctx.restore();
        }
      }
    }

    // --- Placed fragments ---
    const frags = store.placedFragments.filter(
      (f) => f.source === source && f.pageIndex === currentPage
    );
    for (const fp of frags) {
      const img = imageCacheRef.current.get(fp.fragment.imageData);
      if (!img || img.naturalWidth === 0) continue;

      // v2.1.5 (пдф.txt п.5): ластик слоя — рисуем канвас с прозрачными
      // «дырками» вместо сырого изображения; во время жеста — живой предпросмотр.
      const savedFragStrokes = store.fragmentEraser[fp.id];
      const isLiveFragErase =
        isFragErasing && currentFragEraser?.fragId === fp.id && currentFragEraser.points.length > 0;
      let drawSrc: HTMLImageElement | HTMLCanvasElement = img;
      if (isLiveFragErase) {
        const live: EraserStroke = {
          id: "live",
          source,
          pageIndex: currentPage,
          points: currentFragEraser!.points,
          brushSize: store.eraserSize * (fp.fragment.width / fp.width),
        };
        drawSrc = applyFragmentEraserToImage(
          img,
          [...(savedFragStrokes ?? []), live],
          fp.fragment.width,
          fp.fragment.height,
        );
      } else if (savedFragStrokes && savedFragStrokes.length > 0) {
        drawSrc = getErasedFragmentCanvas(fp, img, savedFragStrokes);
      }

      ctx.save();

      // Transform fragment coords if rotation changed since placement
      const placedRot = fp.placedRotation ?? 0;
      const transformed = transformFragmentRotation(fp.x, fp.y, fp.width, fp.height, placedRot);
      const drawX = transformed.x * scale;
      const drawY = transformed.y * scale;
      const drawW = transformed.w * scale;
      const drawH = transformed.h * scale;

      // Rotate the fragment image if needed (90° increments swap w/h)
      const normPlaced = ((placedRot % 360) + 360) % 360;
      const normCurrent = rotation;
      const deltaRot = ((normCurrent - normPlaced) % 360 + 360) % 360;

      if (deltaRot !== 0 && deltaRot % 90 === 0) {
        ctx.translate(drawX + drawW / 2, drawY + drawH / 2);
        ctx.rotate((deltaRot * Math.PI) / 180);
        ctx.drawImage(drawSrc, -drawW / 2, -drawH / 2, drawW, drawH);
      } else {
        ctx.drawImage(drawSrc, drawX, drawY, drawW, drawH);
      }

      const isSelected = selectedPlacedId === fp.id;
      const isDragged = draggingFragment?.id === fp.id;

      if (isSelected || isDragged) {
        ctx.strokeStyle = isDragged ? "#f59e0b" : "#3b82f6";
        ctx.lineWidth = isDragged ? 3 : 2;
        ctx.setLineDash(isDragged ? [] : [5, 5]);
        ctx.strokeRect(drawX, drawY, drawW, drawH);

        const handleSize = 7;
        ctx.fillStyle = isDragged ? "#f59e0b" : "#3b82f6";
        ctx.setLineDash([]);
        const handles = [
          drawX, drawY,
          drawX + drawW, drawY,
          drawX, drawY + drawH,
          drawX + drawW, drawY + drawH,
          drawX + drawW / 2, drawY,
          drawX + drawW / 2, drawY + drawH,
          drawX, drawY + drawH / 2,
          drawX + drawW, drawY + drawH / 2,
        ];
        for (let i = 0; i < handles.length; i += 2) {
          ctx.beginPath();
          ctx.arc(handles[i], handles[i + 1], handleSize / 2, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = "#fff";
          ctx.lineWidth = 1.5;
          ctx.stroke();
          ctx.fillStyle = isDragged ? "#f59e0b" : "#3b82f6";
          ctx.strokeStyle = isDragged ? "#f59e0b" : "#3b82f6";
        }
      }

      ctx.restore();
    }

    // --- Selection rectangle (crop / highlight / underline / strikethrough) ---
    if (selectionRect) {
      ctx.save();
      ctx.strokeStyle = "#3b82f6";
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 3]);
      const sx = Math.min(selectionRect.startX, selectionRect.endX);
      const sy = Math.min(selectionRect.startY, selectionRect.endY);
      const sw = Math.abs(selectionRect.endX - selectionRect.startX);
      const sh = Math.abs(selectionRect.endY - selectionRect.startY);
      ctx.strokeRect(sx, sy, sw, sh);
      ctx.fillStyle = "rgba(59, 130, 246, 0.08)";
      ctx.fillRect(sx, sy, sw, sh);
      ctx.restore();
    } else if (
      store.selectedFragment &&
      // v2.1.2 (пдф.txt п.5): пунктирная рамка захваченного фрагмента не
      // исчезает после отпускания мыши — рисуем её, пока выбор не сброшен
      // (Escape / клик по другому инструменту / смена страницы).
      store.selectedFragment.sourcePageIndex === currentPage &&
      store.selectedFragment.sourceFileName ===
        (source === "primary" ? store.fileName : store.secondaryFileName)
    ) {
      const sf = store.selectedFragment;
      ctx.save();
      ctx.strokeStyle = "#3b82f6";
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 3]);
      ctx.strokeRect(
        sf.x * scale,
        sf.y * scale,
        sf.width * scale,
        sf.height * scale,
      );
      ctx.fillStyle = "rgba(59, 130, 246, 0.06)";
      ctx.fillRect(
        sf.x * scale,
        sf.y * scale,
        sf.width * scale,
        sf.height * scale,
      );
      ctx.restore();
    }

    // --- Область кисти под курсором (ластик / осветление / затемнение / сглаживание / перо) ---
    if (
      brushCursor &&
      (activeTool === "eraser" ||
        activeTool === "pen" ||
        activeTool === "lighten" ||
        activeTool === "darken" ||
        activeTool === "smooth")
    ) {
      const r =
        activeTool === "eraser"
          ? (store.eraserSize / 2) * scale
          : (store.penWidth / 2) *
            scale *
            (activeTool === "lighten" || activeTool === "darken" ? 1.8 : 1);
      ctx.save();
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = "rgba(15, 118, 110, 0.9)";
      ctx.fillStyle = "rgba(15, 118, 110, 0.10)";
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.arc(brushCursor.x, brushCursor.y, Math.max(2.5, r), 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(brushCursor.x, brushCursor.y, 1.2, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(15, 118, 110, 0.9)";
      ctx.fill();
      ctx.restore();
    }
  }, [
    currentPage,
    scale,
    source,
    store.textAnnotations,
    store.placedFragments,
    store.eraserStrokes,
    store.fragmentEraser, // v2.1.5: перерисовка слоёв фрагментов при стирании в них
    store.markAnnotations,
    store.drawingStrokes,
    store.stickyNotes,
    store.flatSearchItems,
    store.searchCurrentMatchIndex,
    store.selectedFragment, // v2.1.2 (пдф.txt п.5): перерисовка «муравьёв» захваченного фрагмента
    nativeObjects, // п.1/п.2: превью нативных правок текста
    nativeSelected,
    nativePending,
    nativeDraftText,
    nativeDraftSize,
    nativeDraftColor,
    nativeDragging,
    effRotation,
    mediaDims,
    selectionRect,
    draggingFragment,
    draggingText, // v2.1.3: пунктирная рамка перетаскиваемого текста
    selectedTextId, // v2.1.4 (FIX 2): пунктирная рамка выбранного текста
    selectedPlacedId,
    isErasing,
    currentEraserStroke,
    isFragErasing, // v2.1.5: живой предпросмотр ластика слоя
    currentFragEraser, // v2.1.5: живой предпросмотр ластика слоя
    isPenDrawing,
    currentPenStroke,
    store.penWidth,
    store.eraserSize,
    store.currentTextColor,
    activeTool,
    mySearchItems,
    searchGlobalOffset,
    myEraserStrokes,
    myMarkAnnotations,
    myDrawingStrokes,
    transformFragmentRotation,
    rotation,
    pageDims,
    brushCursor,
  ]);

  // Re-render page when deps change
  useEffect(() => {
    renderPage();
  }, [renderPage]);

  // П.17: сброс кэша блюра кисти «Сглаживание» при смене страницы/документа
  useEffect(() => {
    resetSmoothBrushCache();
  }, [doc, currentPage, docVersion]);

  // П.31: «По ширине» — подгонка масштаба под ширину контейнера
  // v2.1.0: также «Страница целиком» (pdf-fit-page) и верхняя граница 500 %
  useEffect(() => {
    if (source !== "primary") return;
    const MAX_Z = 5;
    const onFitWidth = () => {
      const container = containerRef.current;
      if (!container || pageDims.width === 0) return;
      const available = container.clientWidth - 40;
      const needed = available / (pageDims.width * 1.5);
      usePdfEditorStore.getState().setZoomLevel(Math.max(0.25, Math.min(MAX_Z, needed)));
    };
    const onFitPage = () => {
      const container = containerRef.current;
      if (!container || pageDims.width === 0 || pageDims.height === 0) return;
      const availW = container.clientWidth - 40;
      const availH = container.clientHeight - 40;
      const needed = Math.min(
        availW / (pageDims.width * 1.5),
        availH / (pageDims.height * 1.5),
      );
      usePdfEditorStore.getState().setZoomLevel(Math.max(0.25, Math.min(MAX_Z, needed)));
    };
    window.addEventListener("pdf-fit-width", onFitWidth);
    window.addEventListener("pdf-fit-page", onFitPage);
    return () => {
      window.removeEventListener("pdf-fit-width", onFitWidth);
      window.removeEventListener("pdf-fit-page", onFitPage);
    };
  }, [source, pageDims.width, pageDims.height]);

  // v2.1.0: Ctrl + колесо мыши — плавный зум (до 500 %)
  useEffect(() => {
    if (source !== "primary") return;
    const container = containerRef.current;
    if (!container) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const st = usePdfEditorStore.getState();
      const factor = e.deltaY < 0 ? 1.08 : 1 / 1.08;
      st.setZoomLevel(st.zoomLevel * factor);
    };
    container.addEventListener("wheel", onWheel, { passive: false });
    return () => container.removeEventListener("wheel", onWheel);
  }, [source]);

  // Re-draw overlays when deps change
  useEffect(() => {
    drawOverlays();
  }, [drawOverlays]);

  // Deselect placed fragment when switching tools
  useEffect(() => {
    if (activeTool && activeTool !== 'paste') {
      // v2.1.5 (пдф.txt п.5): выбор фрагмента сохраняется при включении ластика —
      // ластик внутри выделенного фрагмента стирает в его слое (destination-out)
      if (activeTool !== 'eraser') {
        setSelectedPlacedId(null);
      }
      // v2.1.4 (FIX 2): смена инструмента снимает выбор текста
      setSelectedTextId(null);
    }
  }, [activeTool]);

  // v2.1.4 (FIX 2): выбор текста живёт в пределах страницы — на смене
  // страницы/источника сбрасываем, чтобы стрелки не двигали чужую аннотацию
  useEffect(() => {
    setSelectedTextId(null);
  }, [currentPage, source]);

  // ---------- Mouse helpers ----------
  const getCanvasCoords = (e: React.MouseEvent) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY,
    };
  };

  const hitTestFragment = (canvasX: number, canvasY: number): PlacedFragment | null => {
    for (let i = myFragments.length - 1; i >= 0; i--) {
      const fp = myFragments[i];
      const t = transformFragmentRotation(fp.x, fp.y, fp.width, fp.height, fp.placedRotation ?? 0);
      const fx = t.x * scale;
      const fy = t.y * scale;
      const fw = t.w * scale;
      const fh = t.h * scale;
      if (
        canvasX >= fx &&
        canvasX <= fx + fw &&
        canvasY >= fy &&
        canvasY <= fy + fh
      ) {
        return fp;
      }
    }
    return null;
  };

  const hitTestStickyNote = (canvasX: number, canvasY: number): StickyNote | null => {
    const cx = canvasX / scale;
    const cy = canvasY / scale;
    for (let i = myStickyNotes.length - 1; i >= 0; i--) {
      const n = myStickyNotes[i];
      if (
        cx >= n.x &&
        cx <= n.x + n.width &&
        cy >= n.y &&
        cy <= n.y + n.height
      ) {
        return n;
      }
    }
    return null;
  };

  // v2.1.3 (пдф.txt п.2): хит-тест текстовой аннотации по её реальному bbox
  // (метрики measureText + автоперенос — те же, что в отрисовке и сохранении).
  // Возвращает аннотацию, если точка (в px канваса) попадает в текст.
  const hitTestTextAnnotation = (canvasX: number, canvasY: number): TextAnnotation | null => {
    const cx = canvasX / scale;
    const cy = canvasY / scale;
    const measure = document.createElement("canvas").getContext("2d");
    if (!measure) return null;
    const pad = 3;
    // Обход с конца — верхняя аннотация рисуется последней
    for (let i = myTextAnnotations.length - 1; i >= 0; i--) {
      const a = myTextAnnotations[i];
      const fontCss = `${a.fontSize}px ${a.font}, serif`;
      const maxWidth = Math.max(40, pageDims.width - a.x - 4);
      let block;
      try {
        block = measureAnnotationBlock(measure, a.text, fontCss, maxWidth);
      } catch {
        continue;
      }
      if (
        cx >= a.x - pad &&
        cx <= a.x + block.width + pad &&
        cy >= a.y - pad &&
        cy <= a.y + block.height + pad
      ) {
        return a;
      }
    }
    return null;
  };

  // v2.1.5 (пдф.txt п.5): точка (doc coords) → координаты битмапа фрагмента.
  // Экранная система учитывает канвас-поворот фрагмента (deltaRot) и
  // масштабирование drawW×drawH против битмапа fragment.width×fragment.height.
  // Возвращает координату в битмапе ИЛИ null, если точка вне фрагмента.
  const fragmentBitmapPoint = (
    fp: PlacedFragment,
    docX: number,
    docY: number,
  ): { x: number; y: number } | null => {
    const t = transformFragmentRotation(fp.x, fp.y, fp.width, fp.height, fp.placedRotation ?? 0);
    const normPlaced = ((fp.placedRotation ?? 0) % 360 + 360) % 360;
    const deltaRot = ((rotation - normPlaced) % 360 + 360) % 360;
    const ccx = t.x + t.w / 2;
    const ccy = t.y + t.h / 2;
    const ox = docX - ccx;
    const oy = docY - ccy;
    const d = (deltaRot * Math.PI) / 180;
    // обратный поворот R(-deltaRot)
    const rx = ox * Math.cos(d) + oy * Math.sin(d);
    const ry = -ox * Math.sin(d) + oy * Math.cos(d);
    const nx = rx / t.w + 0.5;
    const ny = ry / t.h + 0.5;
    if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return null;
    return {
      x: Math.max(0, Math.min(nx * fp.fragment.width, fp.fragment.width)),
      y: Math.max(0, Math.min(ny * fp.fragment.height, fp.fragment.height)),
    };
  };

  // ---------- High-resolution fragment capture ----------
  const captureHighResFragment = useCallback(
    async (
      docX: number,
      docY: number,
      docW: number,
      docH: number
    ): Promise<FragmentData | null> => {
      if (!doc) return null;
      setCapturing(true);
      try {
        const page = await doc.getPage(currentPage);
        const highScale = 3;
        // Рендерим в той же системе координат, что и основной вид (с /Rotate).
        // v2.1.5 (пдф.txt п.1): произвольный угол через page-render.ts
        const baseRotation = ((page.rotate || 0) % 360 + 360) % 360;
        const totalRotation = ((baseRotation + rotation) % 360 + 360) % 360;
        const offscreen = await renderPageToCanvas(page, highScale, totalRotation);
        const ctx = offscreen.getContext("2d");
        if (!ctx) return null;

        const hrX = Math.round(docX * highScale);
        const hrY = Math.round(docY * highScale);
        const hrW = Math.round(docW * highScale);
        const hrH = Math.round(docH * highScale);

        const clampedX = Math.max(0, Math.min(hrX, offscreen.width - 1));
        const clampedY = Math.max(0, Math.min(hrY, offscreen.height - 1));
        const clampedW = Math.min(hrW, offscreen.width - clampedX);
        const clampedH = Math.min(hrH, offscreen.height - clampedY);

        if (clampedW <= 0 || clampedH <= 0) return null;

        const imageData = ctx.getImageData(clampedX, clampedY, clampedW, clampedH);
        const tempCanvas = document.createElement("canvas");
        tempCanvas.width = clampedW;
        tempCanvas.height = clampedH;
        const tempCtx = tempCanvas.getContext("2d");
        if (!tempCtx) return null;
        tempCtx.putImageData(imageData, 0, 0);

        // v2.1.5: размеры страницы в текущем повороте — без getViewport
        // (он валиден только для кратных 90°)
        const origDims = getPageRenderDims(page, 1, totalRotation);

        // П.14: Blob + objectURL вместо base64 dataURL
        const blob = await new Promise<Blob>((resolve, reject) =>
          tempCanvas.toBlob((b) => (b ? resolve(b) : reject(new Error("toBlob failed"))), "image/png")
        );
        const { registerBlobUrl } = await import("@/lib/fragment-store");
        const imageUrl = registerBlobUrl(blob);
        const img = new Image();
        img.src = imageUrl;
        if (img.complete) {
          imageCacheRef.current.set(imageUrl, img);
        } else {
          img.onload = () => {
            imageCacheRef.current.set(imageUrl, img);
            drawOverlays();
          };
        }

        return {
          imageData: imageUrl,
          x: docX,
          y: docY,
          width: docW,
          height: docH,
          sourceFileName:
            source === "primary" ? store.fileName : store.secondaryFileName,
          sourcePageIndex: currentPage,
          sourcePageWidth: origDims.width,
          sourcePageHeight: origDims.height,
        };
      } catch (err) {
        console.error("High-res capture failed:", err);
        return null;
      } finally {
        setCapturing(false);
      }
    },
    [doc, currentPage, rotation, scale, source, store.fileName, store.secondaryFileName]
  );

  // ---------- Paste fragment at given doc coords ----------
  const pasteAt = useCallback(
    (docX: number, docY: number) => {
      const st = usePdfEditorStore.getState();
      if (!st.clipboardFragment) return;
      const frag = st.clipboardFragment;

      const newFp: PlacedFragment = {
        id: Date.now().toString() + Math.random().toString(36).slice(2),
        source,
        pageIndex: currentPage,
        fragment: frag,
        x: docX - frag.width / 2,
        y: docY - frag.height / 2,
        width: frag.width,
        height: frag.height,
        placedRotation: rotation,
      };

      st.addPlacedFragment(newFp);
      // Fragment already pushed its own history layer — subsequent drag is silent
      fragInteractionRef.current = { pushed: true, label: "" };
      setSelectedPlacedId(newFp.id);
      setDraggingFragment({
        id: newFp.id,
        offsetX: frag.width / 2,
        offsetY: frag.height / 2,
      });
    },
    [source, currentPage, rotation]
  );

  // ---------- Mouse handlers ----------
  const handleMouseDown = (e: React.MouseEvent) => {
    if (!doc) return;
    // П.29: в режиме «Просмотр» редактирование отключено
    if (store.uiMode === "view") return;
    const coords = getCanvasCoords(e);
    const docX = coords.x / scale;
    const docY = coords.y / scale;

    // v2.1.3 (пдф.txt п.2): клик по канвасу закрывает открытый редактор текста.
    // Кнопки OK/Отмена/Удалить — HTML-оверлей над канвасом, до сюда не доходят.
    if (textPosition) {
      setTextPosition(null);
      setTextInput("");
      setEditingAnnotation(null);
    }
    // v2.1.4 (FIX 3): клик по канвасу закрывает и попап заметки
    if (editingStickyId) setEditingStickyId(null);

    // PRIORITY 0: Check resize handles on selected fragment
    if (selectedPlacedId && !activeTool) {
      const frag = store.placedFragments.find((f) => f.id === selectedPlacedId);
      if (frag) {
        const t = transformFragmentRotation(frag.x, frag.y, frag.width, frag.height, frag.placedRotation ?? 0);
        const fx = t.x * scale;
        const fy = t.y * scale;
        const fw = t.w * scale;
        const fh = t.h * scale;
        const handleRadius = 10;
        const handles: Array<{
          name: "nw" | "ne" | "sw" | "se" | "n" | "s" | "e" | "w";
          hx: number;
          hy: number;
        }> = [
          { name: "nw", hx: fx, hy: fy },
          { name: "ne", hx: fx + fw, hy: fy },
          { name: "sw", hx: fx, hy: fy + fh },
          { name: "se", hx: fx + fw, hy: fy + fh },
          { name: "n", hx: fx + fw / 2, hy: fy },
          { name: "s", hx: fx + fw / 2, hy: fy + fh },
          { name: "w", hx: fx, hy: fy + fh / 2 },
          { name: "e", hx: fx + fw, hy: fy + fh / 2 },
        ];
        for (const h of handles) {
          const dist = Math.sqrt(
            (coords.x - h.hx) ** 2 + (coords.y - h.hy) ** 2
          );
          if (dist <= handleRadius) {
            fragInteractionRef.current = { pushed: false, label: "Изменение размера фрагмента" };
            setResizingFragment({
              id: frag.id,
              handle: h.name,
              startX: coords.x,
              startY: coords.y,
              origX: frag.x,
              origY: frag.y,
              origW: frag.width,
              origH: frag.height,
            });
            e.preventDefault();
            return;
          }
        }
      }
    }

    // PRIORITY 1: Sticky note drag check (if not editing that note)
    const hitSticky = hitTestStickyNote(coords.x, coords.y);
    if (hitSticky && (!editingStickyId || editingStickyId !== hitSticky.id)) {
      stickyInteractionRef.current = { pushed: false };
      setStickyDragState({
        id: hitSticky.id,
        offsetX: docX - hitSticky.x,
        offsetY: docY - hitSticky.y,
      });
      e.preventDefault();
      return;
    }

    // PRIORITY 2: Fragment hit-test → select & drag (only when no tool active)
    if (!activeTool) {
      const hitFragment = hitTestFragment(coords.x, coords.y);
      if (hitFragment) {
        fragInteractionRef.current = { pushed: false, label: "Перемещение фрагмента" };
        setSelectedPlacedId(hitFragment.id);
        setDraggingFragment({
          id: hitFragment.id,
          offsetX: coords.x / scale - hitFragment.x,
          offsetY: coords.y / scale - hitFragment.y,
        });
        store.bringFragmentToFront(hitFragment.id);
        return;
      }

      // v2.1.3 (пдф.txt п.2): клик/перетаскивание текстовой аннотации.
      // Клик без движения откроет редактор (см. handleMouseUp),
      // движение — переместит текст.
      const hitText = hitTestTextAnnotation(coords.x, coords.y);
      if (hitText) {
        textInteractionRef.current = { pushed: false };
        setDraggingText({
          id: hitText.id,
          offsetX: docX - hitText.x,
          offsetY: docY - hitText.y,
          startX: coords.x,
          startY: coords.y,
          moved: false,
          viaTool: false,
        });
        e.preventDefault();
        return;
      }
    }

    // PRIORITY 3: Deselect if clicking empty area (and no tool active)
    if (selectedPlacedId && !activeTool) {
      setSelectedPlacedId(null);
    }
    // v2.1.4 (FIX 2): клик по пустому месту снимает выбор текста
    if (selectedTextId) {
      setSelectedTextId(null);
    }

    // PRIORITY 4: Tool-specific handling
    if (activeTool === "crop") {
      setIsDrawing(true);
      setSelectionRect({
        startX: coords.x,
        startY: coords.y,
        endX: coords.x,
        endY: coords.y,
      });
    } else if (activeTool === "text") {
      // v2.1.3 (пдф.txt п.2): клик по СУЩЕСТВУЮЩЕМУ тексту инструментом «Текст»
      // больше не создаёт дубликат поверх — начинается перетаскивание;
      // клик без движения откроет редактор (см. handleMouseUp).
      const hitText = hitTestTextAnnotation(coords.x, coords.y);
      if (hitText) {
        textInteractionRef.current = { pushed: false };
        setDraggingText({
          id: hitText.id,
          offsetX: docX - hitText.x,
          offsetY: docY - hitText.y,
          startX: coords.x,
          startY: coords.y,
          moved: false,
          viaTool: true,
        });
        e.preventDefault();
        return;
      }
      setTextPosition({ x: docX, y: docY });
      setTextInput("");
      setEditingAnnotation(null);
    } else if (activeTool === "native-text") {
      // П.1/п.2 ROADMAP: клик → ближайший ИСХОДНЫЙ текстовый объект страницы.
      // Клик по уже выбранному — начало перетаскивания (pending-смещение
      // применяется по кнопке «Применить» или стрелками после закрытия).
      if (source === "primary" && store.pdfFile && nativeObjects.length > 0) {
        const pdfPt = viewerPointToPdf(docX, docY, effRotation, mediaDims.pw, mediaDims.ph);
        const threshold = Math.max(12 / scale, 4);
        const hit = nearestNativeObject(nativeObjects, pdfPt.x, pdfPt.y, threshold);
        if (hit) {
          if (
            nativeSelected &&
            nativeSelected.opIndex === hit.opIndex &&
            nativeSelected.page === hit.page
          ) {
            // Тот же объект — тянем (база = текущий pending)
            setNativeDragging({
              startX: coords.x,
              startY: coords.y,
              baseDx: nativePending.dx,
              baseDy: nativePending.dy,
              moved: false,
            });
          } else {
            openNativeDialog(hit);
          }
          e.preventDefault();
          return;
        }
        // Клик мимо текста — снять выбор и закрыть диалог без применения
        closeNativeDialog();
        return;
      }
    } else if (activeTool === "eyedropper") {
      const canvas = canvasRef.current;
      if (canvas) {
        const color = pickColorFromCanvas(canvas, coords.x, coords.y);
        store.setPickedColor(color);
      }
    } else if (activeTool === "paste" && store.clipboardFragment) {
      pasteAt(docX, docY);
    } else if (activeTool === "eraser") {
      // v2.1.5 (пдф.txt п.5): ластик слоя — если выбран фрагмент и курсор внутри
      // его границ, стираем В СЛОЕ фрагмента (битмап, destination-out);
      // документ под фрагментом не трогается. Вне фрагмента — обычный ластик.
      const selFrag = selectedPlacedId
        ? store.placedFragments.find((f) => f.id === selectedPlacedId)
        : null;
      if (selFrag) {
        const bp = fragmentBitmapPoint(selFrag, docX, docY);
        if (bp) {
          setIsFragErasing(true);
          setCurrentFragEraser({ fragId: selFrag.id, points: [bp] });
          return;
        }
      }
      setIsErasing(true);
      setCurrentEraserStroke([{ x: docX, y: docY }]);
    } else if (
      activeTool === "pen" ||
      activeTool === "lighten" ||
      activeTool === "darken" ||
      activeTool === "smooth"
    ) {
      setIsPenDrawing(true);
      setCurrentPenStroke([{ x: docX, y: docY }]);
    } else if (
      activeTool === "highlight" ||
      activeTool === "underline" ||
      activeTool === "strikethrough"
    ) {
      setIsDrawing(true);
      setIsMarkDrawing(true);
      setSelectionRect({
        startX: coords.x,
        startY: coords.y,
        endX: coords.x,
        endY: coords.y,
      });
    } else if (activeTool === "sticky") {
      const newNote: StickyNote = {
        id: Date.now().toString() + Math.random().toString(36).slice(2),
        source,
        pageIndex: currentPage,
        x: docX,
        y: docY,
        text: "",
        color: "yellow",
        width: 180,
        height: 160,
      };
      store.addStickyNote(newNote);
      stickyOriginalTextRef.current = ""; // v2.1.4 (FIX 3): «Отмена» вернёт пустой текст
      setEditingStickyId(newNote.id);
    }
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    const coords = getCanvasCoords(e);

    // Область кисти следует за курсором (проверяем до ранних return'ов)
    if (
      activeTool === "eraser" ||
      activeTool === "pen" ||
      activeTool === "lighten" ||
      activeTool === "darken" ||
      activeTool === "smooth"
    ) {
      setBrushCursor({ x: coords.x, y: coords.y });
    } else if (brushCursor) {
      setBrushCursor(null);
    }

    // Sticky note dragging
    if (stickyDragState) {
      if (stickyInteractionRef.current && !stickyInteractionRef.current.pushed) {
        // v2.1.4 (FIX 3): ключ коализинга — как в pointer-драге карточки
        store.pushHistory("Перемещение заметки", { key: `sticky-move-${stickyDragState.id}` });
        stickyInteractionRef.current.pushed = true;
      }
      const docX = coords.x / scale;
      const docY = coords.y / scale;
      store.updateStickyNote(stickyDragState.id, {
        x: docX - stickyDragState.offsetX,
        y: docY - stickyDragState.offsetY,
      }, { silent: true });
      return;
    }

    // П.1/п.2: перетаскивание выделенного текстового объекта (pending
    // до «Применить»); диалог не модальный — канвас остаётся интерактивным
    if (nativeDragging) {
      const ndx = coords.x - nativeDragging.startX;
      const ndy = coords.y - nativeDragging.startY;
      if (!nativeDragging.moved && Math.sqrt(ndx * ndx + ndy * ndy) > 3) {
        setNativeDragging((prev) => (prev ? { ...prev, moved: true } : prev));
      }
      const { dx, dy } = viewerDeltaToPdf(ndx / scale, ndy / scale, effRotation);
      setNativePending({
        dx: nativeDragging.baseDx + dx,
        dy: nativeDragging.baseDy + dy,
      });
      return;
    }

    // v2.1.3 (пдф.txt п.2): перетаскивание текстовой аннотации
    if (draggingText) {
      const dx = coords.x - draggingText.startX;
      const dy = coords.y - draggingText.startY;
      if (!draggingText.moved && Math.sqrt(dx * dx + dy * dy) > 3) {
        setDraggingText((prev) => (prev ? { ...prev, moved: true } : prev));
      }
      const target = store.textAnnotations.find((a) => a.id === draggingText.id);
      if (target) {
        if (textInteractionRef.current && !textInteractionRef.current.pushed) {
          // v2.1.4 (FIX 2): ключ коализинга — драг и стрелки одной аннотации
          // в пределах COALESCE_MS сливаются в один слой отмены
          store.pushHistory("Перемещение текста", { key: `move-text-${draggingText.id}` });
          textInteractionRef.current.pushed = true;
        }
        store.updateTextAnnotation(draggingText.id, {
          x: coords.x / scale - draggingText.offsetX,
          y: coords.y / scale - draggingText.offsetY,
        }, { silent: true });
      }
      return;
    }

    // Resizing a placed fragment
    if (resizingFragment) {
      const dx = (coords.x - resizingFragment.startX) / scale;
      const dy = (coords.y - resizingFragment.startY) / scale;
      const rf = resizingFragment;
      const minSize = 5;
      let newX = rf.origX,
        newY = rf.origY,
        newW = rf.origW,
        newH = rf.origH;
      if (rf.handle.includes("e"))
        newW = Math.max(minSize, rf.origW + dx);
      if (rf.handle.includes("w")) {
        newW = Math.max(minSize, rf.origW - dx);
        newX = rf.origX + rf.origW - newW;
      }
      if (rf.handle.includes("s"))
        newH = Math.max(minSize, rf.origH + dy);
      if (rf.handle.includes("n")) {
        newH = Math.max(minSize, rf.origH - dy);
        newY = rf.origY + rf.origH - newH;
      }
      if (fragInteractionRef.current && !fragInteractionRef.current.pushed) {
        store.pushHistory(fragInteractionRef.current.label);
        fragInteractionRef.current.pushed = true;
      }
      store.updatePlacedFragment(rf.id, {
        x: newX,
        y: newY,
        width: newW,
        height: newH,
      }, { silent: true });
      return;
    }

    // Dragging a placed fragment
    if (draggingFragment) {
      if (fragInteractionRef.current && !fragInteractionRef.current.pushed) {
        store.pushHistory(fragInteractionRef.current.label);
        fragInteractionRef.current.pushed = true;
      }
      const docX = coords.x / scale;
      const docY = coords.y / scale;
      store.updatePlacedFragment(draggingFragment.id, {
        x: docX - draggingFragment.offsetX,
        y: docY - draggingFragment.offsetY,
      }, { silent: true });
      return;
    }

    // Drawing selection rect (crop, highlight, underline, strikethrough)
    if (isDrawing && (activeTool === "crop" || isMarkDrawing)) {
      // v2.1.2 (пдф.txt п.5): не даём выделению выйти за края страницы —
      // раньше «выделение до краёв вылетало» и захват фрагмента ломался
      setSelectionRect((prev) =>
        prev
          ? {
              ...prev,
              endX: Math.min(Math.max(coords.x, 0), canvasSize.width),
              endY: Math.min(Math.max(coords.y, 0), canvasSize.height),
            }
          : null,
      );
    }

    // v2.1.5 (пдф.txt п.5): ластик слоя — точки в битмапе выбранного фрагмента
    if (isFragErasing && currentFragEraser) {
      const fp = store.placedFragments.find((f) => f.id === currentFragEraser.fragId);
      if (fp) {
        const docX = coords.x / scale;
        const docY = coords.y / scale;
        const bp = fragmentBitmapPoint(fp, docX, docY);
        if (bp) {
          setCurrentFragEraser((prev) =>
            prev ? { ...prev, points: [...prev.points, bp] } : prev,
          );
        }
      }
      return;
    }

    // Eraser drawing
    if (isErasing) {
      const docX = coords.x / scale;
      const docY = coords.y / scale;
      setCurrentEraserStroke((prev) => [...prev, { x: docX, y: docY }]);
      return;
    }

    // Pen drawing
    if (isPenDrawing) {
      const docX = coords.x / scale;
      const docY = coords.y / scale;
      setCurrentPenStroke((prev) => [...prev, { x: docX, y: docY }]);
      return;
    }
  };

  const handleMouseUp = async () => {
    fragInteractionRef.current = null;
    stickyInteractionRef.current = null;

    // Sticky drag finished
    if (stickyDragState) {
      setStickyDragState(null);
      return;
    }

    // П.1/п.2: конец перетаскивания нативного текстового объекта.
    // Клик без движения переоткрывает диалог правки (если он был закрыт).
    if (nativeDragging) {
      const wasMoved = nativeDragging.moved;
      setNativeDragging(null);
      if (!wasMoved && nativeSelected && !nativeDialogOpen) {
        openNativeDialog(nativeSelected);
      }
      return;
    }

    // v2.1.3 (пдф.txt п.2): конец перетаскивания текста.
    // Клик без движения = открыть редактор аннотации.
    if (draggingText) {
      const { id, moved } = draggingText;
      textInteractionRef.current = null;
      setDraggingText(null);
      // v2.1.4 (FIX 2): после клика/драга текст остаётся выбранным —
      // стрелки клавиатуры продолжают его двигать
      setSelectedTextId(id);
      if (!moved) {
        const ann = usePdfEditorStore
          .getState()
          .textAnnotations.find((a) => a.id === id);
        if (ann) {
          setEditingAnnotation(ann);
          setTextPosition({ x: ann.x, y: ann.y });
          setTextInput(ann.text);
        }
      }
      return;
    }

    if (resizingFragment) {
      setResizingFragment(null);
      return;
    }

    if (draggingFragment) {
      setDraggingFragment(null);
      return;
    }

    // v2.1.5 (пдф.txt п.5): конец жеста ластика слоя — фиксируем штрих
    // в битмапных координатах; brushSize конвертируется в пиксели битмапа
    // (дырки дальше масштабируются вместе с фрагментом — размер сохраняется)
    if (isFragErasing && currentFragEraser && currentFragEraser.points.length >= 1) {
      const fp = store.placedFragments.find((f) => f.id === currentFragEraser.fragId);
      if (fp) {
        store.addFragmentEraserStroke(currentFragEraser.fragId, {
          id: Date.now().toString(36) + Math.random().toString(36).slice(2),
          source,
          pageIndex: currentPage,
          points: [...currentFragEraser.points],
          brushSize: store.eraserSize * (fp.fragment.width / fp.width),
        });
        if (!fragEraseToastShownRef.current) {
          fragEraseToastShownRef.current = true;
          toast({ title: t("Стёрто в слое фрагмента") });
        }
      }
      setIsFragErasing(false);
      setCurrentFragEraser(null);
      return;
    }
    setIsFragErasing(false);
    setCurrentFragEraser(null);

    // Finish eraser stroke (и одиночный клик — точечное стирание)
    if (isErasing && currentEraserStroke.length >= 1) {
      store.addEraserStroke({
        id: Date.now().toString() + Math.random().toString(36).slice(2),
        source,
        pageIndex: currentPage,
        points: [...currentEraserStroke],
        brushSize: store.eraserSize,
      });
      setIsErasing(false);
      setCurrentEraserStroke([]);
      return;
    }
    setIsErasing(false);
    setCurrentEraserStroke([]);

    // Finish pen/brush stroke
    if (isPenDrawing && currentPenStroke.length >= 2) {
      store.addDrawingStroke({
        id: Date.now().toString() + Math.random().toString(36).slice(2),
        source,
        pageIndex: currentPage,
        points: [...currentPenStroke],
        color: store.currentTextColor,
        width: store.penWidth,
        kind: brushToolKind,
      });
    }
    setIsPenDrawing(false);
    setCurrentPenStroke([]);

    // Handle selection rect completion
    if (isDrawing && selectionRect) {
      setIsDrawing(false);

      const x = Math.min(selectionRect.startX, selectionRect.endX);
      const y = Math.min(selectionRect.startY, selectionRect.endY);
      const w = Math.abs(selectionRect.endX - selectionRect.startX);
      const h = Math.abs(selectionRect.endY - selectionRect.startY);

      if (w > 5 && h > 5) {
        const docX = x / scale;
        const docY = y / scale;
        const docW = w / scale;
        const docH = h / scale;

        if (activeTool === "crop") {
          // Capture fragment
          let fragment = await captureHighResFragment(docX, docY, docW, docH);

          // Fallback to display canvas capture
          if (!fragment && canvasRef.current) {
            const imageData = await captureCanvasFragment(
              canvasRef.current,
              x,
              y,
              w,
              h
            );
            if (imageData) {
              const img = new Image();
              img.src = imageData;
              if (img.complete) {
                imageCacheRef.current.set(imageData, img);
              } else {
                img.onload = () => {
                  imageCacheRef.current.set(imageData, img);
                  drawOverlays();
                };
              }

              const page = await doc?.getPage(currentPage);
              const baseRot = ((page?.rotate || 0) % 360 + 360) % 360;
              // v2.1.5: размеры без getViewport (валиден только для кратных 90°)
              const origDims = page
                ? getPageRenderDims(page, 1, ((baseRot + rotation) % 360 + 360) % 360)
                : { width: canvasSize.width / scale, height: canvasSize.height / scale };
              fragment = {
                imageData,
                x: docX,
                y: docY,
                width: docW,
                height: docH,
                sourceFileName:
                  source === "primary"
                    ? store.fileName
                    : store.secondaryFileName,
                sourcePageIndex: currentPage,
                sourcePageWidth: origDims.width,
                sourcePageHeight: origDims.height,
              };
            }
          }

          if (fragment) {
            store.setSelectedFragment(fragment);
            store.setClipboardFragment({ ...fragment });
            store.copyFragment();
          }
        } else if (isMarkDrawing && activeTool) {
          // Create mark annotation for highlight / underline / strikethrough
          const markColor =
            activeTool === "highlight"
              ? "rgba(250, 204, 21, 0.4)"
              : activeTool === "underline"
              ? "#ef4444"
              : "#ef4444";

          store.addMarkAnnotation({
            id: Date.now().toString() + Math.random().toString(36).slice(2),
            source,
            pageIndex: currentPage,
            tool: activeTool as "highlight" | "underline" | "strikethrough",
            x: docX,
            y: docY,
            width: docW,
            height: docH,
            color: markColor,
          });
        }
      }

      setIsMarkDrawing(false);
    } else {
      setIsMarkDrawing(false);
    }

    setSelectionRect(null);
    setIsDrawing(false);
  };

  // ---------- Commit text ----------
  const commitText = () => {
    if (!textPosition || !textInput.trim()) {
      setTextPosition(null);
      return;
    }

    if (editingAnnotation) {
      store.updateTextAnnotation(editingAnnotation.id, {
        text: textInput,
        font: store.currentFont,
        fontSize: store.currentFontSize,
        color: store.currentTextColor,
      });
    } else {
      const annotation: TextAnnotation = {
        id: Date.now().toString() + Math.random().toString(36).slice(2),
        source,
        pageIndex: currentPage,
        x: textPosition.x,
        y: textPosition.y,
        text: textInput,
        font: store.currentFont,
        fontSize: store.currentFontSize,
        color: store.currentTextColor,
      };
      store.addTextAnnotation(annotation);
    }

    setTextPosition(null);
    setTextInput("");
    setEditingAnnotation(null);
  };

  // ---------- Handle sticky note text changes ----------
  const handleStickyTextChange = (id: string, text: string) => {
    // Coalesced layer: continuous typing merges into a single undo step
    store.updateStickyNote(id, { text }, { key: `sticky-text-${id}` });
  };

  const handleStickyDelete = (id: string) => {
    store.removeStickyNote(id);
    setEditingStickyId(null);
  };

  // ---------- Keyboard shortcuts ----------
  // П.16: обработчик не пересоздаётся на каждый рендер — данные читаются
  // через usePdfEditorStore.getState() в момент нажатия; зависимости —
  // только примитивы, реально влияющие на поведение.
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const st = usePdfEditorStore.getState();
      const target = e.target as HTMLElement;
      const isInput =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement;

      if (e.key === "Escape") {
        setTextPosition(null);
        setTextInput("");
        setEditingAnnotation(null);
        setSelectedTextId(null); // v2.1.4 (FIX 2): Escape снимает выбор текста
        setNativeSelected(null); // п.1/п.2: Escape снимает выбор нативной правки
        setNativeDialogOpen(false);
        setNativePending({ dx: 0, dy: 0 });
        setNativeDragging(null);
        setSelectionRect(null);
        setDraggingFragment(null);
        setDraggingText(null);
        setSelectedPlacedId(null);
        setResizingFragment(null);
        setStickyDragState(null);
        setEditingStickyId(null);
        st.setActiveTool(null);
        // v2.1.2 (пдф.txt п.5): Escape также снимает пунктир захваченного
        // фрагмента (буфер обмена при этом не трогаем — вставка доступна)
        st.setSelectedFragment(null);
        return;
      }

      // Global shortcuts are registered only by the primary viewer,
      // otherwise every shortcut fires twice when the secondary panel is open
      if (source !== "primary") return;

      const viewMode = st.uiMode === "view";

      if (
        (e.ctrlKey || e.metaKey) &&
        (e.key === "v" || e.key === "V") &&
        !e.shiftKey
      ) {
        if (st.clipboardFragment && !isInput && !viewMode) {
          e.preventDefault();
          const centerX = canvasSize.width / scale / 2;
          const centerY = canvasSize.height / scale / 2;
          pasteAt(centerX, centerY);
          return;
        }
      }

      if ((e.ctrlKey || e.metaKey) && (e.key === "c" || e.key === "C")) {
        if (st.selectedFragment && !isInput) {
          e.preventDefault();
          st.copyFragment();
          return;
        }
      }

      // Ctrl+Y / Ctrl+Shift+Z — redo
      if (
        (e.ctrlKey || e.metaKey) &&
        ((e.key === "y" || e.key === "Y") ||
         ((e.key === "z" || e.key === "Z") && e.shiftKey))
      ) {
        if (!isInput) {
          e.preventDefault();
          st.redo();
          return;
        }
      }

      // Ctrl+Z — undo
      if (
        (e.ctrlKey || e.metaKey) &&
        (e.key === "z" || e.key === "Z") &&
        !e.shiftKey
      ) {
        if (!isInput) {
          e.preventDefault();
          st.undo();
          return;
        }
      }

      if ((e.ctrlKey || e.metaKey) && (e.key === "s" || e.key === "S")) {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent("pdf-save"));
        return;
      }

      // Delete / Backspace
      if (e.key === "Delete" || e.key === "Backspace") {
        // If editing a sticky note's text area, don't intercept
        const isStickyEditing =
          editingStickyId &&
          target instanceof HTMLTextAreaElement;

        // v2.1.5: Delete удаляет фрагмент только в режиме выбора (без активного
        // инструмента) — при ластике слоя фрагмент выбран намеренно, случайное
        // удаление всего слоя по привычной клавише недопустимо
        if (selectedPlacedId && !activeTool && !isInput && !isStickyEditing && !viewMode) {
          e.preventDefault();
          st.removePlacedFragment(selectedPlacedId);
          setSelectedPlacedId(null);
          setDraggingFragment(null);
          return;
        }

        if (isStickyEditing) {
          const note = st.stickyNotes.find((n) => n.id === editingStickyId);
          if (note && note.text.trim() === "") {
            e.preventDefault();
            st.removeStickyNote(editingStickyId!);
            setEditingStickyId(null);
            return;
          }
          // Otherwise let the native Backspace work in the textarea
          return;
        }

        if (!isInput && !viewMode) {
          e.preventDefault();
          // Remove last mark annotation on current page
          const pageMarks = st.markAnnotations.filter(
            (m) => m.pageIndex === currentPage
          );
          if (pageMarks.length > 0) {
            st.removeMarkAnnotation(pageMarks[pageMarks.length - 1].id);
            return;
          }
          // Remove last drawing stroke on current page
          const pageStrokes = st.drawingStrokes.filter(
            (s) => s.source === source && s.pageIndex === currentPage
          );
          if (pageStrokes.length > 0) {
            st.removeDrawingStroke(
              pageStrokes[pageStrokes.length - 1].id
            );
            return;
          }
        }
      }

      // Arrow keys — move selected placed fragment
      if (
        selectedPlacedId &&
        !isInput &&
        !e.ctrlKey &&
        !e.metaKey &&
        !viewMode
      ) {
        const step = e.shiftKey ? 5 : 1;
        const fragment = st.placedFragments.find(
          (f) => f.id === selectedPlacedId
        );
        if (
          fragment &&
          ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(
            e.key
          )
        ) {
          e.preventDefault();
          const dx =
            e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
          const dy =
            e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
          // Coalesced layer: an arrow-key burst merges into a single undo step
          st.updatePlacedFragment(selectedPlacedId, {
            x: fragment.x + dx,
            y: fragment.y + dy,
          }, { key: `frag-move-${selectedPlacedId}` });
          return;
        }
      }

      // v2.1.4 (FIX 2): стрелки двигают выбранную текстовую аннотацию —
      // 1 pt, Shift+стрелка — 10 pt. Не срабатывает, пока фокус в поле
      // ввода (текст/заметка) или открыт попап редактора текста.
      if (
        selectedTextId &&
        !isInput &&
        !textPosition &&
        !e.ctrlKey &&
        !e.metaKey &&
        !viewMode &&
        ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)
      ) {
        const annotation = st.textAnnotations.find(
          (a) => a.id === selectedTextId && a.source === source && a.pageIndex === currentPage
        );
        if (annotation) {
          e.preventDefault();
          const step = e.shiftKey ? 10 : 1;
          const dx =
            e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
          const dy =
            e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
          // Coalesced layer: удержание стрелки сливается в один слой отмены
          st.updateTextAnnotation(selectedTextId, {
            x: annotation.x + dx,
            y: annotation.y + dy,
          }, { key: `move-text-${selectedTextId}` });
          return;
        }
      }

      // П.1/п.2: стрелки двигают выделенный нативный текстовый объект
      // (1 pt, Shift+стрелки — 5 pt). Пока открыт диалог правки — не
      // вмешиваемся: там свои pending-смещения, применяются по кнопке.
      if (
        nativeSelected &&
        !nativeDialogOpen &&
        !isInput &&
        !e.ctrlKey &&
        !e.metaKey &&
        !viewMode &&
        ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)
      ) {
        e.preventDefault();
        const step = e.shiftKey ? 5 : 1;
        const dxV = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
        const dyV = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
        const { dx, dy } = viewerDeltaToPdf(dxV, dyV, effRotation);
        const st2 = usePdfEditorStore.getState();
        if (st2.pdfFile) {
          // Коалесинг: удержание стрелки сливается в один слой отмены
          st2.addNativeTextEdit({
            id: `nte-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
            page: nativeSelected.page,
            opIndex: nativeSelected.opIndex,
            kind: "move",
            dx,
            dy,
            baseFontName: nativeSelected.baseFontName,
            originalText: nativeSelected.text,
            originalSize: nativeSelected.size,
            originalColor: { ...nativeSelected.colorRGB },
            source: "primary",
            docVersion: st2.docVersion,
            pdfFileRef: st2.pdfFile,
          }, { key: `native-move-${nativeSelected.id}` });
        }
        return;
      }

      if (isInput) return;

      // П.29: в режиме «Просмотр» доступны только зум-клавиши
      if (viewMode) {
        if (e.key === "+" || e.key === "=") st.setZoomLevel(st.zoomLevel + 0.25);
        if (e.key === "-") st.setZoomLevel(st.zoomLevel - 0.25);
        return;
      }

      // Tool shortcuts
      if (e.key === "t" || e.key === "T") st.setActiveTool("text");
      if (e.key === "i" && !e.ctrlKey && !e.metaKey)
        st.setActiveTool("eyedropper");
      if (e.key === "e" && !e.ctrlKey && !e.metaKey)
        st.setActiveTool("eraser");
      if (e.key === "s" && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        st.setActiveTool("crop");
      }
      if (e.key === "v" && !e.ctrlKey && !e.metaKey)
        st.setActiveTool("paste");
      if (e.key === "p" || e.key === "P") st.setActiveTool("pen");
      if (e.key === "h" || e.key === "H") st.setActiveTool("highlight");
      if (e.key === "n" || e.key === "N") st.setActiveTool("sticky");
      // v2.1.1 (пдф.txt п.4): горячие клавиши на ВСЕ инструменты.
      // Латинские буквы продублированы заглавными (Shift/CAPS не важен);
      // Ctrl/Meta-комбинации исключены, чтобы не ломать системные шорткаты.
      if (
        (e.key === "l" || e.key === "L") &&
        !e.ctrlKey && !e.metaKey && !e.altKey
      ) st.setActiveTool("lighten");
      if (
        (e.key === "d" || e.key === "D") &&
        !e.ctrlKey && !e.metaKey && !e.altKey
      ) st.setActiveTool("darken");
      if (
        (e.key === "b" || e.key === "B") &&
        !e.ctrlKey && !e.metaKey && !e.altKey
      ) st.setActiveTool("smooth");
      if (
        (e.key === "u" || e.key === "U") &&
        !e.ctrlKey && !e.metaKey && !e.altKey
      ) st.setActiveTool("underline");
      if (
        (e.key === "k" || e.key === "K") &&
        !e.ctrlKey && !e.metaKey && !e.altKey
      ) st.setActiveTool("strikethrough");
      if (e.key === "+" || e.key === "=") st.setZoomLevel(st.zoomLevel + 0.25);
      if (e.key === "-") st.setZoomLevel(st.zoomLevel - 0.25);
    };

    window.addEventListener("keydown", handleKeyDown);
    // v2.1.2 (пдф.txt п.6): «Правка → Удалить выделенный фрагмент».
    // Раньше меню брало id у захваченного фрагмента (его там нет) и
    // команда ничего не делала. Теперь: выделенный на странице фрагмент
    // удаляется, а «муравьи» простого выделения снимаются.
    // v2.1.5 (пдф.txt п.2): при ВЫДЕЛЕНИИ ОБЛАСТИ (selectedFragment) команда
    // заливает выделенный участок цветом фона страницы (прямоугольная
    // заплатка ластика) — выделенное действительно исчезает из документа.
    const onDeleteSelected = () => {
      const st = usePdfEditorStore.getState();
      if (selectedPlacedId) {
        st.removePlacedFragment(selectedPlacedId);
        setSelectedPlacedId(null);
        setDraggingFragment(null);
        return;
      }
      if (st.selectedFragment) {
        st.addEraserStroke({
          id: Date.now().toString(36) + Math.random().toString(36).slice(2),
          source,
          pageIndex: currentPage,
          points: [],
          brushSize: 0,
          rect: {
            x: st.selectedFragment.x,
            y: st.selectedFragment.y,
            width: st.selectedFragment.width,
            height: st.selectedFragment.height,
          },
        });
        st.setSelectedFragment(null);
        toast({ title: t("Фрагмент стёрт с документа") });
        return;
      }
    };
    window.addEventListener("pdf-delete-selected", onDeleteSelected);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("pdf-delete-selected", onDeleteSelected);
    };
  }, [
    zoom,
    pasteAt,
    canvasSize,
    scale,
    draggingFragment,
    selectedPlacedId,
    selectedTextId, // v2.1.4 (FIX 2): стрелки двигают выбранный текст
    nativeSelected, // п.1/п.2: стрелки двигают выделенный нативный текст
    nativeDialogOpen, // п.1/п.2: пока диалог открыт — стрелки не двигают
    effRotation, // п.1/п.2: перевод дельты стрелок в координаты PDF
    textPosition, // v2.1.4 (FIX 2): попап открыт — стрелки не двигают текст
    editingStickyId,
    currentPage,
    source,
    activeTool, // v2.1.5: Delete удаляет фрагмент только без активного инструмента
    toast, // v2.1.5: тост «Фрагмент стёрт с документа»
  ]);

  // ---------- Cursor ----------
  const getCursor = () => {
    if (resizingFragment) {
      const h = resizingFragment.handle;
      if (h === "nw" || h === "se") return "nwse-resize";
      if (h === "ne" || h === "sw") return "nesw-resize";
      if (h === "n" || h === "s") return "ns-resize";
      return "ew-resize";
    }
    if (isErasing) return "cell";
    if (isPenDrawing) return "crosshair";
    if (isMarkDrawing) return "crosshair";
    if (draggingFragment) return "grabbing";
    if (draggingText) return "grabbing";
    if (nativeDragging) return "grabbing";
    if (stickyDragState) return "grabbing";
    if (selectedPlacedId && !activeTool) return "default";
    switch (activeTool) {
      case "text":
      case "native-text":
        return "text";
      case "eyedropper":
        return "crosshair";
      case "crop":
        return capturing ? "wait" : "crosshair";
      case "eraser":
        return "cell";
      case "pen":
      case "lighten":
      case "darken":
      case "smooth":
        return "crosshair";
      case "highlight":
        return "crosshair";
      case "underline":
        return "crosshair";
      case "strikethrough":
        return "crosshair";
      case "sticky":
        return "cell";
      case "paste":
        return store.clipboardFragment ? "copy" : "default";
      default:
        return "default";
    }
  };

  const handleMouseMoveCursor = (e: React.MouseEvent) => {
    if (draggingFragment || draggingText || stickyDragState) return;
    const coords = getCanvasCoords(e);
    const hitFrag = hitTestFragment(coords.x, coords.y);
    const hitSticky = hitTestStickyNote(coords.x, coords.y);
    // v2.1.3 (пдф.txt п.2): текст хит-тестим без инструмента и в режиме «Текст» —
    // в обоих случаях его можно перетащить (клик — редактирование)
    const hitText =
      !hitFrag && !hitSticky && (!activeTool || activeTool === "text")
        ? hitTestTextAnnotation(coords.x, coords.y)
        : null;
    const canvas = canvasRef.current;
    if (canvas) {
      // Базовый курсор инструмента (getCursor) сохраняется, когда под курсором
      // нет интерактивного объекта
      canvas.style.cursor = hitFrag
        ? "move"
        : hitSticky
        ? "move" // v2.1.4 (FIX 3): вся карточка — ручка перемещения
        : hitText
        ? "move"
        : getCursor();
    }
  };

  // ---------- Tool hint messages ----------
  const getToolHint = () => {
    if (!activeTool) return null;
    switch (activeTool) {
      case "text":
        return t("📝 Текст — клик для вставки; клик по готовому тексту — редактирование, перетаскивание — перемещение");
      case "native-text":
        return t("🎯 Правка текста — кликните по исходному тексту в документе");
      case "eyedropper":
        return t("💧 Пипетка — кликните для выбора цвета");
      case "crop":
        return capturing
          ? t("⏳ Захвачен фрагмент высокого качества...")
          : t("✂️ Выделение — выделите фрагмент");
      case "paste":
        return t("📋 Вставка — кликните для вставки (или Ctrl+V)");
      case "eraser":
        // v2.1.5 (пдф.txt п.5): подсказка ластика слоя при выбранном фрагменте
        return isErasing
          ? t("🧽 Ластик — ведите, чтобы стереть рисунок и текст")
          : selectedPlacedId
          ? t("🧽 Ластик слоя — ведите внутри выбранного фрагмента, чтобы стереть в нём; вне фрагмента — стирается документ (Ctrl+Z — отменить)")
          : t("🧽 Ластик — стирает нарисованное пером и замазывает содержимое PDF (Ctrl+Z — отменить)");
      case "pen":
        return t("✏️ Карандаш — рисуйте свободные линии");
      case "lighten":
        return t("☀️ Осветление — ведите кистью по тёмным местам");
      case "darken":
        return t("🌙 Затемнение — ведите кистью по светлым местам");
      case "smooth":
        return t("💧 Сглаживание — размывает шум и зерно скана");
      case "highlight":
        return t("🟢 Выделение — выделите область для подсветки");
      case "underline":
        return t("Подчёркивание — выделите область для подчёркивания");
      case "sticky":
        return t("📌 Заметка — кликните для добавления заметки");
      default:
        return null;
    }
  };

  const toolHint = getToolHint();

  return (
    <div
      ref={containerRef}
      className="relative flex-1 overflow-auto bg-slate-100 flex items-start justify-center"
    >
      {!doc ? (
        <div
          className={`absolute inset-0 flex flex-col items-center justify-center text-slate-300 px-4 transition-colors duration-200 ${
            dropActive ? "bg-emerald-50/70" : ""
          }`}
          onDragOver={
            isPrimary
              ? (e) => {
                  e.preventDefault();
                  setDropActive(true);
                }
              : undefined
          }
          onDragLeave={
            isPrimary
              ? (e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                    setDropActive(false);
                  }
                }
              : undefined
          }
          onDrop={isPrimary ? handleEmptyDrop : undefined}
        >
          {dropActive && (
            <div
              className="absolute inset-3 rounded-2xl border-2 border-dashed border-emerald-400 pointer-events-none"
              style={{ background: "color-mix(in srgb, var(--color-emerald-50) 40%, transparent)" }}
            />
          )}
          {isNewYear ? (
            // v2.1.7 (пдф.txt п.4): сцена покрупнее (было 300px) —
            // персонажи и ёлка хорошо различимы
            <NewYearDecor className="relative mb-6 w-[460px] max-w-[92vw] drop-shadow-sm" />
          ) : (
            <div className="relative mb-6">
              <div
                className="absolute -inset-4 rounded-[2rem] blur-2xl"
                style={{ background: "color-mix(in srgb, var(--color-emerald-400) 15%, transparent)" }}
              />
              <div
                className="relative h-24 w-24 rounded-3xl overflow-hidden ring-1 ring-black/10"
                style={{ boxShadow: "0 25px 50px -12px color-mix(in srgb, var(--color-emerald-500) 30%, transparent)" }}
              >
                <img src="/logo-new2.png" alt="Редактор PDF" className="h-full w-full object-cover" />
              </div>
            </div>
          )}
          <p className="text-lg font-semibold text-slate-400">
            {dropActive ? t("Отпустите файл — откроем!") : t("Добро пожаловать в Редактор PDF")}
          </p>
          <p className="text-sm mt-1.5 text-slate-300 text-center max-w-sm">
            {dropActive
              ? t("PDF откроется для редактирования, JPEG / PNG станут страницами")
              : isPrimary
                ? t("Нажмите «Открыть» на панели инструментов или перетащите сюда PDF, JPEG или PNG")
                : t("Откройте PDF-источник через панель инструментов")}
          </p>
          <div className="flex flex-wrap justify-center gap-2 mt-6 max-w-md">
            <div className="flex items-center gap-1.5 bg-slate-50 px-3 py-2 rounded-lg border border-slate-200/60 shadow-sm text-xs text-slate-400">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
              {/* v2.1.2 (пдф.txt п.3): чипы приветствия переведены */}
              {t("Поворот и выравнивание")}
            </div>
            <div className="flex items-center gap-1.5 bg-slate-50 px-3 py-2 rounded-lg border border-slate-200/60 shadow-sm text-xs text-slate-400">
              <span className="h-1.5 w-1.5 rounded-full bg-violet-400" />
              {t("Текст и заметки")}
            </div>
            <div className="flex items-center gap-1.5 bg-slate-50 px-3 py-2 rounded-lg border border-slate-200/60 shadow-sm text-xs text-slate-400">
              <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
              {t("JPEG / PNG → PDF")}
            </div>
            <div className="flex items-center gap-1.5 bg-slate-50 px-3 py-2 rounded-lg border border-slate-200/60 shadow-sm text-xs text-slate-400">
              <span className="h-1.5 w-1.5 rounded-full bg-sky-400" />
              {t("Слои и отмена")}
            </div>
          </div>
        </div>
      ) : (
        <div ref={wrapperRef} className="relative inline-block ed-fade-in">
          {rendering && (
            <div className="absolute top-2 right-2 z-10">
              <div className="flex items-center gap-1.5 bg-slate-800/80 backdrop-blur-sm text-white text-xs px-2.5 py-1 rounded-full">
                <Loader2 className="h-3 w-3 animate-spin" />
                {t("Загрузка...")}
              </div>
            </div>
          )}

          {rotation !== 0 && (
            <div className="absolute top-2 left-2 z-10">
              <div className="bg-violet-500/90 backdrop-blur-sm text-white text-xs px-2.5 py-1 rounded-full font-medium">
                {rotation}°
              </div>
            </div>
          )}

          {toolHint && !draggingFragment && (
            <div className="absolute top-2 left-1/2 -translate-x-1/2 z-10">
              <div className="bg-slate-800/80 backdrop-blur-sm text-white text-xs px-4 py-1.5 rounded-full shadow-lg">
                {toolHint}
              </div>
            </div>
          )}

          {/* П.25: контекстная панель свойств выделенного фрагмента */}
          {selectedPlacedId && !draggingFragment && store.uiMode === "edit" && (() => {
            const fp = store.placedFragments.find((f) => f.id === selectedPlacedId);
            if (!fp) return null;
            return (
              <div className="absolute bottom-2 left-1/2 -translate-x-1/2 z-10">
                <div className="bg-slate-800/95 backdrop-blur-sm text-white rounded-xl shadow-2xl px-3 py-2 flex items-center gap-2 flex-wrap max-w-[92vw]">
                  <Move className="h-3.5 w-3.5 text-violet-300 shrink-0" />
                  <label className="flex items-center gap-1 text-[10px] text-slate-300">
                    W
                    <input
                      type="number"
                      value={Math.round(fp.width)}
                      onChange={(e) => {
                        const v = Math.max(5, parseInt(e.target.value) || 5);
                        usePdfEditorStore.getState().updatePlacedFragment(fp.id, { width: v }, { key: `frag-props-${fp.id}` });
                      }}
                      className="w-14 px-1 py-0.5 rounded bg-slate-700/80 text-white text-[10px] outline-none focus:ring-1 focus:ring-violet-400"
                      aria-label="W"
                    />
                  </label>
                  <label className="flex items-center gap-1 text-[10px] text-slate-300">
                    H
                    <input
                      type="number"
                      value={Math.round(fp.height)}
                      onChange={(e) => {
                        const v = Math.max(5, parseInt(e.target.value) || 5);
                        usePdfEditorStore.getState().updatePlacedFragment(fp.id, { height: v }, { key: `frag-props-${fp.id}` });
                      }}
                      className="w-14 px-1 py-0.5 rounded bg-slate-700/80 text-white text-[10px] outline-none focus:ring-1 focus:ring-violet-400"
                      aria-label="H"
                    />
                  </label>
                  <label className="flex items-center gap-1 text-[10px] text-slate-300">
                    X
                    <input
                      type="number"
                      value={Math.round(fp.x)}
                      onChange={(e) => {
                        const v = parseInt(e.target.value) || 0;
                        usePdfEditorStore.getState().updatePlacedFragment(fp.id, { x: v }, { key: `frag-props-${fp.id}` });
                      }}
                      className="w-14 px-1 py-0.5 rounded bg-slate-700/80 text-white text-[10px] outline-none focus:ring-1 focus:ring-violet-400"
                      aria-label="X"
                    />
                  </label>
                  <label className="flex items-center gap-1 text-[10px] text-slate-300">
                    Y
                    <input
                      type="number"
                      value={Math.round(fp.y)}
                      onChange={(e) => {
                        const v = parseInt(e.target.value) || 0;
                        usePdfEditorStore.getState().updatePlacedFragment(fp.id, { y: v }, { key: `frag-props-${fp.id}` });
                      }}
                      className="w-14 px-1 py-0.5 rounded bg-slate-700/80 text-white text-[10px] outline-none focus:ring-1 focus:ring-violet-400"
                      aria-label="Y"
                    />
                  </label>
                  <div className="flex items-center gap-1 ml-1">
                    <button
                      type="button"
                      onClick={() => {
                        const st = usePdfEditorStore.getState();
                        const copy: PlacedFragment = {
                          ...fp,
                          id: Date.now().toString() + Math.random().toString(36).slice(2),
                          x: fp.x + 10,
                          y: fp.y + 10,
                        };
                        st.addPlacedFragment(copy);
                      }}
                      title={t("Дублирование фрагмента")}
                      aria-label={t("Дублирование фрагмента")}
                      className="h-6 w-6 rounded-md bg-slate-700/80 hover:bg-emerald-600/80 flex items-center justify-center transition-colors"
                    >
                      <CopyPlus className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => usePdfEditorStore.getState().bringFragmentToFront(fp.id)}
                      title={t("На передний план")}
                      aria-label={t("На передний план")}
                      className="h-6 w-6 rounded-md bg-slate-700/80 hover:bg-sky-600/80 flex items-center justify-center transition-colors"
                    >
                      <ArrowUpToLine className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        usePdfEditorStore.getState().removePlacedFragment(fp.id);
                        setSelectedPlacedId(null);
                      }}
                      title={t("Удаление фрагмента")}
                      aria-label={t("Удаление фрагмента")}
                      className="h-6 w-6 rounded-md bg-slate-700/80 hover:bg-red-600/80 flex items-center justify-center transition-colors"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                    <span className="text-[9px] text-slate-400 whitespace-nowrap ml-1 hidden md:inline">
                      ← ↑ ↓ → · Shift — шаг · Delete · Esc
                    </span>
                  </div>
                </div>
              </div>
            );
          })()}

          {draggingFragment && (
            <div className="absolute top-2 left-1/2 -translate-x-1/2 z-10">
              <div className="bg-violet-500/90 backdrop-blur-sm text-white text-xs px-4 py-1.5 rounded-full shadow-lg font-medium">
                ✋ Перемещение — отпустите для размещения
              </div>
            </div>
          )}

          <div className="relative rounded-lg shadow-xl ring-1 ring-black/5 overflow-hidden">
            <canvas
              ref={canvasRef}
              className="block bg-white"
              style={{
                cursor: getCursor(),
                maxWidth: "none",
                display: "block",
                filter: cssFilter !== "none" ? cssFilter : undefined,
              }}
              onMouseDown={handleMouseDown}
              onMouseMove={(e) => {
                handleMouseMove(e);
                handleMouseMoveCursor(e);
              }}
              onMouseUp={handleMouseUp}
              onMouseLeave={() => {
                handleMouseUp();
                setBrushCursor(null);
              }}
            />

            <canvas
              ref={overlayCanvasRef}
              className="absolute top-0 left-0 pointer-events-none"
              style={{ maxWidth: "none" }}
            />
          </div>

          {/* Text input overlay */}
          {textPosition && (
            <div
              className="absolute z-20"
              style={{
                // v2.1.3 (пдф.txt п.2): окно ввода ровно в точке клика —
                // раньше сдвиг +16px уводил текст «куда-то рядом»
                left: textPosition.x * scale,
                top: textPosition.y * scale,
              }}
            >
              <div className="bg-white rounded-xl shadow-xl ring-1 ring-slate-200/80 p-2 border border-slate-200/50">
                <input
                  type="text"
                  value={textInput}
                  onChange={(e) => setTextInput(e.target.value)}
                  onPaste={(e) => {
                    const el = e.currentTarget;
                    const raw = e.clipboardData.getData("text/plain");
                    const clean = sanitizePastedText(raw);
                    if (clean !== raw) {
                      e.preventDefault();
                      const start = el.selectionStart ?? el.value.length;
                      const end = el.selectionEnd ?? el.value.length;
                      el.setRangeText(clean, start, end, "end");
                      setTextInput(el.value);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") commitText();
                    if (e.key === "Escape") {
                      setTextPosition(null);
                      setTextInput("");
                    }
                  }}
                  placeholder={t("Введите текст...")}
                  autoFocus
                  className="outline-none text-sm min-w-[200px] bg-transparent"
                  style={{
                    fontFamily: store.currentFont,
                    fontSize: store.currentFontSize * scale,
                    color: store.currentTextColor,
                  }}
                />
                {(() => {
                  // П.27: живая подсказка — текст шире страницы будет перенесён
                  try {
                    const measure = document.createElement("canvas").getContext("2d");
                    if (measure) {
                      const maxW = pageDims.width - textPosition.x - 4;
                      const fontCss = `${store.currentFontSize}px ${store.currentFont}, sans-serif`;
                      measure.font = fontCss;
                      if (measure.measureText(textInput).width > maxW) {
                        return (
                          <p className="text-[10px] text-amber-600 mt-1">
                            {t("Текст будет перенесён по ширине страницы")}
                          </p>
                        );
                      }
                    }
                  } catch {}
                  return null;
                })()}
                <div className="flex gap-1.5 mt-1.5">
                  <button
                    onClick={commitText}
                    className="text-[10px] bg-emerald-500 text-white px-3 py-1 rounded-lg hover:bg-emerald-600 font-medium transition-colors"
                  >
                    OK
                  </button>
                  <button
                    onClick={() => {
                      setTextPosition(null);
                      setTextInput("");
                      setEditingAnnotation(null);
                    }}
                    className="text-[10px] bg-slate-100 text-slate-600 px-3 py-1 rounded-lg hover:bg-slate-200 font-medium transition-colors"
                  >
                    Отмена
                  </button>
                  {editingAnnotation && (
                    <button
                      onClick={() => {
                        // removeTextAnnotation сам кладёт слой истории «Удаление текста»
                        if (editingAnnotation) {
                          store.removeTextAnnotation(editingAnnotation.id);
                        }
                        // v2.1.4 (FIX 2): удаляем вместе с выбором
                        setSelectedTextId(null);
                        setTextPosition(null);
                        setTextInput("");
                        setEditingAnnotation(null);
                      }}
                      className="text-[10px] bg-red-50 text-red-600 px-3 py-1 rounded-lg hover:bg-red-100 font-medium transition-colors ml-auto"
                    >
                      {t("Удалить")}
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* П.1/п.2 ROADMAP: диалог нативной правки текста. НЕ модальный
              (modal=false) — канвас остаётся интерактивным: объект можно
              тащить мышью (pending до «Применить»), рамка и превью видны. */}
          <Dialog
            open={nativeDialogOpen && !!nativeSelected}
            modal={false}
            onOpenChange={(open) => {
              if (!open) closeNativeDialog();
            }}
          >
            {/* v2.2.1 FIX: длинный исходный текст/имя шрифта выталкивали содержимое
                за рамки диалога (grid-элемент без min-w-0 не сжимается) — текст
                теперь переносится и ограничен, контейнер не шире экрана. */}
            <DialogContent
              className="max-w-[min(28rem,calc(100vw-2rem))] min-w-0"
              showCloseButton={false}
            >
              <DialogHeader className="min-w-0">
                <DialogTitle className="text-base">{t("Нативная правка текста")}</DialogTitle>
              </DialogHeader>
              <div className="min-w-0 space-y-3">
                {nativeSelected && (
                  <div className="min-w-0 text-[11px] leading-snug text-slate-500">
                    <span className="block line-clamp-2 [overflow-wrap:anywhere]">
                      {t("Исходный текст")}: «{nativeSelected.text}»
                    </span>
                    <span className="block [overflow-wrap:anywhere]">
                      {t("Шрифт")}: {nativeSelected.baseFontName}
                      {nativeSelected.isCid ? " · CID" : ""}
                    </span>
                  </div>
                )}
                <div className="space-y-1.5">
                  <Label htmlFor="native-text-input">{t("Новый текст")}</Label>
                  <textarea
                    id="native-text-input"
                    value={nativeDraftText}
                    onChange={(e) => setNativeDraftText(e.target.value)}
                    onPaste={(e) => {
                      const el = e.currentTarget;
                      const raw = e.clipboardData.getData("text/plain");
                      const clean = sanitizePastedText(raw);
                      if (clean !== raw) {
                        e.preventDefault();
                        const start = el.selectionStart ?? el.value.length;
                        const end = el.selectionEnd ?? el.value.length;
                        el.setRangeText(clean, start, end, "end");
                        setNativeDraftText(el.value);
                      }
                    }}
                    rows={3}
                    autoFocus
                    className="max-h-48 w-full resize-y overflow-y-auto rounded-md border border-slate-200 bg-transparent px-2.5 py-1.5 text-sm outline-none focus:ring-1 focus:ring-emerald-400 dark:border-zinc-700"
                  />
                </div>
                <div className="flex flex-wrap items-end gap-4">
                  <div className="space-y-1.5">
                    <Label htmlFor="native-text-size">{t("Кегль")}</Label>
                    <Input
                      id="native-text-size"
                      type="number"
                      min={1}
                      step={0.5}
                      value={nativeDraftSize}
                      onChange={(e) => setNativeDraftSize(e.target.value)}
                      className="w-24"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="native-text-color">{t("Цвет")}</Label>
                    <input
                      id="native-text-color"
                      type="color"
                      value={nativeDraftColor}
                      onChange={(e) => setNativeDraftColor(e.target.value)}
                      className="h-9 w-14 cursor-pointer rounded-md border border-slate-200 bg-transparent p-1 dark:border-zinc-700"
                    />
                  </div>
                </div>
                <p className="text-[11px] text-slate-400">
                  {t("Двигайте мышью или стрелками — правка применится по кнопке")}
                </p>
              </div>
              <DialogFooter className="gap-2">
                <Button variant="outline" size="sm" onClick={closeNativeDialog}>
                  {t("Отмена")}
                </Button>
                <Button variant="destructive" size="sm" onClick={handleNativeDelete}>
                  {t("Удалить")}
                </Button>
                <Button
                  size="sm"
                  onClick={handleNativeApply}
                  className="bg-emerald-500 hover:bg-emerald-600"
                >
                  {t("Применить")}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>

          {/* Sticky note HTML overlays — v2.1.4 (FIX 3): нейтральная лаконичная
              карточка вместо «мультяшных» пастельных цветов. Вся карточка —
              ручка перетаскивания (pointer events + setPointerCapture, драг
              не рвётся за пределами канвы), двойной клик открывает попап
              редактирования, удаление — крестик в шапке (появляется по hover). */}
          {myStickyNotes.map((note) => {
            const isDragging = stickyDragState?.id === note.id;
            return (
              <div
                key={note.id}
                className={`absolute z-30 group overflow-hidden rounded-md border select-none bg-white border-zinc-200 dark:bg-zinc-900 dark:border-zinc-700/60 ${
                  isDragging ? "opacity-90 shadow-md" : "shadow-sm"
                }`}
                style={{
                  left: note.x * scale,
                  top: note.y * scale,
                  width: note.width * scale,
                  minHeight: 32 * scale,
                  cursor: isDragging ? "grabbing" : "move",
                  touchAction: "none", // pointer-драг: жест не уходит браузеру
                }}
                onPointerDown={(e) => {
                  // preventDefault до фокуса — без выделения текста и без
                  // «прыжка» курсора; драг начинается из любой точки карточки
                  e.preventDefault();
                  e.stopPropagation();
                  // Двойное нажатие (два pointerdown подряд) открывает попап
                  // вместо перетаскивания; нативный dblclick может не сработать
                  // из-за preventDefault на pointerdown — дублируем вручную
                  const now = performance.now();
                  if (
                    lastStickyTapRef.current.id === note.id &&
                    now - lastStickyTapRef.current.time < 350
                  ) {
                    lastStickyTapRef.current = { id: null, time: 0 };
                    stickyOriginalTextRef.current = note.text;
                    setEditingStickyId(note.id);
                    return;
                  }
                  lastStickyTapRef.current = { id: note.id, time: now };
                  if (stickyDragState) return;
                  const canvas = canvasRef.current;
                  if (!canvas) return;
                  const rect = canvas.getBoundingClientRect();
                  const scaleX = canvas.width / rect.width;
                  const scaleY = canvas.height / rect.height;
                  const docX = ((e.clientX - rect.left) * scaleX) / scale;
                  const docY = ((e.clientY - rect.top) * scaleY) / scale;
                  stickyInteractionRef.current = { pushed: false };
                  setStickyDragState({
                    id: note.id,
                    offsetX: docX - note.x,
                    offsetY: docY - note.y,
                  });
                  // setPointerCapture: события идут в карточку, пока не отпустим
                  try {
                    e.currentTarget.setPointerCapture(e.pointerId);
                  } catch {}
                }}
                onPointerMove={(e) => {
                  if (!stickyDragState || stickyDragState.id !== note.id) return;
                  const canvas = canvasRef.current;
                  if (!canvas) return;
                  // Слой истории «Перемещение заметки» — один на драг;
                  // ключ склеивает быстрые повторные драги той же заметки
                  if (stickyInteractionRef.current && !stickyInteractionRef.current.pushed) {
                    store.pushHistory("Перемещение заметки", { key: `sticky-move-${note.id}` });
                    stickyInteractionRef.current.pushed = true;
                  }
                  const rect = canvas.getBoundingClientRect();
                  const scaleX = canvas.width / rect.width;
                  const scaleY = canvas.height / rect.height;
                  const docX = ((e.clientX - rect.left) * scaleX) / scale;
                  const docY = ((e.clientY - rect.top) * scaleY) / scale;
                  store.updateStickyNote(note.id, {
                    x: docX - stickyDragState.offsetX,
                    y: docY - stickyDragState.offsetY,
                  }, { silent: true });
                }}
                onPointerUp={(e) => {
                  if (!stickyDragState || stickyDragState.id !== note.id) return;
                  stickyInteractionRef.current = null;
                  setStickyDragState(null);
                  try {
                    e.currentTarget.releasePointerCapture(e.pointerId);
                  } catch {}
                }}
                onPointerCancel={() => {
                  stickyInteractionRef.current = null;
                  setStickyDragState(null);
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  stickyOriginalTextRef.current = note.text;
                  setEditingStickyId(note.id);
                }}
              >
                {/* Тонкая шапка: grip + удаление по hover */}
                <div className="flex items-center justify-between h-[22px] px-1.5 bg-zinc-50 border-b border-zinc-100 dark:bg-zinc-800/60 dark:border-zinc-700/60">
                  <GripVertical className="h-3 w-3 text-zinc-400 dark:text-zinc-500" />
                  <button
                    type="button"
                    className="rounded p-0.5 text-zinc-400 opacity-0 transition-opacity hover:text-red-500 group-hover:opacity-100 dark:text-zinc-500 dark:hover:text-red-400"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleStickyDelete(note.id);
                    }}
                    aria-label={t("Удалить заметку")}
                    title={t("Удалить заметку")}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
                {/* Текст заметки — просмотр; редактирование по двойному клику */}
                <div
                  className="px-2 py-1.5 text-xs leading-snug whitespace-pre-wrap break-words text-zinc-700 dark:text-zinc-300"
                  style={{ minHeight: 60 * scale }}
                >
                  {note.text || (
                    <span className="text-zinc-400 dark:text-zinc-500">{t("Заметка...")}</span>
                  )}
                </div>
              </div>
            );
          })}

          {/* v2.1.4 (FIX 3): попап редактирования заметки — лаконичный,
              нейтральный: заголовок, textarea, «Удалить» слева, «Отмена»/«ОК» справа */}
          {editingStickyId && (() => {
            const note = myStickyNotes.find((n) => n.id === editingStickyId);
            if (!note) return null;
            return (
              <div
                className="absolute z-40 w-[240px] rounded-md border border-zinc-200 bg-background p-2 shadow-md dark:border-zinc-700/60"
                style={{
                  left: Math.max(0, note.x * scale),
                  top: (note.y + Math.max(note.height, 80)) * scale + 4,
                }}
                onPointerDown={(e) => e.stopPropagation()}
              >
                <p className="mb-1.5 text-[11px] font-medium text-muted-foreground">
                  {t("Заметка")}
                </p>
                <textarea
                  value={note.text}
                  onChange={(e) => handleStickyTextChange(note.id, e.target.value)}
                  onPaste={(e) => {
                    const el = e.currentTarget;
                    const raw = e.clipboardData.getData("text/plain");
                    const clean = sanitizePastedText(raw);
                    if (clean !== raw) {
                      e.preventDefault();
                      const start = el.selectionStart ?? el.value.length;
                      const end = el.selectionEnd ?? el.value.length;
                      el.setRangeText(clean, start, end, "end");
                      handleStickyTextChange(note.id, el.value);
                    }
                  }}
                  autoFocus
                  placeholder={t("Заметка...")}
                  className="h-24 w-full resize-none rounded-sm border bg-transparent p-1.5 text-xs outline-none"
                />
                <div className="mt-1.5 flex items-center gap-1.5">
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-destructive hover:text-destructive"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleStickyDelete(note.id);
                    }}
                  >
                    {t("Удалить")}
                  </Button>
                  <div className="ml-auto flex gap-1.5">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={(e) => {
                        e.stopPropagation();
                        // «Отмена» возвращает текст, который был при открытии попапа
                        store.updateStickyNote(
                          note.id,
                          { text: stickyOriginalTextRef.current },
                          { key: `sticky-cancel-${note.id}` },
                        );
                        setEditingStickyId(null);
                      }}
                    >
                      {t("Отмена")}
                    </Button>
                    <Button
                      size="sm"
                      onClick={(e) => {
                        e.stopPropagation();
                        setEditingStickyId(null);
                      }}
                    >
                      ОК
                    </Button>
                  </div>
                </div>
              </div>
            );
          })()}
        </div>
      )}
    </div>
  );
}
