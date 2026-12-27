'use client';

/**
 * Тулбар (ROADMAP п. 21/23/24/29/33).
 *
 * П.23 — группировка с разделителями: файл/история · поворот · инструменты ·
 * страницы · масштаб · поиск/экспорт.
 * П.24 — прогрессивное раскрытие — v2.1.1 (правка 5): кнопки «⋯ Ещё
 * инструменты» и «Команды» сняты с панели — все инструменты уже в меню
 * программы («Инструменты»), палитра команд осталась на Ctrl+K.
 * П.29 — в режиме «Просмотр» инструменты редактирования заблокированы.
 * П.33 — единый набор иконок Lucide 20×20 с одинаковой толщиной линии.
 * П.16 — точечные селекторы zustand вместо подписки на весь store.
 * v2.1.1 (правка 2): дополнительные инструменты (пипетка, кисти,
 * подчёркивание/зачёркивание) можно показать на панели галочками в меню.
 */

import React, { useRef, useState, useCallback, useEffect } from 'react';
import {
  Type, Pipette, ClipboardPaste, Save, FolderOpen, Undo2, Redo2, History, ZoomIn, ZoomOut,
  FileText, Copy, Trash2, FileOutput, CheckSquare, Square, Eraser,
  RotateCcw, RotateCw, BoxSelect, SunMedium, SlidersHorizontal, Pen,
  Highlighter, Underline, StickyNote, Search, Printer, FileDown,
  FileSpreadsheet, Signature, ChevronUp, ChevronDown, X,
  FileX2, Download, Upload, Layers, SearchX, Loader2,
  Sun, Moon, Droplets, FilePlus2, Strikethrough,
  Scan, Maximize, FilePenLine,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Tooltip, TooltipContent, TooltipProvider, TooltipTrigger,
} from '@/components/ui/tooltip';
import {
  Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { Separator } from '@/components/ui/separator';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Badge } from '@/components/ui/badge';
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter,
} from '@/components/ui/dialog';
import { usePdfEditorStore, FONT_GROUPS } from '@/lib/pdf-store';
import { convertAndOpenImages, convertImagesToPdfBytes } from '@/lib/image-to-pdf';
import { ocrPage } from '@/lib/ocr-client';
import { useToast } from '@/hooks/use-toast';
import { t, useLang } from '@/lib/i18n';
import { recordRecent } from '@/lib/recents';
import { useToolbarConfig } from '@/lib/toolbar-config';
import type {
  FlatSearchItem, SignatureTemplate, SearchMatch, TextLineItem, OcrWordItem, FragmentData,
} from '@/lib/pdf-store';

// ── Style System ──────────────────────────────────────────────────────

type ColorGroup = 'file' | 'rotate' | 'tool' | 'page' | 'zoom' | 'adjust' | 'draw' | 'export';

const GROUP_COLORS: Record<ColorGroup, {
  bg: string; hoverBg: string; text: string; activeBg: string; activeText: string;
}> = {
  // П.11 ROADMAP: ЕДИНЫЙ акцент — любое активное состояние фиолетовое,
  // фоновые тинты групп остаются для ориентации
  file:    { bg: 'bg-emerald-50/80', hoverBg: 'hover:bg-emerald-100', text: 'text-emerald-600', activeBg: 'bg-violet-500', activeText: 'text-white' },
  rotate:  { bg: 'bg-amber-50/80',   hoverBg: 'hover:bg-amber-100',   text: 'text-amber-600',   activeBg: 'bg-violet-500', activeText: 'text-white' },
  tool:    { bg: 'bg-violet-50/80',  hoverBg: 'hover:bg-violet-100',  text: 'text-violet-600',  activeBg: 'bg-violet-500',  activeText: 'text-white' },
  page:    { bg: 'bg-rose-50/80',    hoverBg: 'hover:bg-rose-100',    text: 'text-rose-600',    activeBg: 'bg-violet-500',  activeText: 'text-white' },
  zoom:    { bg: 'bg-slate-50/80',   hoverBg: 'hover:bg-slate-100',   text: 'text-slate-600',   activeBg: 'bg-violet-500',  activeText: 'text-white' },
  adjust:  { bg: 'bg-sky-50/80',    hoverBg: 'hover:bg-sky-100',    text: 'text-sky-600',    activeBg: 'bg-violet-500',    activeText: 'text-white' },
  draw:    { bg: 'bg-teal-50/80',    hoverBg: 'hover:bg-teal-100',    text: 'text-teal-600',    activeBg: 'bg-violet-500',    activeText: 'text-white' },
  export:  { bg: 'bg-indigo-50/80',  hoverBg: 'hover:bg-indigo-100',  text: 'text-indigo-600',  activeBg: 'bg-violet-500',  activeText: 'text-white' },
};

/** П.33: единая толщина линии иконок (Lucide по умолчанию 2 — здесь 1.75) */
const ICON_STROKE = 1.75;

// ── ToolButton ────────────────────────────────────────────────────────

interface ToolButtonProps {
  icon: React.ReactNode;
  label: string;
  active?: boolean;
  onClick?: () => void;
  disabled?: boolean;
  colorGroup?: ColorGroup;
  variant?: 'destructive' | 'warning';
  /** v2.1.1 (пдф.txt п.4): горячая клавиша — показывается в подсказке */
  kbd?: string;
}

function ToolButton({ icon, label, active, onClick, disabled, colorGroup = 'tool', variant, kbd }: ToolButtonProps) {
  const colors = GROUP_COLORS[colorGroup];

  let bgClass = colors.bg;
  let textClass = colors.text;

  if (variant === 'destructive') {
    bgClass = 'bg-red-50/80';
    textClass = 'text-red-500';
  } else if (variant === 'warning') {
    bgClass = 'bg-amber-50/80';
    textClass = 'text-amber-500';
  }

  if (active) {
    bgClass = colors.activeBg;
    textClass = colors.activeText;
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          onClick={onClick}
          aria-label={label}
          aria-pressed={active}
          // Подсказка — только кастомный Tooltip (двойная подсказка исправлена: title убран)
          className={[
            'inline-flex items-center justify-center w-9 h-9 rounded-lg',
            'ring-1 ring-black/[0.04] shadow-[0_1px_2px_rgba(0,0,0,0.04)]',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:ring-offset-1',
            bgClass,
            colors.hoverBg,
            textClass,
            'transition-all duration-150',
            'hover:scale-[1.02] hover:shadow-[0_2px_4px_rgba(0,0,0,0.08)]',
            'active:scale-95 active:shadow-[0_1px_2px_rgba(0,0,0,0.04)]',
            'disabled:opacity-30 disabled:cursor-not-allowed disabled:hover:scale-100 disabled:hover:shadow-[0_1px_2px_rgba(0,0,0,0.04)]',
          ].join(' ')}
        >
          {icon}
        </button>
      </TooltipTrigger>
      <TooltipContent
        side="bottom"
        className="ed-tooltip flex items-center gap-2"
      >
        <span>{label}</span>
        {kbd && <kbd>{kbd}</kbd>}
      </TooltipContent>
    </Tooltip>
  );
}

// ── ManualAdjustDialog (Яркость/Контраст — п.24 из меню «⋯») ──────────

