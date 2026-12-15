import { create } from "zustand";
import { uint8ArrayToBase64, base64ToUint8Array } from "./pdf-utils";
import { invalidatePageCache } from "./pdf-cache";
import { toast } from "@/hooks/use-toast";
import { t } from "./i18n";
import {
  idbGetAllTemplates,
  idbPutTemplate,
  idbDeleteTemplate,
  registerBlobUrl,
  getRegisteredBlob,
  dataUrlToBlob,
  migrateLegacySignatureTemplates,
} from "./fragment-store";

/** Тост об ошибке (вместо alert — не блокирует UI) */
function toastError(title: string, detail?: string): void {
  try {
    toast({
      variant: "destructive",
      title,
      description: detail ? (detail.length > 300 ? detail.slice(0, 300) + "…" : detail) : undefined,
    });
  } catch {
    console.error(title, detail);
  }
}

function loadSignatureTemplatesSync(): SignatureTemplate[] {
  return []; // шаблоны загружаются асинхронно из IndexedDB (loadSignatureTemplatesFromIdb)
}

/** Тост-уведомление */
function toastInfo(title: string, detail?: string): void {
  try {
    toast({ title, description: detail });
  } catch {
    console.log(title, detail);
  }
}

/** Безопасно закрывает PDFDocumentProxy (освобождает память воркера pdf.js) */
function destroyPdfJsDoc(doc: unknown): void {
  try {
    (doc as { destroy?: () => void } | null)?.destroy?.();
  } catch {
    // документ мог быть уже закрыт — не критично
  }
}

export type ToolType = "select" | "text" | "eyedropper" | "crop" | "pan" | "paste" | "eraser" | "pen" | "lighten" | "darken" | "smooth" | "highlight" | "underline" | "strikethrough" | "sticky" | null;

export interface TextAnnotation {
  id: string;
  source: "primary" | "secondary";
  pageIndex: number;
  x: number;
  y: number;
  text: string;
  font: string;
  fontSize: number;
  color: string;
}

export interface FragmentData {
  imageData: string;
  x: number;
  y: number;
  width: number;
  height: number;
  sourceFileName: string;
  sourcePageIndex: number;
  sourcePageWidth: number;
  sourcePageHeight: number;
}

export interface PlacedFragment {
  id: string;
  source: "primary" | "secondary";
  pageIndex: number;
  fragment: FragmentData;
  x: number;
  y: number;
  width: number;
  height: number;
  placedRotation: number; // rotation angle at time of placement (viewport degrees)
}

export interface EraserStroke {
  id: string;
  source: "primary" | "secondary";
  pageIndex: number;
  points: Array<{ x: number; y: number }>;  // PDF units
  brushSize: number;  // in PDF units
}

export interface DrawingStroke {
  id: string;
  source: "primary" | "secondary";
  pageIndex: number;
  points: Array<{ x: number; y: number }>;
  color: string;
  width: number;
  /** Вид кисти: перо / осветление / затемнение / сглаживание (как в Photoshop) */
  kind?: "pen" | "lighten" | "darken" | "smooth";
}

export interface StickyNote {
  id: string;
  source: "primary" | "secondary";
  pageIndex: number;
  x: number;
  y: number;
  text: string;
  color: "yellow" | "green" | "pink" | "blue" | "orange";
  width: number;
  height: number;
}

export interface MarkAnnotation {
  id: string;
  source: "primary" | "secondary";
  pageIndex: number;
  tool: "highlight" | "underline" | "strikethrough";
  x: number;
  y: number;
  width: number;
  height: number;
  color: string;
}

export interface SignatureTemplate {
  id: string;
  name: string;
  fragment: FragmentData;
  createdAt: number;
}

export interface OcrWordItem {
  text: string;
  x: number;      // PDF units, left edge
  y: number;      // PDF units, bottom edge (same convention as pdfjs text items)
  width: number;
  height: number;
}

export interface SearchMatch {
  pageIndex: number;
  items: TextLineItem[];
}

export interface TextLineItem {
  pageIndex: number;
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FlatSearchItem {
  pageIndex: number;
  itemIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
  text: string;
}

export interface PageAdjustment {
  brightness: number;  // -100 to 100, default 0
  contrast: number;    // -100 to 100, default 0
}

/** Режим работы окна: «Просмотр» (только чтение) / «Редактирование» (п.29 ROADMAP) */
export type UiMode = "view" | "edit";

/** Snapshot of every "layer" — captured BEFORE a mutation is applied */
/**
 * Снапшот истории — БЕЗ PDFDocumentProxy.
 * Прокси pdf.js не сохраняются: они удерживают воркер и байты документа в памяти
 * (до 60 слоёв = гигабайты), а после destroy() превращаются в «мину» для undo.
 * Вместо прокси храним только байты — документ пересоздаётся из них при undo/redo.
 */
export interface UndoSnapshot {
  placedFragments: PlacedFragment[];
  textAnnotations: TextAnnotation[];
  eraserStrokes: EraserStroke[];
  pageRotations: Record<number, number>;
  drawingStrokes: DrawingStroke[];
  stickyNotes: StickyNote[];
  markAnnotations: MarkAnnotation[];
  pageAdjustments: Record<number, PageAdjustment>;
  pageOrder: number[];
  totalPages: number;
  pdfFile: Uint8Array | null;
  // Состояние «второго документа» (без прокси — байты шарятся по ссылке)
  secondaryPdfFile: Uint8Array | null;
  secondaryFileName: string;
  secondaryTotalPages: number;
  secondaryCurrentPage: number;
  secondaryPageSelections: number[];
  showSecondary: boolean;
}

/** One history entry ("layer") — stores the state before the mutation.
 *  `after` is captured lazily when the entry is undone (needed for redo). */
export interface HistoryEntry {
  id: string;
  label: string;
  time: number;
  key?: string;          // coalescing key — consecutive related ops merge into one layer
  before: UndoSnapshot;
  after?: UndoSnapshot;
}

export interface PushHistoryOptions {
  /** Coalescing key: if the last applied entry has the same key and is younger
   *  than COALESCE_MS, the new op merges into it (no extra layer). */
  key?: string;
}

export interface PdfEditorState {
  pdfFile: Uint8Array | null;
  fileName: string;
  totalPages: number;
  currentPage: number;
  pdfJsDoc: any | null;
  docVersion: number; // bumped on any document bytes replacement (cache invalidation)
  pageOrder: number[];
  pageSelections: number[];
  pageRotations: Record<number, number>;
  activeTool: ToolType;
  textAnnotations: TextAnnotation[];
  currentFont: string;
  currentFontSize: number;
  currentTextColor: string;
  pickedColor: string;
  selectedFragment: FragmentData | null;
  clipboardFragment: FragmentData | null;
  placedFragments: PlacedFragment[];
  eraserStrokes: EraserStroke[];
  drawingStrokes: DrawingStroke[];
  stickyNotes: StickyNote[];
  markAnnotations: MarkAnnotation[];
  pageAdjustments: Record<number, PageAdjustment>;
  secondaryPdfFile: Uint8Array | null;
  secondaryFileName: string;
  secondaryPdfJsDoc: any | null;
  secondaryTotalPages: number;
  secondaryCurrentPage: number;
  secondaryPageSelections: number[];
  showSecondary: boolean;
  zoomLevel: number;
  isProcessing: boolean;
  secondaryPanelWidth: number;
  // ── Режим Просмотр / Редактирование (п.29 ROADMAP) ──
  uiMode: UiMode;
  // ── Инструменты: перо и ластик ──
  penWidth: number;      // толщина пера (PDF units)
  eraserSize: number;    // размер ластика (PDF units)
  /** Есть ли несохранённые изменения (сбрасывается после успешного «Сохранить») */
  hasUnsavedChanges: boolean;
  // ── History ("layers") ──
  historyStack: HistoryEntry[];
  historyIndex: number;   // how many entries are applied (0..historyStack.length)
  canUndo: boolean;
  canRedo: boolean;
  signatureTemplates: SignatureTemplate[];
  searchQuery: string;
  searchMatches: SearchMatch[];
  flatSearchItems: FlatSearchItem[];
  searchCurrentMatchIndex: number;
  // ── OCR (распознавание сканов для поиска) ──
  ocrResults: Record<number, OcrWordItem[]>;
  ocrDocVersion: number;

