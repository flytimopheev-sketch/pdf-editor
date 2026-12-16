"use client";

/**
 * «Файл → Свойства» (запрос пользователя v2.1.1, пдф.txt п.2).
 * Диалог свойств открытого документа:
 *  - имя файла и (в Electron) полный путь;
 *  - размер файла, число страниц, размер текущей страницы (pt и мм);
 *  - версия PDF, заголовок, автор, тема, даты создания/изменения
 *    (метаданные через pdf.js getMetadata());
 *  - число слоёв правок (история) — полезно перед сохранением.
 */

import { useEffect, useState } from "react";
import { FileSearch } from "lucide-react";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { usePdfEditorStore } from "@/lib/pdf-store";
import { t, useLang } from "@/lib/i18n";

/** Открыть окно свойств документа */
export function openPropertiesDialog(): void {
  window.dispatchEvent(new CustomEvent("pdf-properties-dialog"));
}

interface PropRow {
  label: string;
  value: string;
  mono?: boolean;
}

/** Байт → читаемый размер */
function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} ${t("Б")}`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} ${t("КБ")}`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} ${t("МБ")}`;
}

/** pdf.js-даты (D:20240101120000+03'00') → читаемая строка */
function formatPdfDate(raw: string | undefined): string {
  if (!raw) return "";
  const m = /^D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?/.exec(raw);
  if (!m) return raw;
  const [, y, mo, d, h, mi, s] = m;
  const pad = (v?: string) => v ?? "00";
  return `${pad(d)}.${pad(mo)}.${y} ${pad(h)}:${pad(mi)}:${pad(s)}`;
}

const PT_TO_MM = 25.4 / 72;

export function PropertiesDialog() {
  useLang();
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<PropRow[]>([]);

  useEffect(() => {
    const onEvent = () => {
      // Без открытого документа окно не открываем (пункт меню и так disabled)
      if (!usePdfEditorStore.getState().pdfFile) return;
      setRows([]);
      setOpen(true);
    };
    window.addEventListener("pdf-properties-dialog", onEvent);
    return () => window.removeEventListener("pdf-properties-dialog", onEvent);
  }, []);

  // Данные собираются при открытии окна (асинхронно: getPage/getMetadata)
  useEffect(() => {
    if (!open) return;
    const s = usePdfEditorStore.getState();
    if (!s.pdfFile) return; // защита типов; открытие уже проверено в onEvent

    const base: PropRow[] = [
      { label: t("Имя файла"), value: s.fileName || t("Без имени"), mono: true },
      { label: t("Размер файла"), value: formatSize(s.pdfFile.length) },
      { label: t("Страниц"), value: String(s.totalPages) },
    ];

    (async () => {
      const extra: PropRow[] = [];

      // Размер текущей страницы
      try {
        if (s.pdfJsDoc) {
          const page = await s.pdfJsDoc.getPage(s.currentPage);
          const vp = page.getViewport({ scale: 1 });
          const wMm = Math.round(vp.width * PT_TO_MM);
          const hMm = Math.round(vp.height * PT_TO_MM);
          extra.push({
            label: t("Размер страницы (текущая)"),
            value: `${Math.round(vp.width)} × ${Math.round(vp.height)} pt (${wMm} × ${hMm} ${t("мм")})`,
          });
        }
      } catch {
        /* страница недоступна — пропускаем строку */
      }

      // Метаданные PDF
      try {
        if (s.pdfJsDoc) {
          const meta = await s.pdfJsDoc.getMetadata();
          const info = (meta?.info ?? {}) as Record<string, unknown>;
          const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : "");
          const pdfVersion = typeof info.PDFFormatVersion === "string" ? info.PDFFormatVersion : "";
          if (pdfVersion) extra.push({ label: t("Версия PDF"), value: pdfVersion, mono: true });
          if (str(info.Title)) extra.push({ label: t("Заголовок"), value: str(info.Title) });
          if (str(info.Author)) extra.push({ label: t("Автор"), value: str(info.Author) });
          if (str(info.Subject)) extra.push({ label: t("Тема документа"), value: str(info.Subject) });
          if (str(info.Creator)) extra.push({ label: t("Приложение (Creator)"), value: str(info.Creator) });
          if (str(info.Producer)) extra.push({ label: t("Производитель (Producer)"), value: str(info.Producer) });
          const created = formatPdfDate(str(info.CreationDate));
          if (created) extra.push({ label: t("Дата создания"), value: created, mono: true });
          const modified = formatPdfDate(str(info.ModDate));
          if (modified) extra.push({ label: t("Дата изменения"), value: modified, mono: true });
        }
      } catch {
        /* метаданных нет — пропускаем */
      }

      // Путь к файлу (только Electron)
      try {
        const api = (
          window as unknown as {
            electronAPI?: { getLastFilePath?: () => Promise<string | null> };
          }
        ).electronAPI;
        const path = await api?.getLastFilePath?.();
        if (path) extra.push({ label: t("Путь к файлу"), value: path, mono: true });
      } catch {
        /* веб-версия — пути нет */
      }

      // Слои правок
      extra.push({ label: t("Слоёв правок в истории"), value: String(s.historyStack?.length ?? 0) });

      setRows([...base, ...extra]);
    })();
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-w-md" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <FileSearch className="h-4 w-4 text-emerald-600" />
            {t("Свойства документа")}
          </DialogTitle>
          <DialogDescription className="sr-only">
            {t("Свойства открытого PDF-документа")}
          </DialogDescription>
        </DialogHeader>
        <div className="max-h-[56vh] overflow-y-auto divide-y divide-slate-100 dark:divide-slate-100/10 rounded-lg border border-slate-200 dark:border-slate-100/10">
          {rows.length === 0 ? (
            <p className="text-xs text-slate-400 text-center py-8">{t("Загрузка…")}</p>
          ) : (
            rows.map((r) => (
              <div key={r.label} className="flex items-start justify-between gap-4 px-3 py-2">
                <span className="text-[11px] text-slate-500 dark:text-slate-400 shrink-0 pt-px">
                  {r.label}
                </span>
                <span
                  className={[
                    "text-[11px] text-slate-800 dark:text-slate-200 min-w-0 break-all text-right",
                    r.mono ? "font-mono" : "font-medium",
                  ].join(" ")}
                >
                  {r.value}
                </span>
              </div>
            ))
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