function ManualAdjustDialog() {
  const currentPage = usePdfEditorStore((s) => s.currentPage);
  const setPageAdjustment = usePdfEditorStore((s) => s.setPageAdjustment);
  const clearPageAdjustment = usePdfEditorStore((s) => s.clearPageAdjustment);
  const [brightness, setBrightness] = useState(0);
  const [contrast, setContrast] = useState(0);
  const [open, setOpen] = useState(false);

  useLang();

  useEffect(() => {
    const onOpen = () => {
      const adj = usePdfEditorStore.getState().pageAdjustments[usePdfEditorStore.getState().currentPage];
      setBrightness(adj?.brightness ?? 0);
      setContrast(adj?.contrast ?? 0);
      setOpen(true);
    };
    window.addEventListener('pdf-manual-adjust', onOpen);
    return () => window.removeEventListener('pdf-manual-adjust', onOpen);
  }, []);

  const handleApply = () => {
    setPageAdjustment(currentPage, { brightness, contrast });
    setOpen(false);
  };

  const handleReset = () => {
    setBrightness(0);
    setContrast(0);
    clearPageAdjustment(currentPage);
  };

  const filterStr = `brightness(${(100 + brightness) / 100}) contrast(${(100 + contrast) / 100})`;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-w-sm" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{t('Яркость / Контраст')} — {t('Стр.')} {currentPage}</DialogTitle>
          <DialogDescription className="sr-only">{t('Предпросмотр')}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label className="text-xs text-slate-600">{t('Яркость')}</Label>
              <span className="text-xs text-slate-400">{brightness > 0 ? '+' : ''}{brightness}</span>
            </div>
            <input
              type="range"
              min={-100}
              max={100}
              step={1}
              value={brightness}
              onChange={(e) => setBrightness(Number(e.target.value))}
              className="w-full accent-sky-500"
              aria-label={t('Яркость')}
            />
          </div>
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label className="text-xs text-slate-600">{t('Контраст')}</Label>
              <span className="text-xs text-slate-400">{contrast > 0 ? '+' : ''}{contrast}</span>
            </div>
            <input
              type="range"
              min={-100}
              max={100}
              step={1}
              value={contrast}
              onChange={(e) => setContrast(Number(e.target.value))}
              className="w-full accent-sky-500"
              aria-label={t('Контраст')}
            />
          </div>
          <div className="space-y-1">
            <Label className="text-xs text-slate-500">{t('Предпросмотр')}</Label>
            <div
              className="h-8 rounded-md border border-slate-200 bg-gradient-to-r from-white via-slate-100 to-slate-300"
              style={{ filter: filterStr }}
            />
          </div>
        </div>
        <DialogFooter className="gap-2">
          <Button variant="ghost" onClick={handleReset} className="text-xs text-slate-400">
            {t('Сброс')}
          </Button>
          <Button variant="outline" onClick={() => setOpen(false)} className="text-xs">
            {t('Отмена')}
          </Button>
          <Button onClick={handleApply} className="text-xs bg-sky-500 hover:bg-sky-600">
            {t('Применить')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── SearchBar ────────────────────────────────────────────────────

type SearchStatus = "idle" | "searching" | "ocr" | "noresults" | "results";

function SearchBar() {
  useLang();
  const pdfJsDoc = usePdfEditorStore((s) => s.pdfJsDoc);
  const totalPages = usePdfEditorStore((s) => s.totalPages);
  const setCurrentPage = usePdfEditorStore((s) => s.setCurrentPage);
  const flatSearchItems = usePdfEditorStore((s) => s.flatSearchItems);
  const searchCurrentMatchIndex = usePdfEditorStore((s) => s.searchCurrentMatchIndex);
  const { toast } = useToast();

  const [open, setOpen] = useState(false);
  const [localQuery, setLocalQuery] = useState('');
  const [status, setStatus] = useState<SearchStatus>('idle');
  const [ocrLabel, setOcrLabel] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open && inputRef.current) {
      inputRef.current.focus();
    }
  }, [open]);

  // Ctrl+F открывает поиск (работает и в русской раскладке — клавиша «а»)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        (e.ctrlKey || e.metaKey) &&
        (e.key === 'f' || e.key === 'F' || e.key === 'а' || e.key === 'А')
      ) {
        e.preventDefault();
        setOpen(true);
      }
    };
    const onOpenEvent = () => setOpen(true);
    window.addEventListener('keydown', onKey);
    window.addEventListener('pdf-open-search', onOpenEvent);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pdf-open-search', onOpenEvent);
    };
  }, []);

  const handleSearch = useCallback(async () => {
    const st = usePdfEditorStore.getState();
    const q = localQuery.trim();
    if (!pdfJsDoc || !q) {
      st.setFlatSearchItems([]);
      st.setSearchMatches([]);
      st.setSearchCurrentMatchIndex(-1);
      setStatus('idle');
      return;
    }

    setStatus('searching');
    st.setSearchQuery(q);

    const query = q.toLowerCase();
    const allFlat: FlatSearchItem[] = [];
    const allMatches: SearchMatch[] = [];

    type RawItem = { str: string; x: number; y: number; width: number; height: number };

    // ── Этап 1: текстовый слой pdfjs (есть ли текст и где) ──────────
    const itemsByPage = new Map<number, RawItem[]>();
    const pagesWithoutText: number[] = [];

    for (let p = 1; p <= totalPages; p++) {
      try {
        const page = await pdfJsDoc.getPage(p);
        const textContent = await page.getTextContent();
        const items: RawItem[] = [];
        for (const raw of textContent.items as Array<Record<string, unknown>>) {
          const str = String(raw.str ?? '');
          if (!str.trim()) continue;
          const tr = raw.transform as number[] | undefined;
          items.push({
            str,
            x: tr?.[4] ?? 0,
            y: tr?.[5] ?? 0,
            width: Number(raw.width ?? 0),
            height: Number(raw.height ?? 12),
          });
        }
        if (items.length > 0) {
          itemsByPage.set(p, items);
        } else {
          pagesWithoutText.push(p);
        }
      } catch {
        // skip page errors
      }
    }

    // ── Этап 2: OCR для страниц-сканов (без текстового слоя) ────────
    // Результаты кэшируются в store (по docVersion) — повторный поиск мгновенен
    if (pagesWithoutText.length > 0) {
      const st2 = usePdfEditorStore.getState();
      const cached = st2.ocrDocVersion === st2.docVersion ? st2.ocrResults : {};
      const need = pagesWithoutText.filter((p) => !(p in cached));

      if (need.length > 0) {
        setStatus('ocr');
        const collected: Record<number, OcrWordItem[]> = { ...cached };
        let recognized = 0;
        for (let i = 0; i < need.length; i++) {
          const p = need[i];
          setOcrLabel(`OCR ${i + 1}/${need.length}…`);
          try {
            const words = await ocrPage(pdfJsDoc, p);
            collected[p] = words;
            if (words.length > 0) recognized++;
          } catch (err) {
            console.error('OCR error on page', p, err);
            collected[p] = []; // не повторяем неудачную страницу в этом документе
          }
        }
        const cur = usePdfEditorStore.getState();
        cur.setOcrResults(cur.docVersion, collected);
        setOcrLabel(null);
        setStatus('searching');
        if (recognized > 0) {
          toast({
            title: t('OCR: распознано страниц — {0}', [String(recognized)]),
            description: t('Текст скана теперь доступен для поиска'),
          });
        }
      }

      // Подключаем распознанный текст (из кэша или только что) к поиску
      const latest = usePdfEditorStore.getState();
      const ocr = latest.ocrDocVersion === latest.docVersion ? latest.ocrResults : {};
      for (const p of pagesWithoutText) {
        const words = ocr[p] ?? [];
        if (words.length > 0) {
          itemsByPage.set(
            p,
            words.map((w) => ({
              str: w.text,
              x: w.x,
              y: w.y,
              width: w.width,
              height: w.height,
            })),
          );
        }
      }
    }

    // ── Этап 3: сопоставление по строкам (текстовый слой + OCR) ────
    for (let p = 1; p <= totalPages; p++) {
      const items = itemsByPage.get(p);
      if (!items || items.length === 0) continue;

      // Группируем элементы в строки по координате Y — запрос,
      // разорванный между соседними фрагментами текста, теперь находится
      const lines = new Map<number, RawItem[]>();
      for (const it of items) {
        const key = Math.round(it.y / 2) * 2;
        if (!lines.has(key)) lines.set(key, []);
        lines.get(key)!.push(it);
      }

      const seen = new Set<string>();
      const pageItems: TextLineItem[] = [];

      for (const lineItems of lines.values()) {
        lineItems.sort((a, b) => a.x - b.x);
        // Склеиваем строку, запоминая диапазон символов каждого элемента
        let lineText = '';
        const spans: Array<{ start: number; end: number; item: RawItem }> = [];
        for (const it of lineItems) {
          const start = lineText.length;
          lineText += it.str;
          spans.push({ start, end: lineText.length, item: it });
          lineText += ' ';
        }
        const lower = lineText.toLowerCase();
        let from = 0;
        for (;;) {
          const idx = lower.indexOf(query, from);
          if (idx === -1) break;
          from = idx + Math.max(1, query.length);
          const qEnd = idx + query.length;
          for (const span of spans) {
            if (span.end <= idx || span.start >= qEnd) continue;
            const key = `${span.item.x}|${span.item.y}|${span.item.width}`;
            if (seen.has(key)) continue;
            seen.add(key);
            pageItems.push({
              pageIndex: p,
              text: span.item.str,
              x: span.item.x,
              y: span.item.y,
              width: span.item.width,
              height: span.item.height,
            });
            allFlat.push({
              pageIndex: p,
              itemIndex: allFlat.length,
              x: span.item.x,
              y: span.item.y,
              width: span.item.width,
              height: span.item.height,
              text: span.item.str,
            });
          }
        }
      }

      if (pageItems.length > 0) {
        allMatches.push({ pageIndex: p, items: pageItems });
      }
    }

    usePdfEditorStore.getState().setFlatSearchItems(allFlat);
    usePdfEditorStore.getState().setSearchMatches(allMatches);

    if (allFlat.length > 0) {
      usePdfEditorStore.getState().setSearchCurrentMatchIndex(0);
      setCurrentPage(allFlat[0].pageIndex);
      setStatus('results');
    } else {
      usePdfEditorStore.getState().setSearchCurrentMatchIndex(-1);
      setStatus('noresults');
      const docHasText = itemsByPage.size > 0;
      if (pagesWithoutText.length === totalPages && !docHasText) {
        // Документ — скан, но OCR не дал текста
        toast({
          variant: 'destructive',
          title: t('Нет совпадений'),
          description: t('Документ — скан без текстового слоя, и OCR не распознал текст. Попробуйте улучшить качество скана.'),
        });
      }
    }
  }, [pdfJsDoc, localQuery, totalPages, setCurrentPage, toast]);

  const goToNext = useCallback(() => {
    if (flatSearchItems.length === 0) return;
    const next = (searchCurrentMatchIndex + 1) % flatSearchItems.length;
    usePdfEditorStore.getState().setSearchCurrentMatchIndex(next);
    setCurrentPage(flatSearchItems[next].pageIndex);
  }, [flatSearchItems, searchCurrentMatchIndex, setCurrentPage]);

  const goToPrev = useCallback(() => {
    if (flatSearchItems.length === 0) return;
    const prev = (searchCurrentMatchIndex - 1 + flatSearchItems.length) % flatSearchItems.length;
    usePdfEditorStore.getState().setSearchCurrentMatchIndex(prev);
    setCurrentPage(flatSearchItems[prev].pageIndex);
  }, [flatSearchItems, searchCurrentMatchIndex, setCurrentPage]);

  const handleClose = () => {
    const st = usePdfEditorStore.getState();
    setOpen(false);
    setLocalQuery('');
    st.setFlatSearchItems([]);
    st.setSearchMatches([]);
    st.setSearchCurrentMatchIndex(-1);
    st.setSearchQuery('');
    setStatus('idle');
  };

  if (!open) {
    return (
      <ToolButton
        icon={<Search className="w-5 h-5" strokeWidth={ICON_STROKE} />}
        label={t('Поиск по документу (Ctrl+F)')}
        colorGroup="adjust"
        onClick={() => setOpen(true)}
      />
    );
  }

  return (
    <div className="flex items-center gap-1 bg-slate-50 rounded-lg px-2 py-1.5 ring-1 ring-black/[0.04]">
      <Input
        ref={inputRef}
        value={localQuery}
        onChange={(e) => setLocalQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') handleSearch();
          if (e.key === 'Escape') handleClose();
        }}
        placeholder={t('Поиск...')}
        aria-label={t('Поиск по документу (Ctrl+F)')}
        className="h-6 w-36 text-xs border-0 bg-transparent shadow-none focus-visible:ring-0 p-0"
      />
      <button
        type="button"
        onClick={handleSearch}
        className="p-0.5 rounded hover:bg-slate-200 text-slate-500 hover:text-slate-700 transition-colors"
        title={t('Искать (Enter)')}
        aria-label={t('Искать (Enter)')}
      >
        <Search className="w-3 h-3" />
      </button>
      <button
        type="button"
        onClick={goToPrev}
        disabled={flatSearchItems.length === 0}
        className="p-0.5 rounded hover:bg-slate-200 text-slate-500 hover:text-slate-700 transition-colors disabled:opacity-30"
        title={t('Предыдущее совпадение')}
        aria-label={t('Предыдущее совпадение')}
      >
        <ChevronUp className="w-3 h-3" />
      </button>
      <button
        type="button"
        onClick={goToNext}
        disabled={flatSearchItems.length === 0}
        className="p-0.5 rounded hover:bg-slate-200 text-slate-500 hover:text-slate-700 transition-colors disabled:opacity-30"
        title={t('Следующее совпадение')}
        aria-label={t('Следующее совпадение')}
      >
        <ChevronDown className="w-3 h-3" />
      </button>
      {status === 'results' && flatSearchItems.length > 0 && (
        <span className="text-[10px] font-medium text-emerald-600 whitespace-nowrap">
          {searchCurrentMatchIndex + 1}/{flatSearchItems.length}
        </span>
      )}
      {status === 'searching' && (
        <span className="text-[10px] text-slate-400 whitespace-nowrap">{t('Идёт поиск...')}</span>
      )}
      {status === 'ocr' && (
        <span className="inline-flex items-center gap-0.5 text-[10px] font-medium text-sky-600 whitespace-nowrap">
          <Loader2 className="w-3 h-3 animate-spin" />
          {ocrLabel ?? 'OCR...'}
        </span>
      )}
      {status === 'noresults' && (
        <span className="inline-flex items-center gap-0.5 text-[10px] font-medium text-rose-500 whitespace-nowrap">
          <SearchX className="w-3 h-3" />
          {t('Нет совпадений')}
        </span>
      )}
      <button
        type="button"
        onClick={handleClose}
        className="p-0.5 rounded hover:bg-slate-200 text-slate-400 hover:text-slate-600 transition-colors"
        title="Esc"
        aria-label="Esc"
      >
        <X className="w-3 h-3" />
      </button>
    </div>
  );
}