  pushHistory: (label: string, opts?: PushHistoryOptions) => void;
  undo: () => void;
  redo: () => void;
  jumpToHistory: (position: number) => void;
  clearHistory: () => void;

  loadPdf: (file: ArrayBuffer, fileName: string) => Promise<void>;
  /** Загрузить шаблоны подписей из IndexedDB (+ миграция старого localStorage) */
  loadSignatureTemplatesFromIdb: () => Promise<void>;
  /** Полностью закрыть текущий документ (и второй PDF) с освобождением памяти */
  closeDocument: () => void;
  /** Отметить документ как сохранённый (после успешной записи файла) */
  markSaved: () => void;
  appendImagesAsPages: (newBytes: Uint8Array, addedPages: number, firstNewPage: number) => Promise<void>;
  /** Добавить PDF-файлы в конец текущего документа (склейка) → кол-во добавленных страниц */
  appendPdfFiles: (files: File[]) => Promise<number>;
  setCurrentPage: (page: number) => void;
  rotatePage: (degrees: number) => void;
  /** Повернуть конкретную страницу (используется панелью миниатюр, п.30) */
  rotatePageAt: (page: number, degrees: number) => void;
  /** Продублировать страницу (копия вставляется сразу после оригинала, п.30) */
  duplicatePage: (page: number) => Promise<void>;
  /** Режим Просмотр / Редактирование (п.29) */
  setUiMode: (mode: UiMode) => void;
  setActiveTool: (tool: ToolType) => void;
  setFont: (font: string) => void;
  setFontSize: (size: number) => void;
  setTextColor: (color: string) => void;
  addTextAnnotation: (annotation: TextAnnotation) => void;
  updateTextAnnotation: (id: string, updates: Partial<TextAnnotation>) => void;
  removeTextAnnotation: (id: string) => void;
  setPickedColor: (color: string) => void;
  setSelectedFragment: (fragment: FragmentData | null) => void;
  copyFragment: () => void;
  setClipboardFragment: (fragment: FragmentData | null) => void;
  addPlacedFragment: (fp: PlacedFragment) => void;
  updatePlacedFragment: (id: string, updates: Partial<PlacedFragment>, opts?: { silent?: boolean; key?: string }) => void;
  removePlacedFragment: (id: string) => void;
  bringFragmentToFront: (id: string) => void;
  addEraserStroke: (stroke: EraserStroke) => void;
  removeLastEraserStroke: (source: string, pageIndex: number) => void;
  clearEraserStrokes: (source: string) => void;
  setPageAdjustment: (pageIndex: number, adjustment: PageAdjustment) => void;
  clearPageAdjustment: (pageIndex: number) => void;
  openSecondaryPdf: (file: ArrayBuffer, fileName: string) => Promise<void>;
  closeSecondaryPdf: () => void;
  setSecondaryCurrentPage: (page: number) => void;
  setShowSecondary: (show: boolean) => void;
  setZoomLevel: (zoom: number) => void;
  setIsProcessing: (p: boolean) => void;
  setSecondaryPanelWidth: (w: number) => void;
  setPenWidth: (w: number) => void;
  setEraserSize: (s: number) => void;
  togglePageSelection: (page: number) => void;
  toggleSecondaryPageSelection: (page: number) => void;
  selectAllPages: () => void;
  clearPageSelections: () => void;
  clearSecondaryPageSelections: () => void;
  deletePages: (pages: number[]) => Promise<void>;
  extractPages: (pages: number[]) => Promise<void>;
  movePage: (from: number, to: number) => void;
  addDrawingStroke: (stroke: DrawingStroke) => void;
  removeDrawingStroke: (id: string) => void;
  clearDrawingStrokes: (source: string) => void;
  addStickyNote: (note: StickyNote) => void;
  updateStickyNote: (id: string, updates: Partial<StickyNote>, opts?: { silent?: boolean; key?: string }) => void;
  removeStickyNote: (id: string) => void;
  addMarkAnnotation: (mark: MarkAnnotation) => void;
  removeMarkAnnotation: (id: string) => void;
  saveSignatureTemplate: (template: SignatureTemplate) => void;
  removeSignatureTemplate: (id: string) => void;
  setSearchQuery: (query: string) => void;
  setSearchMatches: (matches: SearchMatch[]) => void;
  setFlatSearchItems: (items: FlatSearchItem[]) => void;
  setSearchCurrentMatchIndex: (index: number) => void;
  setOcrResults: (version: number, results: Record<number, OcrWordItem[]>) => void;
}

// ── Геометрия ластика: он стирает и нарисованное пером ─────────────────

/** Плечо интерполяции: густой след кисти ластика для точного попадания */
function densifyEraserPoints(
  points: Array<{ x: number; y: number }>,
  spacing: number,
): Array<{ x: number; y: number }> {
  if (points.length < 2) return [...points];
  const out: Array<{ x: number; y: number }> = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const dist = Math.hypot(b.x - a.x, b.y - a.y);
    const steps = Math.max(1, Math.ceil(dist / spacing));
    for (let s = 1; s <= steps; s++) {
      out.push({ x: a.x + ((b.x - a.x) * s) / steps, y: a.y + ((b.y - a.y) * s) / steps });
    }
  }
  return out;
}

function distPointToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  let t = lenSq === 0 ? 0 : ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

/** Убирает сегменты штрихов пера, попавшие под кисть ластика (та же страница/документ) */
function erasePenStrokesUnderEraser(
  strokes: DrawingStroke[],
  eraser: { source: string; pageIndex: number; points: Array<{ x: number; y: number }>; brushSize: number },
): DrawingStroke[] {
  const dense = densifyEraserPoints(eraser.points, eraser.brushSize / 3);
  const result: DrawingStroke[] = [];
  for (const stroke of strokes) {
    if (
      stroke.source !== eraser.source ||
      stroke.pageIndex !== eraser.pageIndex ||
      stroke.points.length < 2
    ) {
      result.push(stroke);
      continue;
    }
    const eraseR = eraser.brushSize / 2 + stroke.width / 2;
    // Решаем для каждого сегмента штриха — стёрт он или нет
    const segErased: boolean[] = [];
    for (let i = 0; i < stroke.points.length - 1; i++) {
      const p1 = stroke.points[i];
      const p2 = stroke.points[i + 1];
      let hit = false;
      for (const ep of dense) {
        if (distPointToSegment(ep.x, ep.y, p1.x, p1.y, p2.x, p2.y) <= eraseR) {
          hit = true;
          break;
        }
      }
      segErased.push(hit);
    }
    // Пересобираем штрих из нестёртых подряд идущих сегментов
    let cur: Array<{ x: number; y: number }> = [];
    const flush = () => {
      if (cur.length >= 2) {
        result.push({ ...stroke, id: genId(), points: cur });
      }
      cur = [];
    };
    for (let i = 0; i < segErased.length; i++) {
      if (!segErased[i]) {
        if (cur.length === 0) cur.push(stroke.points[i]);
        cur.push(stroke.points[i + 1]);
      } else {
        flush();
      }
    }
    flush();
  }
  return result;
}

