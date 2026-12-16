"use client";

/**
 * Строка состояния (ROADMAP п. 31).
 *
 * Заменяет прежнюю нижнюю панель: навигация по страницам, зум с кнопкой
 * «По ширине», индикатор режима (Просмотр/Редактирование), размер
 * выделенного фрагмента. Компактно, одна строка.
 */

import { useCallback } from "react";
import {
  ChevronsLeft, ChevronLeft, ChevronRight, ChevronsRight,
  ZoomIn, ZoomOut, Scan, Eye, PencilLine, Crop, Contrast,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { usePdfEditorStore } from "@/lib/pdf-store";
import { t, useLang } from "@/lib/i18n";
import { ZoomPresetsPopover } from "@/components/pdf-editor/toolbar";

export function StatusBar() {
  useLang(); // перерисовка при смене языка

  const currentPage = usePdfEditorStore((s) => s.currentPage);
  const totalPages = usePdfEditorStore((s) => s.totalPages);
  const setCurrentPage = usePdfEditorStore((s) => s.setCurrentPage);
  const zoomLevel = usePdfEditorStore((s) => s.zoomLevel);
  const setZoomLevel = usePdfEditorStore((s) => s.setZoomLevel);
  const uiMode = usePdfEditorStore((s) => s.uiMode);
  const setUiMode = usePdfEditorStore((s) => s.setUiMode);
  const selectedFragment = usePdfEditorStore((s) => s.selectedFragment);
  const clearPageAdjustment = usePdfEditorStore((s) => s.clearPageAdjustment);
  const pageAdjustments = usePdfEditorStore((s) => s.pageAdjustments);
  const pageRotations = usePdfEditorStore((s) => s.pageRotations);

  const goToPage = useCallback(
    (p: number) => {
      if (p >= 1 && p <= totalPages) setCurrentPage(p);
    },
    [totalPages, setCurrentPage]
  );

  const fitWidth = useCallback(() => {
    window.dispatchEvent(new CustomEvent("pdf-fit-width"));
  }, []);

  const currentRotation = ((pageRotations[currentPage] || 0) % 360 + 360) % 360;
  const currentAdj = pageAdjustments[currentPage] || null;
  const colorMode = currentAdj?.colorMode;

  const navBtn =
    "h-6 w-6 rounded-md text-slate-500 hover:text-emerald-600 hover:bg-emerald-50";

  return (
    <div className="flex items-center justify-between gap-2 px-3 py-1.5 border-t border-slate-200/60 bg-slate-50/90 backdrop-blur-sm shrink-0 select-none">
      {/* Навигация по страницам */}
      <div className="flex items-center gap-0.5">
        <Button variant="ghost" size="icon" className={navBtn} onClick={() => goToPage(1)} disabled={currentPage <= 1} title={t("Первая страница")} aria-label={t("Первая страница")}>
          <ChevronsLeft className="h-3.5 w-3.5" />
        </Button>
        <Button variant="ghost" size="icon" className={navBtn} onClick={() => goToPage(currentPage - 1)} disabled={currentPage <= 1} title={t("Предыдущая страница")} aria-label={t("Предыдущая страница")}>
          <ChevronLeft className="h-3.5 w-3.5" />
        </Button>
        <span className="text-xs text-slate-600 flex items-center gap-1 font-medium px-1 tabular-nums">
          {t("Стр.")}{" "}
          <input
            type="number"
            min={1}
            max={totalPages}
            value={currentPage}
            onChange={(e) => goToPage(parseInt(e.target.value) || 1)}
            aria-label={t("Стр.")}
            className="w-10 text-center border-b-2 border-emerald-300 outline-none text-xs font-bold bg-transparent focus:border-emerald-500 transition-colors"
          />{" "}
          {t("из")} {totalPages}
        </span>
        <Button variant="ghost" size="icon" className={navBtn} onClick={() => goToPage(currentPage + 1)} disabled={currentPage >= totalPages} title={t("Следующая страница")} aria-label={t("Следующая страница")}>
          <ChevronRight className="h-3.5 w-3.5" />
        </Button>
        <Button variant="ghost" size="icon" className={navBtn} onClick={() => goToPage(totalPages)} disabled={currentPage >= totalPages} title={t("Последняя страница")} aria-label={t("Последняя страница")}>
          <ChevronsRight className="h-3.5 w-3.5" />
        </Button>
      </div>

      {/* Центр: режим, фрагмент, поворот, яркость */}
      <div className="flex items-center gap-2 min-w-0">
        <button
          type="button"
          onClick={() => setUiMode(uiMode === "view" ? "edit" : "view")}
          className={[
            "flex items-center gap-1 text-[10px] font-semibold px-2 py-1 rounded-full border transition-colors",
            uiMode === "view"
              ? "bg-sky-50 text-sky-700 border-sky-200 hover:bg-sky-100"
              : "bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100",
          ].join(" ")}
          title={uiMode === "view" ? t("Режим просмотра — инструменты редактирования отключены") : t("Режим редактирования — все инструменты доступны")}
          aria-label={t("Режим")}
        >
          {uiMode === "view" ? <Eye className="h-3 w-3" /> : <PencilLine className="h-3 w-3" />}
          {uiMode === "view" ? t("Просмотр") : t("Редактирование")}
        </button>

        {selectedFragment && (
          <div className="hidden md:flex items-center gap-1.5 text-[10px] text-slate-500 bg-slate-100 px-2 py-1 rounded-md min-w-0">
            <Crop className="h-3 w-3 shrink-0" />
            <span className="font-medium truncate">
              {t("Фрагмент: {0}×{1}", [String(Math.round(selectedFragment.width)), String(Math.round(selectedFragment.height))])}
            </span>
          </div>
        )}

        {currentRotation !== 0 && (
          <div className="hidden md:flex items-center text-[10px] font-semibold text-violet-600 bg-violet-50 border border-violet-200 px-2 py-1 rounded-full">
            {currentRotation}°
          </div>
        )}

        {currentAdj && (
          <button
            type="button"
            onClick={() => clearPageAdjustment(currentPage)}
            title={t("Сброс яркости / контраста")}
            className="hidden md:flex items-center text-[10px] font-semibold text-sky-700 bg-sky-50 border border-sky-200 px-2 py-1 rounded-full hover:bg-sky-100 transition-colors"
          >
            Ярк {currentAdj.brightness > 0 ? "+" : ""}{currentAdj.brightness} · Конт {currentAdj.contrast > 0 ? "+" : ""}{currentAdj.contrast}
          </button>
        )}

        {/* v2.1.0: режим цвета страницы (оттенки серого / чёрно-белый) */}
        {colorMode && (
          <button
            type="button"
            onClick={() => usePdfEditorStore.getState().setPageColorMode(currentPage, null)}
            title={t("Нажмите, чтобы вернуть цвет странице")}
            className="hidden md:flex items-center gap-1 text-[10px] font-semibold text-slate-700 bg-slate-100 border border-slate-300 px-2 py-1 rounded-full hover:bg-slate-200 transition-colors"
          >
            <Contrast className="h-3 w-3" />
            {colorMode === "gray" ? t("Оттенки серого") : t("Чёрно-белый")}
          </button>
        )}
      </div>

      {/* Зум */}
      <div className="flex items-center gap-0.5">
        <Button variant="ghost" size="icon" className={navBtn} onClick={() => setZoomLevel(zoomLevel - 0.15)} title={t("Уменьшить")} aria-label={t("Уменьшить")}>
          <ZoomOut className="h-3.5 w-3.5" />
        </Button>
        <ZoomPresetsPopover />
        <Button variant="ghost" size="icon" className={navBtn} onClick={() => setZoomLevel(zoomLevel + 0.15)} title={t("Увеличить")} aria-label={t("Увеличить")}>
          <ZoomIn className="h-3.5 w-3.5" />
        </Button>
        <Button variant="ghost" size="icon" className={navBtn} onClick={fitWidth} title={t("По ширине")} aria-label={t("По ширине")}>
          <Scan className="h-3.5 w-3.5" />
        </Button>
      </div>
    </div>
  );
}
