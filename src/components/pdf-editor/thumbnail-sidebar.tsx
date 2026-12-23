"use client";

/**
 * Панель миниатюр (ROADMAP п. 15 + п. 30).
 *
 * П.15 — миниатюры по требованию: рендерится только то, что видно в
 * панели (+ запас IntersectionObserver). Раньше все страницы документа
 * рендерились подряд — на большом документе это сотни канвасов и
 * гигабайты JPEG-строк. Кэш миниатюр ограничен по байтам (LRU).
 * При смене поворота перерисовывается ТОЛЬКО повёрнутая страница.
 *
 * П.30 — действия по hover: повернуть −90/+90, дублировать, удалить;
 * перетаскивание миниатюр меняет порядок страниц (drag-and-drop).
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { ScrollArea } from "@/components/ui/scroll-area";
import { usePdfEditorStore } from "@/lib/pdf-store";
import { Check, ArrowUp, ArrowDown, RotateCcw, RotateCw, CopyPlus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "@/hooks/use-toast";
import { t, useLang } from "@/lib/i18n";
import { renderPageToCanvas } from "@/lib/page-render";

/** Бюджет кэша миниатюр (оценка: длина dataURL ≈ байты JPEG×1.37) */
const THUMB_CACHE_BYTES = 48 * 1024 * 1024;

interface ThumbCache {
  map: Map<number, { url: string; rot: number; bytes: number }>;
  order: number[]; // LRU-порядок (страницы)
}