const FONT_LIST = [
  "Times New Roman", "Arial", "Helvetica", "Courier New",
  "Georgia", "Verdana", "Palatino", "Garamond", "Bookman", "Comic Sans MS",
];
export { FONT_LIST };

const HISTORY_LIMIT = 60;
const COALESCE_MS = 1500;

function genId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

async function initPdfJs() {
  const pdfjsLib = await import("pdfjs-dist");
  pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
    "pdfjs-dist/build/pdf.worker.min.mjs",
    import.meta.url
  ).toString();
  return pdfjsLib;
}

/** Fast snapshot: shallow item copies (base64 image data is shared by reference) */
function captureSnapshot(s: PdfEditorState): UndoSnapshot {
  return {
    placedFragments: s.placedFragments.map((f) => ({ ...f })),
    textAnnotations: s.textAnnotations.map((a) => ({ ...a })),
    eraserStrokes: s.eraserStrokes.map((st) => ({ ...st, points: [...st.points] })),
    pageRotations: { ...s.pageRotations },
    drawingStrokes: s.drawingStrokes.map((st) => ({ ...st, points: [...st.points] })),
    stickyNotes: s.stickyNotes.map((n) => ({ ...n })),
    markAnnotations: s.markAnnotations.map((m) => ({ ...m })),
    pageAdjustments: { ...s.pageAdjustments },
    pageOrder: [...s.pageOrder],
    totalPages: s.totalPages,
    pdfFile: s.pdfFile,
    secondaryPdfFile: s.secondaryPdfFile,
    secondaryFileName: s.secondaryFileName,
    secondaryTotalPages: s.secondaryTotalPages,
    secondaryCurrentPage: s.secondaryCurrentPage,
    secondaryPageSelections: [...s.secondaryPageSelections],
    showSecondary: s.showSecondary,
  };
}

function applySnapshot(snapshot: UndoSnapshot): Partial<PdfEditorState> {
  return {
    placedFragments: snapshot.placedFragments,
    textAnnotations: snapshot.textAnnotations,
    eraserStrokes: snapshot.eraserStrokes,
    pageRotations: snapshot.pageRotations,
    drawingStrokes: snapshot.drawingStrokes,
    stickyNotes: snapshot.stickyNotes,
    markAnnotations: snapshot.markAnnotations,
    pageAdjustments: snapshot.pageAdjustments,
    pageOrder: snapshot.pageOrder,
    totalPages: snapshot.totalPages,
    pdfFile: snapshot.pdfFile,
    secondaryPdfFile: snapshot.secondaryPdfFile,
    secondaryFileName: snapshot.secondaryFileName,
    secondaryTotalPages: snapshot.secondaryTotalPages,
    secondaryCurrentPage: snapshot.secondaryCurrentPage,
    secondaryPageSelections: snapshot.secondaryPageSelections,
    showSecondary: snapshot.showSecondary,
  };
}

// ── Пересоздание pdf.js-документа из байтов ─────────────────────────────
// (функции на уровне модуля — используют usePdfEditorStore.getState/setState)

let primaryRebuildSeq = 0;
async function rebuildPrimaryDoc(): Promise<void> {
  const seq = ++primaryRebuildSeq;
  const st = usePdfEditorStore.getState();
  const pdfFile = st.pdfFile;
  if (!pdfFile) {
    destroyPdfJsDoc(st.pdfJsDoc);
    usePdfEditorStore.setState({ pdfJsDoc: null });
    return;
  }
  try {
    const pdfjsLib = await initPdfJs();
    const doc = await pdfjsLib.getDocument({ data: pdfFile.slice() }).promise;
    // За время загрузки состояние могло измениться — отбрасываем устаревший результат
    const cur = usePdfEditorStore.getState();
    if (seq !== primaryRebuildSeq || cur.pdfFile !== pdfFile) {
      destroyPdfJsDoc(doc);
      return;
    }
    destroyPdfJsDoc(cur.pdfJsDoc);
    usePdfEditorStore.setState({ pdfJsDoc: doc, docVersion: cur.docVersion + 1 });
    // П.17: битмапы прежних байтов не нужны — освобождаем кэш primary
    invalidatePageCache("primary");
  } catch {
    // Не смогли пересоздать — оставляем pdfJsDoc = null (рендер покажет заглушку)
  }
}

let secondaryRebuildSeq = 0;
async function rebuildSecondaryDoc(): Promise<void> {
  const seq = ++secondaryRebuildSeq;
  const st = usePdfEditorStore.getState();
  const secondaryPdfFile = st.secondaryPdfFile;
  if (!secondaryPdfFile) return;
  try {
    const pdfjsLib = await initPdfJs();
    const doc = await pdfjsLib.getDocument({ data: secondaryPdfFile.slice() }).promise;
    const cur = usePdfEditorStore.getState();
    if (seq !== secondaryRebuildSeq || cur.secondaryPdfFile !== secondaryPdfFile || !cur.showSecondary) {
      destroyPdfJsDoc(doc);
      return;
    }
    destroyPdfJsDoc(cur.secondaryPdfJsDoc);
    usePdfEditorStore.setState({
      secondaryPdfJsDoc: doc,
      secondaryTotalPages: doc.numPages,
      docVersion: cur.docVersion + 1,
    });
    // П.17: битмапы прежних байтов не нужны — освобождаем кэш secondary
    invalidatePageCache("secondary");
  } catch {
    // аналогично — молча
  }
}

/** Бюджет памяти истории: байты документов в снапшотах шарятся по ссылке,
 *  поэтому считаем уникальные массивы и отбрасываем старейшие слои,
 *  когда суммарный объём превышает лимит. */
const HISTORY_BYTES_LIMIT = 320 * 1024 * 1024;
const HISTORY_MIN_ENTRIES = 10;
function enforceHistoryBudget(entries: HistoryEntry[]): { kept: HistoryEntry[]; dropped: number } {
  const kept: HistoryEntry[] = [];
  const seen = new Set<Uint8Array>();
  let total = 0;
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    let add = 0;
    for (const sn of [e.before, e.after]) {
      if (!sn) continue;
      for (const b of [sn.pdfFile, sn.secondaryPdfFile]) {
        if (b && !seen.has(b)) {
          seen.add(b);
          add += b.length;
        }
      }
    }
    if (total + add > HISTORY_BYTES_LIMIT && kept.length >= HISTORY_MIN_ENTRIES) {
      break; // всё, что старше, отбрасываем
    }
    total += add;
    kept.unshift(e);
  }
  return { kept, dropped: entries.length - kept.length };
}

/** П.17: пересчитать бюджет ПОСЛЕ добавления after-снапшота (undo/redo).
 *  Отбрасываются старейшие слои — historyIndex сдвигается на их число. */
function trimHistoryBudget(): void {
  const st = usePdfEditorStore.getState();
  if (st.historyStack.length === 0) return;
  const { kept, dropped } = enforceHistoryBudget(st.historyStack);
  if (dropped > 0) {
    usePdfEditorStore.setState({
      historyStack: kept,
      historyIndex: Math.max(0, st.historyIndex - dropped),
    });
  }
}