// ── SignatureTemplatesPopover ─────────────────────────────────────────

function SignatureTemplatesPopover() {
  useLang();
  const signatureTemplates = usePdfEditorStore((s) => s.signatureTemplates);
  const clipboardFragment = usePdfEditorStore((s) => s.clipboardFragment);
  const selectedFragment = usePdfEditorStore((s) => s.selectedFragment);
  const drawingStrokes = usePdfEditorStore((s) => s.drawingStrokes);
  const currentPage = usePdfEditorStore((s) => s.currentPage);
  const { toast } = useToast();

  const [open, setOpen] = useState(false);
  const [saveDialogOpen, setSaveDialogOpen] = useState(false);
  const [templateName, setTemplateName] = useState('');
  const [drawnPreview, setDrawnPreview] = useState<FragmentData | null>(null);
  // v2.1.5 (пдф.txt п.3): убирать белый фон при сохранении шаблона из документа
  const [removeWhiteBg, setRemoveWhiteBg] = useState(true);
  const importInputRef = useRef<HTMLInputElement>(null);

  // Открытие из палитры команд / меню
  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener('pdf-signatures-panel', onOpen);
    return () => window.removeEventListener('pdf-signatures-panel', onOpen);
  }, []);

  // Нарисованные пером штрихи на текущей странице — из них тоже можно собрать подпись
  const drawnStrokes = drawingStrokes.filter(
    (s) => s.source === 'primary' && s.pageIndex === currentPage && s.points.length >= 2
  );

  /** Собрать фрагмент подписи из нарисованных пером штрихов (bbox + рендер в PNG) */
  const buildDrawnFragment = async (): Promise<FragmentData | null> => {
    if (drawnStrokes.length === 0) return null;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const s of drawnStrokes) {
      for (const p of s.points) {
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
      }
    }
    const pad = 6;
    const w = maxX - minX + pad * 2;
    const h = maxY - minY + pad * 2;
    const quality = 4;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w * quality));
    canvas.height = Math.max(1, Math.round(h * quality));
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.scale(quality, quality);
    ctx.translate(pad - minX, pad - minY);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const s of drawnStrokes) {
      ctx.strokeStyle = s.color || '#111827';
      ctx.lineWidth = s.width;
      ctx.beginPath();
      s.points.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
      ctx.stroke();
    }
    // П.14: Blob + objectURL вместо base64
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/png')
    );
    const { registerBlobUrl } = await import('@/lib/fragment-store');
    const url = registerBlobUrl(blob);
    return {
      imageData: url,
      x: minX - pad,
      y: minY - pad,
      width: w,
      height: h,
      sourceFileName: 'Рисунок (перо)',
      sourcePageIndex: currentPage,
      sourcePageWidth: 595,
      sourcePageHeight: 842,
    };
  };

  // Что сохраняем: буфер → выделенный фрагмент → нарисованная пером подпись
  const fragmentToSave: FragmentData | null = clipboardFragment || selectedFragment || drawnPreview;

  const openSaveDialog = async () => {
    const st = usePdfEditorStore.getState();
    if (!st.clipboardFragment && st.selectedFragment) {
      // Фрагмент выделен, но не скопирован — копируем автоматически
      st.setClipboardFragment({ ...st.selectedFragment });
    }
    const cur = usePdfEditorStore.getState();
    if (!cur.clipboardFragment && !cur.selectedFragment) {
      // Попробуем собрать подпись из нарисованных пером штрихов
      const drawn = await buildDrawnFragment();
      if (!drawn) {
        toast({
          title: t('Нечего сохранять'),
          description: t('Выделите фрагмент (S) и скопируйте (Ctrl+C), или нарисуйте подпись пером (P), затем нажмите «Сохранить».'),
        });
        return;
      }
      setDrawnPreview(drawn);
    }
    setTemplateName(`${t('Подпись')} ${signatureTemplates.length + 1}`);
    setSaveDialogOpen(true);
  };

  const confirmSaveTemplate = async () => {
    const name = templateName.trim();
    if (!name) return;
    const frag = clipboardFragment || selectedFragment || drawnPreview;
    if (!frag) {
      toast({ title: t('Нечего сохранять'), description: t('Сначала выделите фрагмент или нарисуйте подпись пером.') });
      setSaveDialogOpen(false);
      return;
    }
    // v2.1.5 (пдф.txt п.3): у захваченного из документа фрагмента (НЕ нарисованного
    // пером — тот уже прозрачный PNG) почти-белые пиксели «бумаги» становятся
    // прозрачными — подпись ставится без белого прямоугольника вокруг.
    let toSave = frag;
    if (!drawnPreview && removeWhiteBg) {
      try {
        const { getRegisteredBlob, registerBlobUrl, removeWhiteBackground } = await import('@/lib/fragment-store');
        let blob = getRegisteredBlob(frag.imageData);
        if (!blob) {
          try {
            blob = await (await fetch(frag.imageData)).blob();
          } catch {
            blob = undefined;
          }
        }
        if (blob) {
          const cleaned = await removeWhiteBackground(blob);
          toSave = { ...frag, imageData: registerBlobUrl(cleaned) };
        }
      } catch (err) {
        // не смогли обработать — сохраняем как есть (с фоном)
        console.warn('Не удалось убрать белый фон:', err);
      }
    }
    usePdfEditorStore.getState().saveSignatureTemplate({
      id: `sig-${Date.now()}`,
      name,
      fragment: { ...toSave },
      createdAt: Date.now(),
    });
    toast({ title: t('Подпись сохранена'), description: `«${name}» — ${t('добавлена в шаблоны подписей.')}` });
    setSaveDialogOpen(false);
    setDrawnPreview(null);
  };

  const handlePasteTemplate = (template: SignatureTemplate) => {
    const st = usePdfEditorStore.getState();
    st.setClipboardFragment({ ...template.fragment });
    st.setActiveTool('paste');
  };

  const handleExport = async () => {
    // П.14: objectURL → dataURL для JSON-файла
    const { blobToDataUrl, getRegisteredBlob } = await import('@/lib/fragment-store');
    const out: Array<{ fragment: FragmentData; id: string; name: string; createdAt: number }> = [];
    for (const tpl of signatureTemplates) {
      const blob = getRegisteredBlob(tpl.fragment.imageData);
      const dataUrl = blob
        ? await blobToDataUrl(blob)
        : tpl.fragment.imageData;
      out.push({ ...tpl, fragment: { ...tpl.fragment, imageData: dataUrl } });
    }
    const data = JSON.stringify(out, null, 2);
    const blob = new Blob([data], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'pdf-signatures.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImport = () => {
    importInputRef.current?.click();
  };

  const onImportChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    // v2.1.5 (пдф.txt п.3): прямой импорт PNG/JPEG как шаблона подписи —
    // подпись из файла ставится без предварительного захвата из документа
    if (file.type.startsWith('image/')) {
      await importImageTemplate(file);
      e.target.value = '';
      return;
    }
    try {
      const parsed = JSON.parse(await file.text());
      if (!Array.isArray(parsed)) {
        toast({ variant: 'destructive', title: t('Неверный формат файла: ожидается массив') });
        return;
      }
      const { dataUrlToBlob, registerBlobUrl } = await import('@/lib/fragment-store');
      let count = 0;
      for (const item of parsed) {
        if (
          item &&
          typeof item.id === 'string' &&
          typeof item.name === 'string' &&
          item.fragment &&
          typeof item.fragment.imageData === 'string' &&
          typeof item.createdAt === 'number'
        ) {
          const dataUrl = item.fragment.imageData;
          const converted = dataUrl.startsWith('data:')
            ? { ...item.fragment, imageData: registerBlobUrl(dataUrlToBlob(dataUrl)) }
            : item;
          usePdfEditorStore.getState().saveSignatureTemplate(converted as SignatureTemplate);
          count++;
        }
      }
      if (count === 0) {
        toast({ variant: 'destructive', title: t('Не найдено валидных шаблонов подписей в файле') });
      } else {
        toast({ title: t('Импортировано шаблонов: {0}', [String(count)]) });
      }
    } catch {
      toast({ variant: 'destructive', title: t('Ошибка чтения файла: неверный формат JSON') });
    }
    // Reset input so same file can be re-imported
    e.target.value = '';
  };

  /** v2.1.5 (пдф.txt п.3): изображение → шаблон подписи.
   *  PNG с готовой прозрачностью сохраняется как есть; JPEG и непрозрачный
   *  PNG проходят удаление белого фона (почти-белые пиксели → прозрачные). */
  const importImageTemplate = async (file: File) => {
    try {
      const { registerBlobUrl, removeWhiteBackground, imageHasTransparency } = await import('@/lib/fragment-store');
      let blob: Blob = file;
      const alreadyTransparent = await imageHasTransparency(file);
      if (!alreadyTransparent) {
        try {
          blob = await removeWhiteBackground(file);
        } catch (err) {
          console.warn('Импорт подписи: белый фон не убран:', err);
        }
      }
      const url = registerBlobUrl(blob);
      const img = new Image();
      img.src = url;
      await new Promise<void>((res) => {
        img.onload = () => res();
        img.onerror = () => res();
      });
      const w = img.naturalWidth || 200;
      const h = img.naturalHeight || 80;
      const name = file.name.replace(/\.[^.]+$/, '') || t('Подпись');
      usePdfEditorStore.getState().saveSignatureTemplate({
        id: `sig-${Date.now()}`,
        name,
        createdAt: Date.now(),
        fragment: {
          imageData: url,
          x: 0,
          y: 0,
          width: w,
          height: h,
          sourceFileName: file.name,
          sourcePageIndex: 1,
          sourcePageWidth: w,
          sourcePageHeight: h,
        },
      });
      toast({ title: t('Шаблон подписи добавлен из изображения'), description: `«${name}»` });
    } catch (err) {
      toast({
        variant: 'destructive',
        title: t('Не удалось импортировать изображение'),
        description: String(err instanceof Error ? err.message : err),
      });
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          title={t('Шаблоны подписей')}
          aria-label={t('Шаблоны подписей')}
          className="inline-flex items-center justify-center w-9 h-9 rounded-lg ring-1 ring-black/[0.04] shadow-[0_1px_2px_rgba(0,0,0,0.04)] bg-violet-50/80 hover:bg-violet-100 text-violet-600 transition-all duration-150 hover:scale-[1.02] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:ring-offset-1"
        >
          <Signature className="w-5 h-5" strokeWidth={ICON_STROKE} />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-72 p-0" side="bottom">
        <div className="flex items-center justify-between px-3 py-2 border-b border-slate-100">
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium text-slate-700">{t('Шаблоны подписей')}</span>
            <Badge variant="secondary" className="text-[10px] px-1.5 py-0 h-4">
              {signatureTemplates.length}
            </Badge>
          </div>
          <button
            type="button"
            onClick={openSaveDialog}
            className={[
              'text-xs font-medium px-2 py-1 rounded-md transition-colors',
              fragmentToSave
                ? 'text-emerald-700 bg-emerald-50 hover:bg-emerald-100'
                : 'text-slate-500 hover:bg-slate-100',
            ].join(' ')}
          >
            {t('Сохранить')}
          </button>
        </div>
        <div className="max-h-64 overflow-y-auto">
          {signatureTemplates.length === 0 ? (
            <div className="px-3 py-6 text-center text-xs text-slate-400">
              {t('Нет сохранённых шаблонов.')}<br />
              {t('Выделите фрагмент, скопируйте (Ctrl+C)')}<br />
              {t('или нарисуйте подпись пером — и нажмите «Сохранить».')}
            </div>
          ) : (
            signatureTemplates.map((tpl) => (
              <div
                key={tpl.id}
                className="flex items-center gap-2 px-3 py-2 hover:bg-slate-50 border-b border-slate-50 last:border-0"
              >
                {tpl.fragment.imageData && (
                  <img
                    src={tpl.fragment.imageData}
                    alt={tpl.name}
                    className="w-10 h-6 object-contain rounded border border-slate-200 bg-white"
                  />
                )}
                <div className="flex-1 min-w-0">
                  <div className="text-xs font-medium text-slate-700 truncate">{tpl.name}</div>
                  <div className="text-[10px] text-slate-400">
                    {new Date(tpl.createdAt).toLocaleDateString('ru-RU')}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => handlePasteTemplate(tpl)}
                  className="p-1 rounded hover:bg-sky-50 text-sky-500 hover:text-sky-700 transition-colors"
                  title={t('Вставить')}
                  aria-label={`${t('Вставить')}: ${tpl.name}`}
                >
                  <ClipboardPaste className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  onClick={() => usePdfEditorStore.getState().removeSignatureTemplate(tpl.id)}
                  className="p-1 rounded hover:bg-red-50 text-red-400 hover:text-red-600 transition-colors"
                  title={t('Удалить')}
                  aria-label={`${t('Удалить')}: ${tpl.name}`}
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            ))
          )}
        </div>
        {/* Import / Export footer */}
        <div className="flex items-center gap-2 px-3 py-2 border-t border-slate-100">
          <button
            type="button"
            onClick={handleExport}
            disabled={signatureTemplates.length === 0}
            className="flex items-center gap-1 text-[11px] text-slate-500 hover:text-slate-700 disabled:opacity-30 transition-colors"
          >
            <Download className="w-3 h-3" />
            {t('Экспорт')}
          </button>
          <button
            type="button"
            onClick={handleImport}
            title={t('Импорт (JSON или PNG/JPEG)')}
            className="flex items-center gap-1 text-[11px] text-slate-500 hover:text-slate-700 transition-colors"
          >
            <Upload className="w-3 h-3" />
            {t('Импорт')}
          </button>
          <input
            ref={importInputRef}
            type="file"
            accept=".json,image/png,image/jpeg,image/webp"
            className="hidden"
            onChange={onImportChange}
          />
        </div>
      </PopoverContent>

      {/* Диалог сохранения шаблона подписи — вместо window.prompt, который не работает в Electron */}
      <Dialog
        open={saveDialogOpen}
        onOpenChange={(o) => {
          setSaveDialogOpen(o);
          if (!o) setDrawnPreview(null);
        }}
      >
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{t('Сохранить в шаблоны подписей')}</DialogTitle>
            <DialogDescription className="sr-only">
              {t('Введите название и подтвердите сохранение выделенного фрагмента в шаблоны подписей.')}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            {fragmentToSave?.imageData && (
              <div className="flex items-center justify-center rounded-lg border border-slate-200 bg-white p-3">
                <img
                  src={fragmentToSave.imageData}
                  alt={t('Предпросмотр')}
                  className="max-h-24 object-contain"
                />
              </div>
            )}
            {/* v2.1.5 (пдф.txt п.3): убрать белый фон у захваченного из документа
                фрагмента (нарисованная пером подпись уже прозрачная — галочка не нужна) */}
            {!drawnPreview && (
              <label className="flex items-start gap-2.5 rounded-lg border border-slate-200 bg-slate-50/60 p-2.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={removeWhiteBg}
                  onChange={(e) => setRemoveWhiteBg(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-violet-600"
                />
                <span>
                  <span className="block text-xs font-medium text-slate-700">
                    {t('Убрать белый фон')}
                  </span>
                  <span className="block text-[10px] text-slate-400">
                    {t('Белая бумага станет прозрачной')}
                  </span>
                </span>
              </label>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="signature-template-name" className="text-xs text-slate-500">
                {t('Название подписи')}
              </Label>
              <Input
                id="signature-template-name"
                autoFocus
                value={templateName}
                onChange={(e) => setTemplateName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void confirmSaveTemplate();
                  }
                }}
                placeholder={t('Например: Подпись директора')}
              />
            </div>
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setSaveDialogOpen(false)}>
              {t('Отмена')}
            </Button>
            <Button
              onClick={confirmSaveTemplate}
              disabled={!templateName.trim()}
              className="bg-emerald-600 hover:bg-emerald-700 text-white"
            >
              {t('Сохранить')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Popover>
  );
}

// ── HistoryPanel («Слои») ──────────────────────────────────────────────

function HistoryPanel() {
  useLang();
  const historyStack = usePdfEditorStore((s) => s.historyStack);
  const historyIndex = usePdfEditorStore((s) => s.historyIndex);
  const canUndo = usePdfEditorStore((s) => s.canUndo);
  const canRedo = usePdfEditorStore((s) => s.canRedo);
  const pdfFile = usePdfEditorStore((s) => s.pdfFile);
  const [popOpen, setPopOpen] = useState(false);

  // Открытие из палитры команд
  useEffect(() => {
    const onOpen = () => setPopOpen(true);
    window.addEventListener('pdf-history-panel', onOpen);
    return () => window.removeEventListener('pdf-history-panel', onOpen);
  }, []);

  const handleSaveLayers = () => {
    // Закрываем панель и открываем диалог «Сохранить как»:
    // все слои будут вшиты в PDF-документ
    setPopOpen(false);
    window.dispatchEvent(new CustomEvent('pdf-save'));
  };

  const st = usePdfEditorStore.getState;

  return (
    <Popover open={popOpen} onOpenChange={setPopOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          title={t('Слои изменений (история)')}
          aria-label={t('Слои изменений (история)')}
          className="relative inline-flex items-center justify-center w-9 h-9 rounded-lg ring-1 ring-black/[0.04] shadow-[0_1px_2px_rgba(0,0,0,0.04)] bg-emerald-50/80 hover:bg-emerald-100 text-emerald-600 transition-all duration-150 hover:scale-[1.02] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:ring-offset-1"
        >
          <History className="w-5 h-5" strokeWidth={ICON_STROKE} />
          {historyStack.length > 0 && (
            <span className="absolute -top-1 -right-1 h-3.5 min-w-3.5 px-0.5 rounded-full bg-emerald-500 text-white text-[8px] font-bold flex items-center justify-center">
              {historyStack.length}
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-80 p-0" side="bottom" align="start">
        <div className="flex items-center justify-between px-3 py-2 border-b border-slate-100">
          <div className="flex items-center gap-2">
            <Layers className="w-3.5 h-3.5 text-emerald-600" />
            <span className="text-sm font-medium text-slate-700">{t('Слои изменений')}</span>
          </div>
          <Badge variant="secondary" className="text-[10px] px-1.5 py-0 h-4">
            {historyIndex} / {historyStack.length}
          </Badge>
        </div>

        <div className="flex items-center gap-1.5 px-3 py-2 border-b border-slate-100">
          <Button
            size="sm"
            variant="outline"
            className="h-7 text-xs flex-1 gap-1"
            onClick={() => st().undo()}
            disabled={!canUndo}
          >
            <Undo2 className="w-3 h-3" /> {t('Отменить')}
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="h-7 text-xs flex-1 gap-1"
            onClick={() => st().redo()}
            disabled={!canRedo}
          >
            <Redo2 className="w-3 h-3" /> {t('Вернуть')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-7 text-xs text-slate-400 hover:text-rose-600"
            onClick={() => st().clearHistory()}
            disabled={historyStack.length === 0}
            title={t('Очистить историю')}
            aria-label={t('Очистить историю')}
          >
            <Trash2 className="w-3 h-3" />
          </Button>
        </div>

        {/* Сохранение: вшивает все слои в PDF через диалог «Сохранить как» */}
        <div className="px-3 py-2 border-b border-slate-100">
          <Button
            size="sm"
            className="w-full h-8 text-xs gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm"
            onClick={handleSaveLayers}
            disabled={!pdfFile}
          >
            <Save className="w-3.5 h-3.5" />
            {t('Сохранить итоговый PDF (вшить слои)')}
          </Button>
        </div>

        <div className="max-h-96 overflow-y-auto">
          {historyStack.length === 0 ? (
            <div className="px-3 py-6 text-center text-xs text-slate-400">
              {t('Пока нет слоёв изменений.')}<br />
              {t('Каждое действие (текст, рисунок, поворот, вставка)')}<br />
              {t('сохраняется здесь как отдельный слой.')}
            </div>
          ) : (
            <>
              <button
                type="button"
                onClick={() => st().jumpToHistory(0)}
                className={`w-full flex items-center gap-2 px-3 py-1.5 text-left border-b border-slate-50 transition-colors ${
                  historyIndex === 0 ? 'bg-emerald-50/80' : 'hover:bg-slate-50'
                }`}
              >
                <span className="h-1.5 w-1.5 rounded-full bg-slate-300 shrink-0" />
                <span className="text-xs text-slate-500">{t('Исходный документ')}</span>
              </button>
              {historyStack.map((entry, i) => {
                const isCurrent = i === historyIndex - 1;
                const isUndone = i >= historyIndex;
                return (
                  <button
                    key={entry.id}
                    type="button"
                    onClick={() => st().jumpToHistory(i + 1)}
                    className={`w-full flex items-center gap-2 px-3 py-1.5 text-left border-b border-slate-50 last:border-0 transition-colors ${
                      isCurrent ? 'bg-emerald-50/80' : 'hover:bg-slate-50'
                    } ${isUndone ? 'opacity-45' : ''}`}
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                        isCurrent ? 'bg-emerald-500' : isUndone ? 'bg-slate-200' : 'bg-slate-400'
                      }`}
                    />
                    <span className="flex-1 min-w-0">
                      <span className="block text-xs text-slate-700 truncate">{entry.label}</span>
                    </span>
                    <span className="text-[10px] text-slate-400 tabular-nums shrink-0">
                      {new Date(entry.time).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                    </span>
                    {isCurrent && (
                      <span className="text-[9px] font-semibold text-emerald-600 shrink-0">{t('СЕЙЧАС')}</span>
                    )}
                  </button>
                );
              })}
            </>
          )}
        </div>

        <div className="px-3 py-2 border-t border-slate-100">
          <p className="text-[10px] text-slate-400 leading-relaxed">
            {t('Клик по слою — вернуться к этому состоянию. «Сохранить» вшивает все слои в PDF.')}
          </p>
        </div>
      </PopoverContent>
    </Popover>
  );
}

// ── PenEraserSettings (настройки пера и ластика) ─────────────────────

function PenEraserSettings() {
  useLang();
  const penWidth = usePdfEditorStore((s) => s.penWidth);
  const eraserSize = usePdfEditorStore((s) => s.eraserSize);
  const currentTextColor = usePdfEditorStore((s) => s.currentTextColor);
  const [open, setOpen] = useState(false);

  // Открытие из палитры команд
  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener('pdf-pen-settings', onOpen);
    return () => window.removeEventListener('pdf-pen-settings', onOpen);
  }, []);

  const st = usePdfEditorStore.getState;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          title={t('Настройки пера и ластика')}
          aria-label={t('Настройки пера и ластика')}
          className="inline-flex items-center justify-center w-9 h-9 rounded-lg ring-1 ring-black/[0.04] shadow-[0_1px_2px_rgba(0,0,0,0.04)] bg-teal-50/80 hover:bg-teal-100 text-teal-600 transition-all duration-150 hover:scale-[1.02] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:ring-offset-1"
        >
          <SlidersHorizontal className="w-5 h-5" strokeWidth={ICON_STROKE} />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-60 p-3 space-y-4" side="bottom">
        <div>
          <div className="flex items-center justify-between mb-2">
            <Label className="text-xs text-slate-500 flex items-center gap-1.5">
              <Pen className="w-3 h-3" /> {t('Толщина пера')}
            </Label>
            <span className="text-[10px] font-mono text-slate-400">{penWidth.toFixed(1)}</span>
          </div>
          <input
            type="range"
            value={penWidth}
            min={0.5}
            max={20}
            step={0.5}
            onChange={(e) => st().setPenWidth(Number(e.target.value))}
            className="w-full accent-teal-500"
            aria-label={t('Толщина пера')}
          />
          <div className="mt-2 flex items-center gap-2">
            <Label className="text-[10px] text-slate-400">{t('Цвет пера')}</Label>
            <input
              type="color"
              value={currentTextColor}
              onChange={(e) => st().setTextColor(e.target.value)}
              className="w-7 h-7 rounded cursor-pointer border border-slate-200"
              aria-label={t('Цвет пера')}
            />
            <div className="flex-1 flex items-center justify-end gap-1">
              {[1, 2, 4, 8].map((w) => (
                <button
                  key={w}
                  type="button"
                  onClick={() => st().setPenWidth(w)}
                  className={[
                    'h-7 w-7 rounded-md flex items-center justify-center transition-colors',
                    penWidth === w ? 'bg-teal-100 ring-1 ring-teal-300' : 'hover:bg-slate-100',
                  ].join(' ')}
                  title={`${w} pt`}
                  aria-label={`${w} pt`}
                >
                  <span
                    className="rounded-full bg-slate-700"
                    style={{ width: Math.min(10, w + 2), height: Math.min(10, w + 2) }}
                  />
                </button>
              ))}
            </div>
          </div>
        </div>
        <Separator />
        <div>
          <div className="flex items-center justify-between mb-2">
            <Label className="text-xs text-slate-500 flex items-center gap-1.5">
              <Eraser className="w-3 h-3" /> {t('Размер ластика')}
            </Label>
            <span className="text-[10px] font-mono text-slate-400">{eraserSize}</span>
          </div>
          <input
            type="range"
            value={eraserSize}
            min={2}
            max={60}
            step={1}
            onChange={(e) => st().setEraserSize(Number(e.target.value))}
            className="w-full accent-teal-500"
            aria-label={t('Размер ластика')}
          />
          <div className="mt-2 flex items-center justify-end gap-1">
            {[6, 12, 25, 40].map((sz) => (
              <button
                key={sz}
                type="button"
                onClick={() => st().setEraserSize(sz)}
                className={[
                  'h-7 px-2 rounded-md text-[10px] font-medium transition-colors',
                  eraserSize === sz ? 'bg-teal-100 text-teal-700 ring-1 ring-teal-300' : 'text-slate-500 hover:bg-slate-100',
                ].join(' ')}
              >
                {sz}
              </button>
            ))}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

// ── v2.1.1 (правка 5): меню «⋯ Ещё инструменты» удалено с панели —
// все его пункты уже есть в меню программы «Инструменты»;
// дополнительные инструменты включаются галочками и появляются на панели.

// ── ZoomPresetsPopover (v2.1.0: масштаб до 500 %) ───────────────

export const ZOOM_PRESETS = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 4, 5];

export function ZoomPresetsPopover() {
  useLang();
  const [open, setOpen] = useState(false);
  const zoomLevel = usePdfEditorStore((s) => s.zoomLevel);
  const setZoomLevel = usePdfEditorStore((s) => s.setZoomLevel);
  const fitWidth = useCallback(() => window.dispatchEvent(new CustomEvent('pdf-fit-width')), []);
  const fitPage = useCallback(() => window.dispatchEvent(new CustomEvent('pdf-fit-page')), []);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={t('Масштаб')}
          title={t('Масштаб')}
          className="text-xs text-slate-500 w-12 text-center font-medium tabular-nums rounded-md py-1 hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 transition-colors"
        >
          {Math.round(zoomLevel * 100)}%
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-44 p-1.5" side="bottom" align="center">
        <div className="grid grid-cols-2 gap-1">
          {ZOOM_PRESETS.map((z) => (
            <button
              key={z}
              type="button"
              onClick={() => {
                setZoomLevel(z);
                setOpen(false);
              }}
              className={[
                'px-2 py-1 text-xs rounded-md transition-colors text-left',
                Math.abs(zoomLevel - z) < 0.001
                  ? 'bg-violet-50 text-violet-700 font-semibold'
                  : 'hover:bg-slate-100 text-slate-600',
              ].join(' ')}
            >
              {Math.round(z * 100)}%
            </button>
          ))}
        </div>
        <Separator className="my-1.5" />
        <button
          type="button"
          onClick={() => {
            fitWidth();
            setOpen(false);
          }}
          className="w-full flex items-center gap-2 px-2 py-1.5 text-xs rounded-md hover:bg-slate-100 text-slate-600 transition-colors"
        >
          <Scan className="w-3.5 h-3.5" /> {t('По ширине')}
        </button>
        <button
          type="button"
          onClick={() => {
            fitPage();
            setOpen(false);
          }}
          className="w-full flex items-center gap-2 px-2 py-1.5 text-xs rounded-md hover:bg-slate-100 text-slate-600 transition-colors"
        >
          <Maximize className="w-3.5 h-3.5" /> {t('Страница целиком')}
        </button>
      </PopoverContent>
    </Popover>
  );
}

// ── Main Toolbar ──────────────────────────────────────────────────────

export function Toolbar() {
  useLang();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const appendInputRef = useRef<HTMLInputElement>(null);
  const openImagesInputRef = useRef<HTMLInputElement>(null);
  const appendImagesInputRef = useRef<HTMLInputElement>(null);

  // П.16: точечные селекторы — компонент перерисовывается только
  // при изменении используемых срезов состояния
  const pdfFile = usePdfEditorStore((s) => s.pdfFile);
  const pageSelections = usePdfEditorStore((s) => s.pageSelections);
  const activeTool = usePdfEditorStore((s) => s.activeTool);
  const currentFont = usePdfEditorStore((s) => s.currentFont);
  const currentFontSize = usePdfEditorStore((s) => s.currentFontSize);
  const currentTextColor = usePdfEditorStore((s) => s.currentTextColor);
  const selectedFragment = usePdfEditorStore((s) => s.selectedFragment);
  const zoomLevel = usePdfEditorStore((s) => s.zoomLevel);
  const canUndo = usePdfEditorStore((s) => s.canUndo);
  const canRedo = usePdfEditorStore((s) => s.canRedo);
  const totalPages = usePdfEditorStore((s) => s.totalPages);
  const uiMode = usePdfEditorStore((s) => s.uiMode);
  // v2.1.0: какие инструменты пользователь включил для панели (Инструменты → Панель инструментов)
  const toolbarCfg = useToolbarConfig((s) => s.visible);
  const cfg = (id: string) => toolbarCfg[id] ?? true;
  // SSR-безопасно: выбор пользователя подгружается ПОСЛЕ монтирования
  useEffect(() => {
    useToolbarConfig.getState().hydrate();
  }, []);

  const editLocked = uiMode !== 'edit';
  const allSelected = pageSelections.length === totalPages && totalPages > 0;

  const { toast } = useToast();

  const dispatch = (name: string, detail?: unknown) =>
    window.dispatchEvent(new CustomEvent(name, { detail }));

  // ── File open handler (PDF или изображения JPEG/PNG/WebP → PDF)
  const openImagesAsPdf = (images: File[]) => {
    convertAndOpenImages(images)
      .then((res) => {
        toast({
          title: res.appended
            ? t('Изображения добавлены в документ')
            : t('Изображения преобразованы в PDF'),
          description: res.appended
            ? t('Страницы с {0}-й · слой истории создан — отменить через Ctrl+Z', [String(res.firstPage)])
            : `${t('Создан новый PDF:')} ${res.pageCount} ${res.pageCount === 1 ? t('страница') : t('стр.')}`,
        });
      })
      .catch((err) => {
        toast({
          variant: 'destructive',
          title: t('Не удалось преобразовать изображения'),
          description: String(err?.message || err),
        });
      });
  };

  const handleFileOpen = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (!files.length) return;
    const images = files.filter((f) => f.type.startsWith('image/'));
    if (images.length > 0) {
      openImagesAsPdf(images);
      return;
    }
    const pdfs = files.filter(
      (f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name)
    );
    if (pdfs.length === 0) return;
    // v2.1.0: каждый PDF открывается в СВОЕЙ вкладке (вместо принудительной склейки).
    // Склейка осталась отдельной командой «Добавить PDF» (Ctrl+Shift+O).
    recordRecents(pdfs);
    const st = usePdfEditorStore.getState();
    if (st.pdfFile) {
      // Документ открыт → каждый выбранный PDF в новую вкладку
      (async () => {
        for (const pdf of pdfs) {
          const buffer = await pdf.arrayBuffer();
          await usePdfEditorStore.getState().openDocumentInTab(buffer, pdf.name);
        }
        toast({
          title: pdfs.length === 1 ? t('Документ открыт в новой вкладке') : t('Открыто вкладок: {0}', [String(pdfs.length)]),
        });
      })();
      return;
    }
    // Документ не открыт → все выбранные PDF приклеиваем в текущую вкладку (прежнее поведение)
    const reader = new FileReader();
    reader.onload = async (ev) => {
      const buffer = ev.target?.result as ArrayBuffer;
      await usePdfEditorStore.getState().loadPdf(buffer, pdfs[0].name);
      if (pdfs.length > 1) {
        const added = await usePdfEditorStore.getState().appendPdfFiles(pdfs.slice(1));
        if (added > 0) {
          toast({
            title: t('Документы объединены'),
            description: `${t('Добавлено страниц:')} +${added} · ${t('сохранить всё вместе — Ctrl+S')}`,
          });
        }
      }
    };
    reader.readAsArrayBuffer(pdfs[0]);
  };

  /**
   * Записать файлы в «Недавние».
   * v2.1.1 (правка 1): в Electron ≥ 32 свойство File.path удалено — путь
   * получаем через webUtils.getPathForFile (preload), иначе «Показать в
   * папке» и «Отправить по почте» не знают, откуда открыт документ.
   */
  const recordRecents = (files: File[]) => {
    const api = (window as unknown as {
      electronAPI?: { getPathForFile?: (file: File) => string | null };
    }).electronAPI;
    for (const f of files) {
      let path: string | null = null;
      try {
        path = api?.getPathForFile?.(f) || (f as File & { path?: string }).path || null;
      } catch {
        path = null;
      }
      recordRecent(f.name, path);
    }
  };

  // ── «Открыть изображения…» (JPEG / PNG → PDF в новой вкладке) и
  //    «Добавить изображения как страницы» (в конец текущего документа)
  const handleOpenImagesChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []).filter((f) => f.type.startsWith('image/'));
    e.target.value = '';
    if (!files.length) return;
    try {
      const st = usePdfEditorStore.getState();
      if (!st.pdfFile) {
        // Нет документа — старое поведение: новый PDF из изображений в текущей вкладке
        await convertAndOpenImages(files);
        return;
      }
      const { bytes, fileName } = await convertImagesToPdfBytes(files);
      await usePdfEditorStore
        .getState()
        .openDocumentInTab(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, fileName);
      toast({ title: t('Изображения преобразованы в PDF — новая вкладка') });
    } catch (err) {
      toast({
        variant: 'destructive',
        title: t('Не удалось преобразовать изображения'),
        description: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleAppendImagesChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []).filter((f) => f.type.startsWith('image/'));
    e.target.value = '';
    if (!files.length) return;
    openImagesAsPdf(files);
  };

  // ── «Добавить PDF» (склейка с текущим документом) — кнопка и событие из меню Electron
  const openAppendDialog = useCallback(() => {
    const st = usePdfEditorStore.getState();
    if (!st.pdfFile) {
      fileInputRef.current?.click();
      return;
    }
    appendInputRef.current?.click();
  }, []);

  useEffect(() => {
    const onAppend = (e?: Event) => {
      e?.preventDefault?.();
      openAppendDialog();
    };
    const onOpenDialog = () => fileInputRef.current?.click();
    // v2.1.0: «Открыть изображения…» → новая вкладка; «Добавить изображения» → в конец документа
    const onOpenImages = () => openImagesInputRef.current?.click();
    const onAppendImages = () => {
      if (usePdfEditorStore.getState().pdfFile) appendImagesInputRef.current?.click();
      else openImagesInputRef.current?.click();
    };
    window.addEventListener('pdf-append', onAppend);
    window.addEventListener('pdf-open-dialog', onOpenDialog);
    window.addEventListener('pdf-open-images-dialog', onOpenImages);
    window.addEventListener('pdf-append-images-dialog', onAppendImages);
    return () => {
      window.removeEventListener('pdf-append', onAppend);
      window.removeEventListener('pdf-open-dialog', onOpenDialog);
      window.removeEventListener('pdf-open-images-dialog', onOpenImages);
      window.removeEventListener('pdf-append-images-dialog', onAppendImages);
    };
  }, [openAppendDialog]);

  const handleAppendChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []).filter(
      (f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name)
    );
    e.target.value = '';
    if (files.length === 0) return;
    usePdfEditorStore
      .getState()
      .appendPdfFiles(files)
      .then((added) => {
        if (added > 0) {
          toast({
            title: t('PDF добавлены в документ'),
            description: `${t('Склеено страниц:')} +${added} · ${t('сохранить всё вместе — Ctrl+S')}`,
          });
        }
      });
  };

  // ── Тонкий поворот (±1°) — события из меню «⋯» и палитры
  // v2.1.6 (пдф.txt п.1): без блокирующего confirm() — на Linux/Electron
  // нативный диалог мог показаться позади окна, и казалось, что поворот
  // «не работает». Теперь поворот применяется СРАЗУ, а предупреждение
  // о растровом преобразовании показывается неблокирующим toast'ом
  // (всегда можно отменить Ctrl+Z).
  useEffect(() => {
    const onFineRotate = (e: Event) => {
      const deg = (e as CustomEvent).detail?.deg || 0;
      const st = usePdfEditorStore.getState();
      const currentRot = st.pageRotations[st.currentPage] || 0;
      const newRot = ((currentRot + deg) % 360 + 360) % 360;
      st.rotatePage(deg);
      if (newRot % 90 !== 0) {
        toast({
          title: t('Страница повёрнута на {0}° (итого {1}°)', [String(deg), String(newRot)]),
          description: t('При сохранении страница станет изображением. Отменить — Ctrl+Z.'),
        });
      }
    };
    const onDeleteSelected = () => {
      const st = usePdfEditorStore.getState();
      if (st.pageSelections.length === 0) return;
      const confirmed = confirm(`${t('Удаление страниц')} (${st.pageSelections.length})?`);
      if (!confirmed) return;
      st.deletePages(st.pageSelections);
    };
    const onExtractSelected = () => {
      const st = usePdfEditorStore.getState();
      if (st.pageSelections.length === 0) return;
      st.extractPages(st.pageSelections);
    };
    window.addEventListener('pdf-fine-rotate', onFineRotate);
    window.addEventListener('pdf-delete-selected-pages', onDeleteSelected);
    window.addEventListener('pdf-extract-selected-pages', onExtractSelected);
    return () => {
      window.removeEventListener('pdf-fine-rotate', onFineRotate);
      window.removeEventListener('pdf-delete-selected-pages', onDeleteSelected);
      window.removeEventListener('pdf-extract-selected-pages', onExtractSelected);
    };
  }, []);

  // ── «Второй документ» заменён вкладками (v2.1.0): событие открывает новый файл в новой вкладке
  useEffect(() => {
    const onOpenSecondary = () => fileInputRef.current?.click();
    window.addEventListener('pdf-open-secondary', onOpenSecondary);
    return () => window.removeEventListener('pdf-open-secondary', onOpenSecondary);
  }, []);

  const st = usePdfEditorStore.getState;

  return (
    <TooltipProvider delayDuration={300}>
      <div className="border-b border-slate-200/80 bg-slate-50/95 backdrop-blur-sm">
        <div
          className="pdf-toolbar-row flex items-center gap-0.5 px-2 py-1.5 flex-wrap"
          onKeyDown={(e) => {
            // П.37: навигация стрелками по кнопкам тулбара
            if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
            const target = e.target as HTMLElement;
            const container = target.closest('.pdf-toolbar-row') as HTMLElement | null;
            if (!container) return;
            const buttons = Array.from(
              container.querySelectorAll<HTMLElement>('button:not([disabled]), [role="button"]:not([disabled])')
            ).filter((b) => b.offsetParent !== null);
            const idx = buttons.indexOf(target);
            if (idx === -1) return;
            e.preventDefault();
            const next = e.key === 'ArrowRight'
              ? buttons[(idx + 1) % buttons.length]
              : buttons[(idx - 1 + buttons.length) % buttons.length];
            next?.focus();
          }}
        >
          {/* ── Группа 1: Файл и история (п.23) ─────────────────── */}
          {cfg('open') && (
            <ToolButton
              icon={<FolderOpen className="w-5 h-5" strokeWidth={ICON_STROKE} />}
              label={t('Открыть PDF или изображение (JPEG / PNG → PDF). Откроется в новой вкладке')}
              colorGroup="file"
              onClick={() => fileInputRef.current?.click()}
            />
          )}
          {cfg('append') && (
            <ToolButton
              icon={<FilePlus2 className="w-5 h-5" strokeWidth={ICON_STROKE} />}
              label={t('Добавить PDF — приклеить в конец текущего документа (Ctrl+Shift+O)')}
              colorGroup="file"
              onClick={openAppendDialog}
            />
          )}
          {cfg('undo') && (
            <ToolButton
              icon={<Undo2 className="w-5 h-5" strokeWidth={ICON_STROKE} />}
              label={t('Отменить — последний слой (Ctrl+Z)')}
              colorGroup="file"
              onClick={() => st().undo()}
              disabled={!canUndo}
            />
          )}
          {cfg('redo') && (
            <ToolButton
              icon={<Redo2 className="w-5 h-5" strokeWidth={ICON_STROKE} />}
              label={t('Вернуть отменённое (Ctrl+Y)')}
              colorGroup="file"
              onClick={() => st().redo()}
              disabled={!canRedo}
            />
          )}
          {cfg('history') && <HistoryPanel />}
          {cfg('save') && (
            <ToolButton
              icon={<Save className="w-5 h-5" strokeWidth={ICON_STROKE} />}
              label={t('Сохранить — вшить все слои в PDF (Ctrl+S)')}
              colorGroup="file"
              onClick={() => dispatch('pdf-save')}
              disabled={!pdfFile}
            />
          )}
          <ToolButton
            icon={<FileX2 className="w-5 h-5" strokeWidth={ICON_STROKE} />}
            label={t('Закрыть документ — очистить окно, чтобы открыть другой файл (Ctrl+W)')}
            colorGroup="file"
            variant="destructive"
            onClick={() => dispatch('pdf-close-document')}
            disabled={!pdfFile}
          />

          <Separator orientation="vertical" className="h-7 mx-1" />

          {/* ── Группа 2: Поворот ────────────────────────────────── */}
          {cfg('rotate') && (
            <>
              <ToolButton
                icon={<RotateCcw className="w-5 h-5" strokeWidth={ICON_STROKE} />}
                label="−90°"
                colorGroup="rotate"
                onClick={() => st().rotatePage(-90)}
                disabled={!pdfFile}
              />
              <ToolButton
                icon={<RotateCw className="w-5 h-5" strokeWidth={ICON_STROKE} />}
                label="+90°"
                colorGroup="rotate"
                onClick={() => st().rotatePage(90)}
                disabled={!pdfFile}
              />
            </>
          )}

          <Separator orientation="vertical" className="h-7 mx-1" />

          {/* ── Группа 3: Инструменты ────────────────────────────── */}
          {cfg('text') && (
            <ToolButton
              icon={<Type className="w-5 h-5" strokeWidth={ICON_STROKE} />}
              label={t('Текст (T)')}
              kbd="T"
              colorGroup="tool"
              active={activeTool === 'text'}
              onClick={() => setActiveToolSafe('text')}
              disabled={editLocked || !pdfFile}
            />
          )}
          {/* П.1/п.2 ROADMAP: нативная правка ИСХОДНОГО текста PDF —
              замена/перемещение/удаление с пересборкой content stream.
              Кнопка всегда видима (cfg по умолчанию true для новых id). */}
          {cfg('native-text') && (
            <ToolButton
              icon={<FilePenLine className="w-5 h-5" strokeWidth={ICON_STROKE} />}
              label={t('Правка текста (нативно)')}
              colorGroup="tool"
              active={activeTool === 'native-text'}
              onClick={() => setActiveToolSafe('native-text')}
              disabled={editLocked || !pdfFile}
            />
          )}
          {cfg('select') && (
            <ToolButton
              icon={<BoxSelect className="w-5 h-5" strokeWidth={ICON_STROKE} />}
              label={t('Выделить фрагмент (S)')}
              kbd="S"
              colorGroup="tool"
              active={activeTool === 'crop'}
              onClick={() => setActiveToolSafe('crop')}
              disabled={editLocked || !pdfFile}
            />
          )}
          {cfg('pen') && (
            <ToolButton
              icon={<Pen className="w-5 h-5" strokeWidth={ICON_STROKE} />}
              label={t('Перо (P)')}
              kbd="P"
              colorGroup="tool"
              active={activeTool === 'pen'}
              onClick={() => setActiveToolSafe('pen')}
              disabled={editLocked || !pdfFile}
            />
          )}
          {/* Настройки пера и ластика — рядом с пером и ластиком */}
          {cfg('pen-settings') && <PenEraserSettings />}
          {cfg('eraser') && (
            <ToolButton
              icon={<Eraser className="w-5 h-5" strokeWidth={ICON_STROKE} />}
              label={t('Ластик (E)')}
              kbd="E"
              colorGroup="tool"
              active={activeTool === 'eraser'}
              onClick={() => setActiveToolSafe('eraser')}
              disabled={editLocked || !pdfFile}
            />
          )}
          {cfg('paste') && (
            <ToolButton
              icon={<ClipboardPaste className="w-5 h-5" strokeWidth={ICON_STROKE} />}
              label={t('Вставить (V)')}
              kbd="V"
              colorGroup="tool"
              active={activeTool === 'paste'}
              onClick={() => setActiveToolSafe('paste')}
              disabled={editLocked}
            />
          )}
          {cfg('copy') && (
            <ToolButton
              icon={<Copy className="w-5 h-5" strokeWidth={ICON_STROKE} />}
              label={t('Копировать (Ctrl+C)')}
              colorGroup="tool"
              onClick={() => st().copyFragment()}
              disabled={!selectedFragment}
            />
          )}
          {cfg('highlight') && (
            <ToolButton
              icon={<Highlighter className="w-5 h-5" strokeWidth={ICON_STROKE} />}
              label={t('Выделение (H)')}
              kbd="H"
              colorGroup="tool"
              active={activeTool === 'highlight'}
              onClick={() => setActiveToolSafe('highlight')}
              disabled={editLocked || !pdfFile}
            />
          )}

          {/* ── v2.1.1 (правка 2): дополнительные инструменты —
              показываются на панели, если отмечены галочкой в меню
              «Инструменты → Дополнительные инструменты» ── */}
          {cfg('eyedropper') && (
            <ToolButton
              icon={<Pipette className="w-5 h-5" strokeWidth={ICON_STROKE} />}
              label={t('Пипетка (I)')}
              kbd="I"
              colorGroup="tool"
              active={activeTool === 'eyedropper'}
              onClick={() => setActiveToolSafe('eyedropper')}
              disabled={editLocked || !pdfFile}
            />
          )}
          {cfg('lighten') && (
            <ToolButton
              icon={<Sun className="w-5 h-5" strokeWidth={ICON_STROKE} />}
              label={t('Осветление (кисть)')}
              kbd="L"
              colorGroup="tool"
              active={activeTool === 'lighten'}
              onClick={() => setActiveToolSafe('lighten')}
              disabled={editLocked || !pdfFile}
            />
          )}
          {cfg('darken') && (
            <ToolButton
              icon={<Moon className="w-5 h-5" strokeWidth={ICON_STROKE} />}
              label={t('Затемнение (кисть)')}
              kbd="D"
              colorGroup="tool"
              active={activeTool === 'darken'}
              onClick={() => setActiveToolSafe('darken')}
              disabled={editLocked || !pdfFile}
            />
          )}
          {cfg('smooth') && (
            <ToolButton
              icon={<Droplets className="w-5 h-5" strokeWidth={ICON_STROKE} />}
              label={t('Сглаживание (кисть)')}
              kbd="B"
              colorGroup="tool"
              active={activeTool === 'smooth'}
              onClick={() => setActiveToolSafe('smooth')}
              disabled={editLocked || !pdfFile}
            />
          )}
          {cfg('underline') && (
            <ToolButton
              icon={<Underline className="w-5 h-5" strokeWidth={ICON_STROKE} />}
              label={t('Подчёркивание')}
              kbd="U"
              colorGroup="tool"
              active={activeTool === 'underline'}
              onClick={() => setActiveToolSafe('underline')}
              disabled={editLocked || !pdfFile}
            />
          )}
          {cfg('strikethrough') && (
            <ToolButton
              icon={<Strikethrough className="w-5 h-5" strokeWidth={ICON_STROKE} />}
              label={t('Зачёркивание')}
              kbd="K"
              colorGroup="tool"
              active={activeTool === 'strikethrough'}
              onClick={() => setActiveToolSafe('strikethrough')}
              disabled={editLocked || !pdfFile}
            />
          )}
          {cfg('sticky') && (
            <ToolButton
              icon={<StickyNote className="w-5 h-5" strokeWidth={ICON_STROKE} />}
              label={t('Заметка (N)')}
              kbd="N"
              colorGroup="tool"
              active={activeTool === 'sticky'}
              onClick={() => setActiveToolSafe('sticky')}
              disabled={editLocked || !pdfFile}
            />
          )}
          {cfg('signature') && <SignatureTemplatesPopover />}

          <Separator orientation="vertical" className="h-7 mx-1" />

          {/* ── Группа 4: Страницы ────────────────────────────────── */}
          {cfg('pages') && (
            <>
              <ToolButton
                icon={allSelected ? <CheckSquare className="w-5 h-5" strokeWidth={ICON_STROKE} /> : <Square className="w-5 h-5" strokeWidth={ICON_STROKE} />}
                label={allSelected ? t('Снять выделение') : t('Выделить все')}
                colorGroup="page"
                active={allSelected}
                onClick={() => {
                  if (allSelected) st().clearPageSelections();
                  else st().selectAllPages();
                }}
                disabled={!pdfFile}
              />
              <ToolButton
                icon={<Trash2 className="w-5 h-5" strokeWidth={ICON_STROKE} />}
                label={t('Удалить страницы')}
                colorGroup="page"
                variant="destructive"
                onClick={() => dispatch('pdf-delete-selected-pages')}
                disabled={pageSelections.length === 0}
              />
              <ToolButton
                icon={<FileOutput className="w-5 h-5" strokeWidth={ICON_STROKE} />}
                label={t('Извлечь страницы')}
                colorGroup="page"
                onClick={() => dispatch('pdf-extract-selected-pages')}
                disabled={pageSelections.length === 0}
              />
            </>
          )}

          <Separator orientation="vertical" className="h-7 mx-1" />

          {/* ── Группа 5: Текст и шрифты ─────────────────────────── */}
          {cfg('fonts') && (
            <>
              <Select value={currentFont} onValueChange={(f) => st().setFont(f)}>
                <SelectTrigger
                  title={currentFont}
                  className="h-8 w-[150px] text-xs border-slate-200 bg-slate-50/50 rounded-lg"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="max-h-72">
                  {/* v2.1.1 (пдф.txt п.3): популярные шрифты Windows и Linux/РЕД ОС — сгруппированы */}
                  {FONT_GROUPS.map((group) => (
                    <SelectGroup key={group.label}>
                      <SelectLabel className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">{group.label}</SelectLabel>
                      {group.items.map((f) => (
                        <SelectItem key={f} value={f} className="text-xs" style={{ fontFamily: `'${f}', var(--font-sans)` }}>
                          {f}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  ))}
                </SelectContent>
              </Select>

              <Popover>
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    className="inline-flex items-center justify-center w-8 h-8 rounded-lg ring-1 ring-black/[0.04] shadow-[0_1px_2px_rgba(0,0,0,0.04)] transition-all hover:scale-[1.02] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:ring-offset-1"
                    title={t('Цвет текста')}
                    aria-label={t('Цвет текста')}
                  >
                    <div
                      className="w-4 h-4 rounded border border-slate-200"
                      style={{ backgroundColor: currentTextColor }}
                    />
                  </button>
                </PopoverTrigger>
                <PopoverContent className="w-48 p-3" side="bottom">
                  <Label className="text-xs text-slate-500 mb-2 block">{t('Цвет текста')}</Label>
                  <div className="flex items-center gap-2">
                    <input
                      type="color"
                      value={currentTextColor}
                      onChange={(e) => st().setTextColor(e.target.value)}
                      className="w-8 h-8 rounded cursor-pointer border-0"
                      aria-label={t('Цвет текста')}
                    />
                    <Input
                      value={currentTextColor}
                      onChange={(e) => st().setTextColor(e.target.value)}
                      className="h-7 text-xs font-mono"
                      aria-label={t('Цвет текста')}
                    />
                  </div>
                </PopoverContent>
              </Popover>

              <Popover>
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    title={t('Размер шрифта')}
                    aria-label={t('Размер шрифта')}
                    className={[
                      'inline-flex items-center justify-center h-8 px-2 rounded-lg',
                      'ring-1 ring-black/[0.04] shadow-[0_1px_2px_rgba(0,0,0,0.04)]',
                      'bg-slate-50/50 hover:bg-slate-100 text-slate-600',
                      'transition-all hover:scale-[1.02] text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:ring-offset-1',
                    ].join(' ')}
                  >
                    {currentFontSize}pt
                  </button>
                </PopoverTrigger>
                <PopoverContent className="w-48 p-3" side="bottom">
                  <Label className="text-xs text-slate-500 mb-2 block">{t('Размер шрифта')}</Label>
                  <Input
                    type="number"
                    min={6}
                    max={72}
                    value={currentFontSize}
                    onChange={(e) => {
                      const v = parseInt(e.target.value);
                      if (!isNaN(v) && v >= 6 && v <= 72) st().setFontSize(v);
                    }}
                    className="h-7 text-xs"
                    aria-label={t('Размер шрифта')}
                  />
                  <div className="flex gap-1 mt-2">
                    {[10, 12, 14, 16, 18, 20, 24, 28, 32].map((sz) => (
                      <button
                        key={sz}
                        type="button"
                        onClick={() => st().setFontSize(sz)}
                        className={[
                          'flex-1 py-1 text-[10px] rounded transition-colors',
                          currentFontSize === sz
                            ? 'bg-slate-700 text-white'
                            : 'bg-slate-100 text-slate-600 hover:bg-slate-200',
                        ].join(' ')}
                        aria-label={`${t('Размер шрифта')} ${sz}`}
                      >
                        {sz}
                      </button>
                    ))}
                  </div>
                </PopoverContent>
              </Popover>
            </>
          )}

          <Separator orientation="vertical" className="h-7 mx-1" />

          {/* ── Группа 6: Масштаб ─────────────────────────────────── */}
          <ToolButton
            icon={<ZoomOut className="w-5 h-5" strokeWidth={ICON_STROKE} />}
            label={t('Уменьшить')}
            colorGroup="zoom"
            onClick={() => st().setZoomLevel(zoomLevel - 0.15)}
          />
          <ZoomPresetsPopover />
          <ToolButton
            icon={<ZoomIn className="w-5 h-5" strokeWidth={ICON_STROKE} />}
            label={t('Увеличить')}
            colorGroup="zoom"
            onClick={() => st().setZoomLevel(zoomLevel + 0.15)}
          />

          <Separator orientation="vertical" className="h-7 mx-1" />

          {/* ── Группа 7: Поиск и экспорт ─────────────────────────── */}
          {cfg('search') && <SearchBar />}

          {cfg('print') && (
            <ToolButton
              icon={<Printer className="w-5 h-5" strokeWidth={ICON_STROKE} />}
              label={t('Печать — предпросмотр всех страниц (или выбранных)')}
              colorGroup="export"
              onClick={() => dispatch('pdf-print')}
              disabled={!pdfFile}
            />
          )}
          {cfg('export') && (
            <>
              <ToolButton
                icon={<FileDown className="w-5 h-5" strokeWidth={ICON_STROKE} />}
                label={t('Экспорт текста в Word (.docx)')}
                colorGroup="export"
                onClick={() => dispatch('pdf-export-word')}
                disabled={!pdfFile}
              />
              <ToolButton
                icon={<FileSpreadsheet className="w-5 h-5" strokeWidth={ICON_STROKE} />}
                label={t('Экспорт текста в Excel (.xlsx)')}
                colorGroup="export"
                onClick={() => dispatch('pdf-export-excel')}
                disabled={!pdfFile}
              />
            </>
          )}

          {/* ── Spacer ─────────────────────────────────────────────── */}
          <div className="flex-1" />

          {/* ── v2.1.1 (правка 5): кнопки «⋯ Ещё инструменты» и «Команды»
              сняты с панели — эти функции уже есть в меню программы;
              палитра команд осталась по Ctrl+K ── */}

          {/* ── v2.1.1 (правка 3): диалог «Яркость / Контраст» — раньше
              компонент не был смонтирован и окно не открывалось вовсе ── */}
          <ManualAdjustDialog />

          {/* ── Hidden file inputs ────────────────────────────────── */}
          <input
            ref={fileInputRef}
            type="file"
            accept=".pdf,application/pdf,image/jpeg,image/jpg,image/png,image/webp"
            multiple
            className="hidden"
            onChange={handleFileOpen}
          />
          <input
            ref={appendInputRef}
            type="file"
            accept=".pdf,application/pdf"
            multiple
            className="hidden"
            onChange={handleAppendChange}
          />
          <input
            ref={openImagesInputRef}
            type="file"
            accept="image/jpeg,image/jpg,image/png,image/webp"
            multiple
            className="hidden"
            onChange={handleOpenImagesChange}
          />
          <input
            ref={appendImagesInputRef}
            type="file"
            accept="image/jpeg,image/jpg,image/png,image/webp"
            multiple
            className="hidden"
            onChange={handleAppendImagesChange}
          />
        </div>
      </div>
    </TooltipProvider>
  );
}

/** Инструменты активируются только в режиме редактирования (п.29) */
function setActiveToolSafe(tool: Parameters<ReturnType<typeof usePdfEditorStore.getState>['setActiveTool']>[0]) {
  const st = usePdfEditorStore.getState();
  if (st.uiMode !== 'edit') return;
  st.setActiveTool(tool);
}