export function ThumbnailSidebar({
  target: source,
}: {
  target: "primary" | "secondary";
}) {
  useLang();

  const doc = usePdfEditorStore((s) => (source === "primary" ? s.pdfJsDoc : s.secondaryPdfJsDoc));
  const docVersion = usePdfEditorStore((s) => s.docVersion);
  const totalPages = usePdfEditorStore((s) =>
    source === "primary" ? s.totalPages : s.secondaryTotalPages
  );
  const currentPage = usePdfEditorStore((s) =>
    source === "primary" ? s.currentPage : s.secondaryCurrentPage
  );
  const setCurrentPage = usePdfEditorStore((s) => s.setCurrentPage);
  const setSecondaryCurrentPage = usePdfEditorStore((s) => s.setSecondaryCurrentPage);
  const pageSelections = usePdfEditorStore((s) => s.pageSelections);
  const secondaryPageSelections = usePdfEditorStore((s) => s.secondaryPageSelections);
  const pageOrder = usePdfEditorStore((s) => s.pageOrder);
  const pageRotations = usePdfEditorStore((s) => s.pageRotations);
  const togglePageSelection = usePdfEditorStore((s) => s.togglePageSelection);
  const toggleSecondaryPageSelection = usePdfEditorStore((s) => s.toggleSecondaryPageSelection);
  const movePage = usePdfEditorStore((s) => s.movePage);
  const rotatePageAt = usePdfEditorStore((s) => s.rotatePageAt);
  const duplicatePage = usePdfEditorStore((s) => s.duplicatePage);
  const deletePages = usePdfEditorStore((s) => s.deletePages);
  const isProcessing = usePdfEditorStore((s) => s.isProcessing);

  const setCurrent = source === "primary" ? setCurrentPage : setSecondaryCurrentPage;
  const selections = source === "primary" ? pageSelections : secondaryPageSelections;
  const toggleSelect = source === "primary" ? togglePageSelection : toggleSecondaryPageSelection;

  // Кэш миниатюр: страница → {dataURL, rot, bytes}
  const cacheRef = useRef<ThumbCache>({ map: new Map(), order: [] });
  const [thumbVersion, setThumbVersion] = useState(0); // триггер перерисовки

  const itemRefs = useRef<Map<number, HTMLElement | null>>(new Map());
  const observerRef = useRef<IntersectionObserver | null>(null);
  const queueRef = useRef<Set<number>>(new Set());
  const renderingRef = useRef(false);
  const rotMapRef = useRef<Map<number, number>>(new Map()); // последняя отрисованная rot
  const dragIdxRef = useRef<number | null>(null);
  const [dragOverIdx, setDragOverIdx] = useState<number | null>(null);

  // Порядок отображения → физические страницы
  const displayPages = useMemo(() => {
    return pageOrder.length === totalPages
      ? pageOrder
      : Array.from({ length: totalPages }, (_, i) => i + 1);
  }, [pageOrder, totalPages]);

  const putCache = useCallback((pageNum: number, url: string, rot: number) => {
    const cache = cacheRef.current;
    const existing = cache.map.get(pageNum);
    if (existing) {
      cache.order = cache.order.filter((p) => p !== pageNum);
    }
    const bytes = Math.round(url.length * 0.75);
    cache.map.set(pageNum, { url, rot, bytes });
    cache.order.push(pageNum);
    // LRU по байтам
    let total = cache.order.reduce((acc, p) => acc + (cache.map.get(p)?.bytes ?? 0), 0);
    while (total > THUMB_CACHE_BYTES && cache.order.length > 8) {
      const oldest = cache.order.shift()!;
      const entry = cache.map.get(oldest);
      if (entry) total -= entry.bytes;
      cache.map.delete(oldest);
    }
    setThumbVersion((v) => v + 1);
  }, []);

  /** Рендер одной миниатюры (с учётом /Rotate метаданных).
   *  v2.1.5 (пдф.txt п.1): произвольный угол (тонкий поворот) через page-render.ts —
   *  getViewport у pdf.js валиден только для кратных 90°. */
  const renderThumbnail = useCallback(
    async (pageNum: number) => {
      if (!doc) return;
      try {
        const page = await doc.getPage(pageNum);
        const pageRot = source === "primary" ? pageRotations[pageNum] || 0 : 0;
        const baseRot = ((page.rotate || 0) % 360 + 360) % 360;
        const normalizedRot = ((baseRot + pageRot) % 360 + 360) % 360;
        const canvas = await renderPageToCanvas(page, 0.3, normalizedRot);
        const dataUrl = canvas.toDataURL("image/jpeg", 0.6);
        canvas.width = 0;
        canvas.height = 0;
        rotMapRef.current.set(pageNum, pageRot);
        putCache(pageNum, dataUrl, pageRot);
      } catch {
        // пропускаем битые страницы
      }
    },
    [doc, pageRotations, source, putCache]
  );

  const processQueue = useCallback(async () => {
    if (!doc || renderingRef.current || queueRef.current.size === 0) return;
    renderingRef.current = true;
    try {
      while (queueRef.current.size > 0) {
        const pageNum = queueRef.current.values().next().value!;
        queueRef.current.delete(pageNum);
        await renderThumbnail(pageNum);
        // Даём браузеру дышать между страницами
        await new Promise((r) => setTimeout(r, 0));
      }
    } finally {
      renderingRef.current = false;
    }
  }, [doc, renderThumbnail]);

  // Полный сброс при смене документа (docVersion меняется при любой замене байтов)
  useEffect(() => {
    cacheRef.current.map.clear();
    cacheRef.current.order = [];
    rotMapRef.current.clear();
    queueRef.current.clear();
    setThumbVersion((v) => v + 1);
    // Перерисовываем то, что сейчас видно (observer пересработает автоматически)
  }, [doc, docVersion]);

  // IntersectionObserver: рендер только видимых миниатюр (п.15)
  useEffect(() => {
    if (!doc) return;
    const rootMargin = "500px";
    const observer = new IntersectionObserver(
      (entries) => {
        let needKick = false;
        for (const entry of entries) {
          const pageNum = Number((entry.target as HTMLElement).dataset.page);
          if (!pageNum || Number.isNaN(pageNum)) continue;
          if (!entry.isIntersecting) continue;
          const currentRot = source === "primary" ? pageRotations[pageNum] || 0 : 0;
          const cached = cacheRef.current.map.get(pageNum);
          const renderedRot = rotMapRef.current.get(pageNum);
          const needsRender =
            !cached || renderedRot !== currentRot || cached.rot !== currentRot;
          if (needsRender && !queueRef.current.has(pageNum)) {
            queueRef.current.add(pageNum);
            needKick = true;
          }
        }
        if (needKick) void processQueue();
      },
      { root: null, rootMargin }
    );
    observerRef.current = observer;
    for (const el of itemRefs.current.values()) {
      if (el) observer.observe(el);
    }
    return () => {
      observer.disconnect();
      observerRef.current = null;
    };
  }, [doc, displayPages, pageRotations, processQueue, source, thumbVersion]);

  // Клик по миниатюре — переход; видимые страницы рендерятся через observer
  const setRef = useCallback((pageNum: number) => {
    return (el: HTMLElement | null) => {
      const prev = itemRefs.current.get(pageNum);
      if (prev && observerRef.current && prev !== el) {
        observerRef.current.unobserve(prev);
      }
      itemRefs.current.set(pageNum, el);
      if (el && observerRef.current) observerRef.current.observe(el);
    };
  }, []);

  if (!doc || totalPages === 0) return null;

  const isSelectMode = selections.length > 0;

  const handleDelete = (pageNum: number) => {
    const confirmed = confirm(t("Удалить страницу {0}?", [String(pageNum)]));
    if (!confirmed) return;
    void deletePages([pageNum]);
  };

  const handleDuplicate = (pageNum: number) => {
    void duplicatePage(pageNum).then(() => {
      toast({ title: `${t("Дублирование страницы")}: ${pageNum}` });
    });
  };

  return (
    <ScrollArea className="w-full h-full">
      <div className="p-1.5 space-y-1.5">
        {displayPages.map((physPage, displayIdx) => {
          const thumb = cacheRef.current.map.get(physPage);
          return (
            <div
              // v2.1.5 (пдф.txt п.4): СТАБИЛЬНЫЙ ключ без thumbVersion. Раньше
              // ключ менялся при каждом готовом рендере любой миниатюры — весь
              // список перемонтировался во время прокрутки, и позиция скролла
              // сбрасывалась к первой странице. thumbVersion остаётся только
              // триггером перерисовки; <img> обновляется на месте (без remount).
              key={`page-${physPage}-${displayIdx}`}
              ref={setRef(physPage)}
              data-page={physPage}
              draggable={!isSelectMode && !isProcessing}
              onDragStart={(e) => {
                dragIdxRef.current = displayIdx;
                e.dataTransfer.effectAllowed = "move";
                try {
                  e.dataTransfer.setData("text/plain", String(displayIdx));
                } catch {}
              }}
              onDragOver={(e) => {
                if (dragIdxRef.current !== null) {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "move";
                  setDragOverIdx(displayIdx);
                }
              }}
              onDragLeave={() => setDragOverIdx((cur) => (cur === displayIdx ? null : cur))}
              onDrop={(e) => {
                e.preventDefault();
                const from = dragIdxRef.current;
                dragIdxRef.current = null;
                setDragOverIdx(null);
                if (from !== null && from !== displayIdx) {
                  movePage(from, displayIdx);
                }
              }}
              onDragEnd={() => {
                dragIdxRef.current = null;
                setDragOverIdx(null);
              }}
              className={cn("group relative", dragOverIdx === displayIdx && "ring-2 ring-violet-400 rounded-lg")}
            >
              {/* Move arrows — show when selected */}
              {selections.includes(physPage) && !isSelectMode && (
                <div className="absolute -left-0.5 top-1/2 -translate-y-1/2 z-10 flex flex-col gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity duration-200">
                  <Button
                    variant="outline"
                    size="icon"
                    className="h-4 w-4 p-0 border-slate-300 bg-slate-50 shadow-sm rounded-sm"
                    onClick={(e) => { e.stopPropagation(); movePage(displayIdx, displayIdx - 1); }}
                    disabled={displayIdx === 0}
                    aria-label={t("Перемещение страницы")}
                  >
                    <ArrowUp className="h-2.5 w-2.5" />
                  </Button>
                  <Button
                    variant="outline"
                    size="icon"
                    className="h-4 w-4 p-0 border-slate-300 bg-slate-50 shadow-sm rounded-sm"
                    onClick={(e) => { e.stopPropagation(); movePage(displayIdx, displayIdx + 1); }}
                    disabled={displayIdx === displayPages.length - 1}
                    aria-label={t("Перемещение страницы")}
                  >
                    <ArrowDown className="h-2.5 w-2.5" />
                  </Button>
                </div>
              )}

              <div
                className={cn(
                  "block w-full rounded-lg transition-all duration-200 overflow-hidden cursor-pointer",
                  currentPage === physPage && !selections.includes(physPage)
                    ? "ring-2 ring-violet-500/70 ring-offset-1 shadow-sm"
                    : selections.includes(physPage)
                      ? "ring-2 ring-violet-500/60 ring-offset-1 shadow-sm"
                      : "ring-1 ring-slate-200/80 hover:ring-slate-300 hover:shadow-sm"
                )}
                onClick={() => setCurrent(physPage)}
                role="button"
                tabIndex={0}
                aria-label={`${t("Стр.")} ${physPage}`}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setCurrent(physPage);
                  }
                }}
              >
                <div className="relative bg-slate-50 p-1">
                  {/* Чекбокс выделения страницы */}
                  <button
                    onClick={(e) => { e.stopPropagation(); toggleSelect(physPage); }}
                    aria-label={`${t("Стр.")} ${physPage}: ${selections.includes(physPage) ? t("Снять выделение") : t("Выделить все")}`}
                    className={cn(
                      "absolute top-1.5 left-1.5 z-10 h-4 w-4 rounded-md border flex items-center justify-center transition-all duration-200 shadow-sm",
                      selections.includes(physPage)
                        ? "bg-violet-500 border-violet-500 text-white scale-110"
                        : "bg-white/90 border-slate-300 hover:border-violet-400 hover:bg-violet-50"
                    )}
                  >
                    {selections.includes(physPage) && <Check className="h-2.5 w-2.5" />}
                  </button>

                  {/* Hover-действия (п.30): поворот, дублирование, удаление */}
                  {source === "primary" && !isSelectMode && (
                    <div className="absolute top-1 right-1 z-10 flex gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); rotatePageAt(physPage, -90); }}
                        title={`${t("Поворот")} −90°`}
                        aria-label={`${t("Поворот")} −90°`}
                        className="h-5 w-5 rounded bg-white/95 border border-slate-200 flex items-center justify-center text-slate-500 hover:text-violet-600 hover:border-violet-300 shadow-sm transition-colors"
                      >
                        <RotateCcw className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); rotatePageAt(physPage, 90); }}
                        title={`${t("Поворот")} +90°`}
                        aria-label={`${t("Поворот")} +90°`}
                        className="h-5 w-5 rounded bg-white/95 border border-slate-200 flex items-center justify-center text-slate-500 hover:text-violet-600 hover:border-violet-300 shadow-sm transition-colors"
                      >
                        <RotateCw className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); handleDuplicate(physPage); }}
                        disabled={isProcessing}
                        title={t("Дублирование страницы")}
                        aria-label={t("Дублирование страницы")}
                        className="h-5 w-5 rounded bg-white/95 border border-slate-200 flex items-center justify-center text-slate-500 hover:text-emerald-600 hover:border-emerald-300 shadow-sm transition-colors disabled:opacity-40"
                      >
                        <CopyPlus className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); handleDelete(physPage); }}
                        disabled={isProcessing}
                        title={t("Удалить страницы")}
                        aria-label={t("Удалить страницы")}
                        className="h-5 w-5 rounded bg-white/95 border border-slate-200 flex items-center justify-center text-slate-500 hover:text-red-600 hover:border-red-300 shadow-sm transition-colors disabled:opacity-40"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  )}

                  {thumb ? (
                    <img
                      src={thumb.url}
                      alt={`${t("Стр.")} ${physPage}`}
                      className="w-full h-auto rounded-sm"
                      draggable={false}
                    />
                  ) : (
                    <div className="w-full aspect-[3/4] bg-gradient-to-br from-slate-100 to-slate-200 animate-pulse rounded-sm" />
                  )}
                  {/* П.30: номер страницы крупнее */}
                  <span className="absolute bottom-1.5 right-1.5 text-[10px] font-semibold bg-slate-900/70 text-white rounded-md px-1.5 py-0.5 backdrop-blur-sm tabular-nums">
                    {physPage}
                  </span>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </ScrollArea>
  );
}