export const usePdfEditorStore = create<PdfEditorState>((set, get) => ({
  pdfFile: null, fileName: "", totalPages: 0, currentPage: 1, pdfJsDoc: null,
  docVersion: 0,
  pageOrder: [], pageSelections: [], pageRotations: {},
  activeTool: null,
  textAnnotations: [], currentFont: "Times New Roman", currentFontSize: 14, currentTextColor: "#000000",
  pickedColor: "#000000",
  selectedFragment: null, clipboardFragment: null,
  placedFragments: [],
  eraserStrokes: [],
  drawingStrokes: [],
  stickyNotes: [],
  markAnnotations: [],
  pageAdjustments: {},
  secondaryPdfFile: null, secondaryFileName: "", secondaryPdfJsDoc: null,
  secondaryTotalPages: 0, secondaryCurrentPage: 1, secondaryPageSelections: [], showSecondary: false,
  zoomLevel: 1.0, isProcessing: false, secondaryPanelWidth: 400,
  uiMode: "edit" as UiMode,
  penWidth: 2, eraserSize: 12,
  hasUnsavedChanges: false,
  historyStack: [], historyIndex: 0, canUndo: false, canRedo: false,
  signatureTemplates: loadSignatureTemplatesSync(),
  searchQuery: "", searchMatches: [], flatSearchItems: [], searchCurrentMatchIndex: -1,
  ocrResults: {}, ocrDocVersion: -1,

  // ── History ("layers") engine ────────────────────────────────────────

  pushHistory: (label, opts = {}) => set((s) => {
    // Coalescing: merge related consecutive ops into a single layer
    const last = s.historyStack[s.historyIndex - 1];
    if (
      opts.key &&
      last &&
      last.key === opts.key &&
      Date.now() - last.time < COALESCE_MS
    ) {
      return s;
    }
    // Kill redo branch: a new mutation after undo discards the future
    const entries = s.historyStack.slice(0, s.historyIndex);
    entries.push({
      id: genId(),
      label,
      time: Date.now(),
      key: opts.key,
      before: captureSnapshot(s),
    });
    if (entries.length > HISTORY_LIMIT) entries.splice(0, entries.length - HISTORY_LIMIT);
    // Бюджет байтов: тяжёлые структурные операции (склейка, удаление страниц)
    // не должны удерживать гигабайты промежуточных версий документа
    const { kept } = enforceHistoryBudget(entries);
    return {
      historyStack: kept,
      historyIndex: kept.length,
      canUndo: true,
      canRedo: false,
      hasUnsavedChanges: true,
    };
  }),

  undo: () => {
    const s = get();
    if (s.historyIndex <= 0) return;
    const entry = s.historyStack[s.historyIndex - 1];
    const target = entry.before;
    const after = captureSnapshot(s);
    const docChanged = target.pdfFile !== s.pdfFile;
    // Прокси не хранится в снапшотах: если байты изменились — документ пересоздаётся.
    // Если байты те же — текущий живой прокси сохраняется.
    const keepPrimaryDoc = !docChanged && !!s.pdfJsDoc;
    const secondaryChanged =
      target.secondaryPdfFile !== s.secondaryPdfFile ||
      target.showSecondary !== s.showSecondary;
    const keepSecondaryDoc = !secondaryChanged && !!s.secondaryPdfJsDoc;
    const oldPrimaryDoc = s.pdfJsDoc;
    const oldSecondaryDoc = s.secondaryPdfJsDoc;
    set({
      ...applySnapshot(target),
      pdfJsDoc: keepPrimaryDoc ? oldPrimaryDoc : null,
      secondaryPdfJsDoc: keepSecondaryDoc ? oldSecondaryDoc : null,
      // Clamp: слот страницы мог исчезнуть (например, отмена добавленных страниц)
      currentPage: Math.max(1, Math.min(s.currentPage, target.totalPages || 1)),
      historyStack: s.historyStack.map((e, i) => (i === s.historyIndex - 1 ? { ...e, after } : e)),
      historyIndex: s.historyIndex - 1,
      canUndo: s.historyIndex - 1 > 0,
      canRedo: true,
      docVersion: docChanged ? s.docVersion + 1 : s.docVersion,
      selectedFragment: null,
      hasUnsavedChanges: true,
    });
    // П.17: снапшот after добавил байты — пересчитываем бюджет истории,
    // отбрасывая старейшие слои (historyIndex сдвигается на число отброшенных)
    trimHistoryBudget();
    // Освобождаем прокси прежних байтов и пересоздаём документ из новых (асинхронно)
    if (!keepPrimaryDoc) {
      if (oldPrimaryDoc && s.pdfFile !== target.pdfFile) destroyPdfJsDoc(oldPrimaryDoc);
      if (target.pdfFile) void rebuildPrimaryDoc();
    }
    if (!keepSecondaryDoc) {
      if (oldSecondaryDoc && (s.secondaryPdfFile !== target.secondaryPdfFile || !target.showSecondary)) {
        destroyPdfJsDoc(oldSecondaryDoc);
      }
      if (target.showSecondary && target.secondaryPdfFile) void rebuildSecondaryDoc();
    }
  },

  redo: () => {
    const s = get();
    if (s.historyIndex >= s.historyStack.length) return;
    const entry = s.historyStack[s.historyIndex];
    if (!entry.after) return; // nothing to redo
    const target = entry.after;
    const docChanged = target.pdfFile !== s.pdfFile;
    const keepPrimaryDoc = !docChanged && !!s.pdfJsDoc;
    const secondaryChanged =
      target.secondaryPdfFile !== s.secondaryPdfFile ||
      target.showSecondary !== s.showSecondary;
    const keepSecondaryDoc = !secondaryChanged && !!s.secondaryPdfJsDoc;
    const oldPrimaryDoc = s.pdfJsDoc;
    const oldSecondaryDoc = s.secondaryPdfJsDoc;
    set({
      ...applySnapshot(target),
      pdfJsDoc: keepPrimaryDoc ? oldPrimaryDoc : null,
      secondaryPdfJsDoc: keepSecondaryDoc ? oldSecondaryDoc : null,
      currentPage: Math.max(1, Math.min(s.currentPage, target.totalPages || 1)),
      historyIndex: s.historyIndex + 1,
      canUndo: true,
      canRedo: s.historyIndex + 1 < s.historyStack.length,
      docVersion: docChanged ? s.docVersion + 1 : s.docVersion,
      selectedFragment: null,
      hasUnsavedChanges: true,
    });
    // П.17: бюджет истории после redo (аналогично undo)
    trimHistoryBudget();
    if (!keepPrimaryDoc) {
      if (oldPrimaryDoc && s.pdfFile !== target.pdfFile) destroyPdfJsDoc(oldPrimaryDoc);
      if (target.pdfFile) void rebuildPrimaryDoc();
    }
    if (!keepSecondaryDoc) {
      if (oldSecondaryDoc && (s.secondaryPdfFile !== target.secondaryPdfFile || !target.showSecondary)) {
        destroyPdfJsDoc(oldSecondaryDoc);
      }
      if (target.showSecondary && target.secondaryPdfFile) void rebuildSecondaryDoc();
    }
  },

  jumpToHistory: (position) => {
    const s = get();
    const target = Math.max(0, Math.min(s.historyStack.length, position));
    // Undo/redo step by step until reaching the target position
    let guard = 0;
    while (get().historyIndex > target && guard < HISTORY_LIMIT + 1) {
      get().undo();
      guard++;
    }
    guard = 0;
    while (get().historyIndex < target && guard < HISTORY_LIMIT + 1) {
      get().redo();
      guard++;
    }
  },

  clearHistory: () => set({
    historyStack: [],
    historyIndex: 0,
    canUndo: false,
    canRedo: false,
  }),

  // ── Document ─────────────────────────────────────────────────────────

  loadPdf: async (file: ArrayBuffer, fileName: string) => {
    const pdfjsLib = await initPdfJs();
    const bytes = new Uint8Array(file);
    const doc = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
    const totalPages = doc.numPages;
    const pageOrder = Array.from({ length: totalPages }, (_, i) => i + 1);
    const oldDoc = get().pdfJsDoc;
    invalidatePageCache();
    set({
      pdfFile: bytes, fileName, pdfJsDoc: doc, totalPages,
      docVersion: get().docVersion + 1,
      currentPage: 1, pageOrder, pageSelections: [],
      pageRotations: {}, textAnnotations: get().textAnnotations.filter((a) => a.source !== "primary"),
      selectedFragment: null, clipboardFragment: null,
      activeTool: null, zoomLevel: 1.0,
      uiMode: "edit",
      pageAdjustments: get().pageAdjustments,
      placedFragments: get().placedFragments.filter((f) => f.source !== "primary"),
      eraserStrokes: get().eraserStrokes.filter((s) => s.source !== "primary"),
      drawingStrokes: get().drawingStrokes.filter((s) => s.source !== "primary"),
      stickyNotes: get().stickyNotes.filter((n) => n.source !== "primary"),
      markAnnotations: get().markAnnotations.filter((m) => m.source !== "primary"),
      searchQuery: "", searchMatches: [], flatSearchItems: [], searchCurrentMatchIndex: -1,
      ocrResults: {}, ocrDocVersion: -1,
      historyStack: [], historyIndex: 0, canUndo: false, canRedo: false,
      hasUnsavedChanges: false,
    });
    // Освобождаем прежний документ pdf.js (после успешной загрузки нового)
    destroyPdfJsDoc(oldDoc);
  },

  closeDocument: () => {
    const s = get();
    destroyPdfJsDoc(s.pdfJsDoc);
    destroyPdfJsDoc(s.secondaryPdfJsDoc);
    invalidatePageCache();
    set({
      pdfFile: null, fileName: "", totalPages: 0, currentPage: 1, pdfJsDoc: null,
      docVersion: s.docVersion + 1,
      pageOrder: [], pageSelections: [], pageRotations: {},
      activeTool: null, zoomLevel: 1.0,
      textAnnotations: [], placedFragments: [], eraserStrokes: [],
      drawingStrokes: [], stickyNotes: [], markAnnotations: [],
      pageAdjustments: {},
      selectedFragment: null, clipboardFragment: null,
      secondaryPdfFile: null, secondaryFileName: "", secondaryPdfJsDoc: null,
      secondaryTotalPages: 0, secondaryCurrentPage: 1,
      secondaryPageSelections: [], showSecondary: false,
      searchQuery: "", searchMatches: [], flatSearchItems: [], searchCurrentMatchIndex: -1,
      ocrResults: {}, ocrDocVersion: -1,
      historyStack: [], historyIndex: 0, canUndo: false, canRedo: false,
      hasUnsavedChanges: false,
    });
  },

  markSaved: () => set({ hasUnsavedChanges: false }),

  /** Шаблоны подписей из IndexedDB (п.14): миграция localStorage → IDB, Blob → objectURL */
  loadSignatureTemplatesFromIdb: async () => {
    await migrateLegacySignatureTemplates();
    const stored = await idbGetAllTemplates();
    const templates: SignatureTemplate[] = stored.map((st) => ({
      id: st.id,
      name: st.name,
      createdAt: st.createdAt,
      fragment: { ...st.meta, imageData: registerBlobUrl(st.blob) },
    }));
    set({ signatureTemplates: templates });
  },

  /** Страницы из изображений: замена байтов документа на готовую версию
   *  (старые страницы + добавленные). Отдельный слой истории — Ctrl+Z
   *  полностью возвращает прежний документ. */
  appendImagesAsPages: async (newBytes: Uint8Array, addedPages: number, firstNewPage: number) => {
    get().pushHistory(
      addedPages === 1
        ? t("Страница из изображения")
        : `${t("Страницы из изображений")} (+${addedPages})`,
    );
    const pdfjsLib = await initPdfJs();
    const doc = await pdfjsLib.getDocument({ data: newBytes.slice() }).promise;
    const oldDoc = get().pdfJsDoc;
    const pageOrder = Array.from({ length: doc.numPages }, (_, i) => i + 1);
    set({
      pdfFile: newBytes,
      pdfJsDoc: doc,
      totalPages: doc.numPages,
      pageOrder,
      currentPage: Math.min(Math.max(1, firstNewPage), doc.numPages),
      pageSelections: [],
      docVersion: get().docVersion + 1,
    });
    // Прежний pdf.js-документ больше никому не нужен — освобождаем память
    destroyPdfJsDoc(oldDoc);
    // П.17: битмапы прежних байтов освобождаем сразу
    invalidatePageCache("primary");
  },

  setCurrentPage: (page) => {
    const { totalPages } = get();
    if (page >= 1 && page <= totalPages) {
      set({ currentPage: page, selectedFragment: null });
    }
  },

  rotatePage: (degrees) => get().rotatePageAt(get().currentPage, degrees),

  rotatePageAt: (page, degrees) => {
    get().pushHistory(`${t("Поворот")} ${degrees > 0 ? "+" : ""}${degrees}°`);
    const { pageRotations } = get();
    const cur = pageRotations[page] || 0;
    set({ pageRotations: { ...pageRotations, [page]: (cur + degrees + 360) % 360 } });
  },

  setUiMode: (mode) => set((s) => ({
    uiMode: mode,
    // В режиме просмотра инструменты редактирования отключены
    activeTool: mode === "view" ? null : s.activeTool,
    selectedFragment: mode === "view" ? null : s.selectedFragment,
  })),

  setActiveTool: (tool) => set((s) => ({
    activeTool: s.activeTool === tool ? null : tool,
    selectedFragment: tool === "crop" ? null : s.selectedFragment,
  })),

  setFont: (f) => set({ currentFont: f }),
  setFontSize: (s) => set({ currentFontSize: s }),
  setTextColor: (c) => set({ currentTextColor: c, pickedColor: c }),

  addTextAnnotation: (a) => {
    get().pushHistory(t("Добавление текста"));
    set((s) => ({ textAnnotations: [...s.textAnnotations, a] }));
  },
  updateTextAnnotation: (id, u) => {
    get().pushHistory(t("Изменение текста"), { key: `text-${id}` });
    set((s) => ({
      textAnnotations: s.textAnnotations.map((a) => a.id === id ? { ...a, ...u } : a),
    }));
  },
  removeTextAnnotation: (id) => {
    get().pushHistory(t("Удаление текста"));
    set((s) => ({
      textAnnotations: s.textAnnotations.filter((a) => a.id !== id),
    }));
  },

  setPickedColor: (c) => set({ pickedColor: c, currentTextColor: c }),
  setSelectedFragment: (f) => set({ selectedFragment: f }),

  copyFragment: () => {
    const { selectedFragment } = get();
    if (selectedFragment) {
      set({ clipboardFragment: { ...selectedFragment } });
    }
  },

  setClipboardFragment: (f) => set({ clipboardFragment: f }),

  addPlacedFragment: (fp) => {
    get().pushHistory(t("Вставка фрагмента"));
    set((s) => ({ placedFragments: [...s.placedFragments, fp] }));
  },
  updatePlacedFragment: (id, updates, opts) => {
    if (!opts?.silent) {
      get().pushHistory(t("Изменение фрагмента"), { key: opts?.key });
    }
    set((s) => ({
      placedFragments: s.placedFragments.map((f) => f.id === id ? { ...f, ...updates } : f),
    }));
  },
  removePlacedFragment: (id) => {
    get().pushHistory(t("Удаление фрагмента"));
    set((s) => ({
      placedFragments: s.placedFragments.filter((f) => f.id !== id),
    }));
  },
  bringFragmentToFront: (id) => set((s) => {
    const idx = s.placedFragments.findIndex((f) => f.id === id);
    if (idx === -1) return s;
    const updated = [...s.placedFragments];
    const [moved] = updated.splice(idx, 1);
    updated.push(moved);
    return { placedFragments: updated };
  }),

  addEraserStroke: (stroke) => {
    get().pushHistory(t("Ластик"));
    set((s) => ({
      eraserStrokes: [...s.eraserStrokes, stroke],
      // Ластик стирает и нарисованное пером: сегменты штрихов под кистью удаляются
      drawingStrokes: erasePenStrokesUnderEraser(s.drawingStrokes, stroke),
    }));
  },
  removeLastEraserStroke: (source, pageIndex) => {
    const s = get();
    const idx = s.eraserStrokes.findLastIndex((st) => st.source === source && st.pageIndex === pageIndex);
    if (idx === -1) return;
    get().pushHistory(t("Отмена ластика"));
    set((cur) => {
      const updated = [...cur.eraserStrokes];
      const i = updated.findLastIndex((st) => st.source === source && st.pageIndex === pageIndex);
      if (i !== -1) updated.splice(i, 1);
      return { eraserStrokes: updated };
    });
  },
  clearEraserStrokes: (source) => {
    get().pushHistory(t("Очистка ластика"));
    set((s) => ({
      eraserStrokes: s.eraserStrokes.filter((st) => st.source !== source),
    }));
  },
  setPageAdjustment: (pageIndex, adjustment) => {
    get().pushHistory(t("Яркость / контраст"));
    set((s) => ({
      pageAdjustments: { ...s.pageAdjustments, [pageIndex]: adjustment },
    }));
  },
  clearPageAdjustment: (pageIndex) => {
    if (!get().pageAdjustments[pageIndex]) return;
    get().pushHistory(t("Сброс яркости / контраста"));
    set((s) => {
      const adj = { ...s.pageAdjustments };
      delete adj[pageIndex];
      return { pageAdjustments: adj };
    });
  },

  openSecondaryPdf: async (file: ArrayBuffer, fileName: string) => {
    // Снапшоты теперь без прокси — открытие/закрытие «второго документа»
    // безопасно попадает в историю (Ctrl+Z возвращает прежний источник)
    get().pushHistory(t("Открытие источника фрагментов"));
    const pdfjsLib = await initPdfJs();
    const doc = await pdfjsLib.getDocument({ data: new Uint8Array(file).slice() }).promise;
    const oldSecondary = get().secondaryPdfJsDoc;
    set({
      secondaryPdfFile: new Uint8Array(file), secondaryFileName: fileName,
      secondaryPdfJsDoc: doc, secondaryTotalPages: doc.numPages,
      secondaryCurrentPage: 1, showSecondary: true, activeTool: "crop",
      placedFragments: get().placedFragments.filter((f) => f.source !== "secondary"),
      docVersion: get().docVersion + 1,
    });
    destroyPdfJsDoc(oldSecondary);
  },

  closeSecondaryPdf: () => {
    get().pushHistory(t("Закрытие источника фрагментов"));
    destroyPdfJsDoc(get().secondaryPdfJsDoc);
    set({
      secondaryPdfFile: null, secondaryFileName: "", secondaryPdfJsDoc: null,
      secondaryTotalPages: 0, secondaryCurrentPage: 1, secondaryPageSelections: [], showSecondary: false,
      placedFragments: get().placedFragments.filter((f) => f.source !== "secondary"),
      activeTool: null,
    });
  },

  setSecondaryCurrentPage: (page) => {
    const { secondaryTotalPages } = get();
    if (page >= 1 && page <= secondaryTotalPages) set({ secondaryCurrentPage: page, selectedFragment: null });
  },

  setShowSecondary: (s) => set({ showSecondary: s }),
  setZoomLevel: (z) => set({ zoomLevel: Math.max(0.25, Math.min(3, z)) }),
  setIsProcessing: (p) => set({ isProcessing: p }),
  setSecondaryPanelWidth: (w) => set({ secondaryPanelWidth: Math.max(200, Math.min(1200, w)) }),
  setPenWidth: (w) => set({ penWidth: Math.max(0.5, Math.min(20, w)) }),
  setEraserSize: (s) => set({ eraserSize: Math.max(2, Math.min(60, s)) }),

  togglePageSelection: (page) => set((s) => ({
    pageSelections: s.pageSelections.includes(page)
      ? s.pageSelections.filter((p) => p !== page)
      : [...s.pageSelections, page],
  })),

  selectAllPages: () => set((s) => ({
    pageSelections: Array.from({ length: s.totalPages }, (_, i) => i + 1),
  })),
  clearPageSelections: () => set({ pageSelections: [] }),
  toggleSecondaryPageSelection: (page) => set((s) => ({
    secondaryPageSelections: s.secondaryPageSelections.includes(page)
      ? s.secondaryPageSelections.filter((p) => p !== page)
      : [...s.secondaryPageSelections, page],
  })),
  clearSecondaryPageSelections: () => set({ secondaryPageSelections: [] }),

  deletePages: async (pages) => {
    const {
      pdfFile, pageOrder, pageRotations, textAnnotations, currentPage,
      placedFragments, drawingStrokes, stickyNotes, markAnnotations,
    } = get();
    if (!pdfFile || pages.length === 0) return;
    // Layer: captured BEFORE deletion (includes old pdfFile → fully reversible)
    get().pushHistory(`${t("Удаление страниц")} (${pages.length})`);
    set({ isProcessing: true });
    try {
      // Client-side: use pdf-lib directly (no server API)
      const { PDFDocument } = await import('pdf-lib');
      const srcDoc = await PDFDocument.load(pdfFile);
      const newDoc = await PDFDocument.create();
      const remove = new Set(pages);

      for (const pp of pageOrder) {
        if (!remove.has(pp)) {
          const [copied] = await newDoc.copyPages(srcDoc, [pp - 1]);
          newDoc.addPage(copied);
        }
      }

      const newBytes = new Uint8Array(await newDoc.save());
      const newTotal = newDoc.getPageCount();

      const oldToNew: Record<number, number> = {};
      let ni = 0;
      for (const pp of pageOrder) {
        if (!remove.has(pp)) { ni++; oldToNew[pp] = ni; }
      }

      const newAnnotations = textAnnotations
        .filter((a) => a.source === "primary" && !remove.has(a.pageIndex))
        .map((a) => ({ ...a, pageIndex: oldToNew[a.pageIndex] ?? a.pageIndex }));
      const newRotations: Record<number, number> = {};
      for (const [k, v] of Object.entries(pageRotations)) {
        const p = parseInt(k);
        if (oldToNew[p]) newRotations[oldToNew[p]] = v;
      }
      const newPlaced = placedFragments
        .filter((f) => f.source === "primary" && !remove.has(f.pageIndex))
        .map((f) => ({ ...f, pageIndex: oldToNew[f.pageIndex] ?? f.pageIndex }));
      const newDrawingStrokes = drawingStrokes
        .filter((s) => s.source === "primary" && !remove.has(s.pageIndex))
        .map((s) => ({ ...s, pageIndex: oldToNew[s.pageIndex] ?? s.pageIndex }));
      const newEraserStrokes = get().eraserStrokes
        .filter((s) => s.source === "primary" && !remove.has(s.pageIndex))
        .map((s) => ({ ...s, pageIndex: oldToNew[s.pageIndex] ?? s.pageIndex }));
      const newStickyNotes = stickyNotes
        .filter((n) => n.source === "primary" && !remove.has(n.pageIndex))
        .map((n) => ({ ...n, pageIndex: oldToNew[n.pageIndex] ?? n.pageIndex }));
      const newMarkAnnotations = markAnnotations
        .filter((m) => m.source === "primary" && !remove.has(m.pageIndex))
        .map((m) => ({ ...m, pageIndex: oldToNew[m.pageIndex] ?? m.pageIndex }));
      const newAdjustments: Record<number, PageAdjustment> = {};
      const oldAdjustments = get().pageAdjustments;
      for (const [k, v] of Object.entries(oldAdjustments)) {
        const p = parseInt(k);
        if (oldToNew[p]) newAdjustments[oldToNew[p]] = v;
      }

      const pdfjsLib = await initPdfJs();
      const doc = await pdfjsLib.getDocument({ data: newBytes.slice() }).promise;

      const oldDoc = get().pdfJsDoc;
      set({
        pdfFile: newBytes, pdfJsDoc: doc, totalPages: newTotal,
        docVersion: get().docVersion + 1,
        pageOrder: Array.from({ length: newTotal }, (_, i) => i + 1),
        pageSelections: [], pageRotations: newRotations,
        textAnnotations: [...get().textAnnotations.filter((a) => a.source !== "primary"), ...newAnnotations],
        placedFragments: [...get().placedFragments.filter((f) => f.source !== "primary"), ...newPlaced],
        eraserStrokes: [...get().eraserStrokes.filter((s) => s.source !== "primary"), ...newEraserStrokes],
        drawingStrokes: [...get().drawingStrokes.filter((s) => s.source !== "primary"), ...newDrawingStrokes],
        stickyNotes: [...get().stickyNotes.filter((n) => n.source !== "primary"), ...newStickyNotes],
        markAnnotations: [...get().markAnnotations.filter((m) => m.source !== "primary"), ...newMarkAnnotations],
        pageAdjustments: newAdjustments,
        currentPage: Math.min(currentPage, newTotal),
        isProcessing: false,
      });
      // Прежний pdf.js-документ заменён новым байтовым набором — освобождаем прокси
      destroyPdfJsDoc(oldDoc);
      // П.17: битмапы прежних байтов освобождаем сразу
      invalidatePageCache("primary");
    } catch (err) {
      console.error('deletePages error:', err);
      toastError(t('Ошибка при удалении страниц'), String(err));
      set({ isProcessing: false });
    }
  },

  extractPages: async (pages) => {
    const { pdfFile, pageOrder, pageRotations, fileName } = get();
    if (!pdfFile || pages.length === 0) return;
    set({ isProcessing: true });
    try {
      // Клиентская сборка через pdf-lib
      const { PDFDocument, degrees } = await import('pdf-lib');
      const srcDoc = await PDFDocument.load(pdfFile);
      const newDoc = await PDFDocument.create();
      const extract = new Set(pages);

      let idx = 0;
      for (const pp of pageOrder) {
        if (extract.has(pp)) {
          const [copied] = await newDoc.copyPages(srcDoc, [pp - 1]);
          newDoc.addPage(copied);
          const rot = pageRotations[pp] || 0;
          if (rot !== 0) {
            const page = newDoc.getPages()[idx];
            const curRot = page.getRotation().angle;
            page.setRotation(degrees(curRot + rot));
          }
          idx++;
        }
      }

      const savedBytes = await newDoc.save();
      set({ isProcessing: false });

      // Спрашиваем, куда сохранить извлечённые страницы
      const { requestSaveAs } = await import('./save-as');
      requestSaveAs({
        title: t('Извлечь страницы'),
        defaultName:
          (fileName || 'документ').replace(/\.pdf$/i, '') + '_' + t('извлечено') + '.pdf',
        accept: { 'application/pdf': ['.pdf'] },
        typeLabel: t('PDF документ'),
        scopeHint: `${t('выбранные страницы:')} ${[...pages].sort((a, b) => a - b).join(', ')}`,
        getBlob: async () =>
          new Blob([savedBytes as unknown as BlobPart], { type: 'application/pdf' }),
      });
    } catch (err) {
      console.error('extractPages error:', err);
      toastError(t('Ошибка при извлечении страниц'), String(err));
      set({ isProcessing: false });
    }
  },

  movePage: (from, to) => {
    get().pushHistory(t("Перемещение страницы"));
    set((s) => {
      const o = [...s.pageOrder];
      if (from < 0 || from >= o.length || to < 0 || to >= o.length) return s;
      const [m] = o.splice(from, 1);
      o.splice(to, 0, m);
      return { pageOrder: o };
    });
  },

  /** П.30: дублирование страницы — копия вставляется сразу после оригинала.
   *  Структурная операция с полным слоем истории (Ctrl+Z возвращает всё). */
  duplicatePage: async (page) => {
    const { pdfFile, pageOrder, pdfJsDoc } = get();
    if (!pdfFile || !pdfJsDoc) return;
    const srcCount = pdfJsDoc.numPages;
    if (page < 1 || page > srcCount) return;
    set({ isProcessing: true });
    try {
      get().pushHistory(t("Дублирование страницы"));
      const { PDFDocument } = await import("pdf-lib");
      const srcDoc = await PDFDocument.load(pdfFile);
      const newDoc = await PDFDocument.create();
      // План копирования: порядок отображения, после page — его копия
      const order = pageOrder.length === srcCount
        ? pageOrder
        : Array.from({ length: srcCount }, (_, i) => i + 1);
      const plan: number[] = [];
      for (const pp of order) {
        plan.push(pp);
        if (pp === page) plan.push(pp);
      }
      for (const srcP of plan) {
        const [copied] = await newDoc.copyPages(srcDoc, [srcP - 1]);
        newDoc.addPage(copied);
      }
      const newBytes = new Uint8Array(await newDoc.save());
      const newTotal = newDoc.getPageCount();
      // Пересчёт индексов аннотаций: физическая страница pp → новый номер
      const oldToNew: Record<number, number> = {};
      plan.forEach((srcP, idx) => {
        if (oldToNew[srcP] === undefined) oldToNew[srcP] = idx + 1;
      });
      const remap = <T extends { source: string; pageIndex: number }>(arr: T[]): T[] =>
        arr.map((a) =>
          a.source === "primary" && oldToNew[a.pageIndex]
            ? { ...a, pageIndex: oldToNew[a.pageIndex] }
            : a,
        );
      const pdfjsLib = await initPdfJs();
      const doc = await pdfjsLib.getDocument({ data: newBytes.slice() }).promise;
      const oldDoc = get().pdfJsDoc;
      const cur = get();
      set({
        pdfFile: newBytes,
        pdfJsDoc: doc,
        totalPages: newTotal,
        docVersion: cur.docVersion + 1,
        pageOrder: Array.from({ length: newTotal }, (_, i) => i + 1),
        pageSelections: [],
        textAnnotations: remap(cur.textAnnotations),
        placedFragments: remap(cur.placedFragments),
        eraserStrokes: remap(cur.eraserStrokes),
        drawingStrokes: remap(cur.drawingStrokes),
        stickyNotes: remap(cur.stickyNotes),
        markAnnotations: remap(cur.markAnnotations),
        isProcessing: false,
      });
      destroyPdfJsDoc(oldDoc);
      invalidatePageCache("primary");
      toastInfo(`${t("Дублирование страницы")}: ${page} → ${oldToNew[page]! + 1}`);
    } catch (err) {
      console.error("duplicatePage error:", err);
      toastError(t("Не удалось продублировать страницу"), String(err));
      set({ isProcessing: false });
    }
  },

  appendPdfFiles: async (files) => {
    const { pdfFile, pdfJsDoc } = get();
    if (!pdfFile || !pdfJsDoc || files.length === 0) return 0;
    set({ isProcessing: true });
    try {
      const { PDFDocument } = await import('pdf-lib');
      const mainDoc = await PDFDocument.load(pdfFile);
      let added = 0;
      const failed: string[] = [];
      for (const file of files) {
        try {
          const bytes = new Uint8Array(await file.arrayBuffer());
          const src = await PDFDocument.load(bytes);
          const copied = await mainDoc.copyPages(src, src.getPageIndices());
          copied.forEach((p) => mainDoc.addPage(p));
          added += src.getPageCount();
        } catch (err) {
          console.error('appendPdfFiles: не удалось добавить', file.name, err);
          failed.push(file.name);
        }
      }
      if (added === 0) {
        set({ isProcessing: false });
        toastError(t('Не удалось добавить выбранные файлы'), t('Убедитесь, что это PDF-документы.'));
        return 0;
      }
      const saved = await mainDoc.save();
      const newBytes = new Uint8Array(saved);

      // Перезагружаем документ в pdfjs
      const pdfjsLib = await import('pdfjs-dist');
      pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
        'pdfjs-dist/build/pdf.worker.min.mjs',
        import.meta.url
      ).toString();
      const doc = await pdfjsLib.getDocument({ data: newBytes.slice() }).promise;
      const totalPages = doc.numPages;
      const pageOrder = Array.from({ length: totalPages }, (_, i) => i + 1);

      get().pushHistory(`${t("Добавление PDF")} (+${added} ${t("стр.")})`);
      const cur = get();
      usePdfEditorStore.setState({
        pdfFile: newBytes,
        pdfJsDoc: doc,
        totalPages,
        docVersion: cur.docVersion + 1,
        pageOrder,
        pageSelections: [],
        ocrResults: {},
        ocrDocVersion: -1,
        isProcessing: false,
      });
      // Прежний документ (pdfJsDoc, захваченный в начале) заменён — освобождаем прокси
      destroyPdfJsDoc(pdfJsDoc);
      // П.17: битмапы прежних байтов освобождаем сразу
      invalidatePageCache("primary");
      if (failed.length > 0) {
        toastInfo(
          `${t("Добавлено страниц:")} ${added}`,
          `${t("Не удалось добавить:")} ${failed.join(", ")}`
        );
      }
      return added;
    } catch (err) {
      console.error('appendPdfFiles error:', err);
      toastError(t('Ошибка при добавлении PDF'), String(err));
      set({ isProcessing: false });
      return 0;
    }
  },

  addDrawingStroke: (stroke) => {
    const labelByKind: Record<string, string> = {
      pen: t("Рисование пером"),
      lighten: t("Осветление"),
      darken: t("Затемнение"),
      smooth: t("Сглаживание"),
    };
    get().pushHistory(labelByKind[stroke.kind || "pen"] || t("Рисование пером"));
    set((s) => ({ drawingStrokes: [...s.drawingStrokes, stroke] }));
  },

  removeDrawingStroke: (id) => {
    get().pushHistory(t("Удаление штриха"));
    set((s) => ({
      drawingStrokes: s.drawingStrokes.filter((st) => st.id !== id),
    }));
  },

  clearDrawingStrokes: (source) => {
    get().pushHistory(t("Очистка рисования"));
    set((s) => ({
      drawingStrokes: s.drawingStrokes.filter((st) => st.source !== source),
    }));
  },

  addStickyNote: (note) => {
    get().pushHistory(t("Добавление заметки"));
    set((s) => ({ stickyNotes: [...s.stickyNotes, note] }));
  },

  updateStickyNote: (id, updates, opts) => {
    if (!opts?.silent) {
      get().pushHistory(t("Изменение заметки"), { key: opts?.key ?? `sticky-${id}` });
    }
    set((s) => ({
      stickyNotes: s.stickyNotes.map((n) => n.id === id ? { ...n, ...updates } : n),
    }));
  },

  removeStickyNote: (id) => {
    get().pushHistory(t("Удаление заметки"));
    set((s) => ({
      stickyNotes: s.stickyNotes.filter((n) => n.id !== id),
    }));
  },

  addMarkAnnotation: (mark) => {
    const label = mark.tool === "highlight" ? t("Выделение маркером") : mark.tool === "underline" ? t("Подчёркивание") : t("Зачёркивание");
    get().pushHistory(label);
    set((s) => ({ markAnnotations: [...s.markAnnotations, mark] }));
  },

  removeMarkAnnotation: (id) => {
    get().pushHistory(t("Удаление пометки"));
    set((s) => ({
      markAnnotations: s.markAnnotations.filter((m) => m.id !== id),
    }));
  },

  saveSignatureTemplate: (template) => {
    set((s) => ({ signatureTemplates: [...s.signatureTemplates, template] }));
    // П.14: блоб шаблона сохраняется в IndexedDB (без base64 в localStorage)
    const { imageData, ...meta } = template.fragment;
    let blob = getRegisteredBlob(imageData);
    if (!blob && imageData.startsWith("data:")) {
      try {
        blob = dataUrlToBlob(imageData);
        registerBlobUrl(blob);
      } catch {
        blob = undefined;
      }
    }
    if (blob) {
      void idbPutTemplate({ id: template.id, name: template.name, createdAt: template.createdAt, blob, meta });
    }
  },

  removeSignatureTemplate: (id) => {
    set((s) => ({
      signatureTemplates: s.signatureTemplates.filter((tpl) => tpl.id !== id),
    }));
    void idbDeleteTemplate(id);
  },

  setSearchQuery: (query) => set({
    searchQuery: query,
    searchMatches: [],
    flatSearchItems: [],
    searchCurrentMatchIndex: -1,
  }),

  setSearchMatches: (matches) => set({ searchMatches: matches }),

  setFlatSearchItems: (items) => set({
    flatSearchItems: items,
    searchCurrentMatchIndex: items.length > 0 ? 0 : -1,
  }),

  setSearchCurrentMatchIndex: (index) => set({ searchCurrentMatchIndex: index }),

  setOcrResults: (version, results) => set({ ocrDocVersion: version, ocrResults: results }),
}));
