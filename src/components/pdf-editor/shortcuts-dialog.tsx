"use client";

/**
 * Окно «Горячие клавиши» с поиском (ROADMAP п. 37).
 * Заменяет прежний статический popover: поиск по действию/комбинации,
 * все актуальные комбинации, включая палитру команд и поиск.
 */

import { useEffect, useMemo, useState } from "react";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Keyboard } from "lucide-react";
import { t, useLang } from "@/lib/i18n";

/** Открыть окно горячих клавиш */
export function openShortcutsDialog(): void {
  window.dispatchEvent(new CustomEvent("pdf-shortcuts-dialog"));
}

interface ShortcutRow {
  key: string;
  label: string;
}

export function ShortcutsDialog() {
  useLang();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");

  useEffect(() => {
    const onEvent = () => setOpen(true);
    window.addEventListener("pdf-shortcuts-dialog", onEvent);
    return () => window.removeEventListener("pdf-shortcuts-dialog", onEvent);
  }, []);

  const rows: ShortcutRow[] = useMemo(
    () => [
      { key: "Ctrl + K", label: t("Палитра команд") },
      { key: "Ctrl + O", label: t("Открыть PDF или изображение (JPEG / PNG → PDF). Несколько PDF — откроются вместе") },
      { key: "Ctrl + Shift + O", label: t("Добавить PDF — приклеить в конец текущего документа (Ctrl+Shift+O)") },
      // ROADMAP п. 3: Office-документ → PDF (нативное меню Electron, Ctrl+Alt+O)
      { key: "Ctrl + Alt + O", label: t("Открыть Office-документ (Word / Excel / PowerPoint / ODF → PDF)") },
      // ROADMAP п. 6: веб-страница → PDF (нативное меню Electron, Ctrl+Shift+U)
      { key: "Ctrl + Shift + U", label: t("Веб-страница в PDF (сохранение текста и макета)") },
      { key: "Ctrl + S", label: t("Сохранить — вшить все слои в PDF (Ctrl+S)") },
      { key: "Ctrl + W", label: t("Закрыть документ — очистить окно, чтобы открыть другой файл (Ctrl+W)") },
      { key: "Ctrl + F", label: t("Поиск по документу (Ctrl+F)") },
      { key: "Ctrl + Z", label: t("Отменить — последний слой (Ctrl+Z)") },
      { key: "Ctrl + Y", label: t("Вернуть отменённое (Ctrl+Y)") },
      { key: "Ctrl + C", label: t("Копировать (Ctrl+C)") },
      { key: "Ctrl + V", label: t("Вставить (V)") },
      // v2.1.1 (пдф.txt п.4): горячие клавиши на ВСЕ инструменты
      { key: "T", label: t("Текст (T)") },
      { key: "P", label: t("Перо (P)") },
      { key: "E", label: t("Ластик (E)") },
      { key: "S", label: t("Выделить фрагмент (S)") },
      { key: "H", label: t("Выделение (H)") },
      { key: "N", label: t("Заметка (N)") },
      { key: "I", label: t("Пипетка (I)") },
      { key: "V", label: t("Вставить (V)") },
      { key: "L", label: t("Осветление (кисть)") },
      { key: "D", label: t("Затемнение (кисть)") },
      { key: "B", label: t("Сглаживание (кисть)") },
      { key: "U", label: t("Подчёркивание") },
      { key: "K", label: t("Зачёркивание") },
      { key: "Ctrl + Tab / Ctrl + 1…8", label: t("Переключение вкладок документов") },
      { key: "+ / −", label: `${t("Увеличить")} / ${t("Уменьшить")}` },
      { key: "← ↑ ↓ →", label: t("переместить · Shift = крупный шаг · Delete — удалить · Esc — снять выделение").split("·")[0] },
      { key: "Delete", label: t("Удаление фрагмента") },
      { key: "Esc", label: t("Снять выделение") },
    ],

    []
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(
      (r) => r.label.toLowerCase().includes(q) || r.key.toLowerCase().includes(q)
    );
  }, [query, rows]);

  return (
    <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) setQuery(""); }}>
      <DialogContent className="max-w-md" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <Keyboard className="h-4 w-4 text-emerald-600" />
            {t("Горячие клавиши")}
          </DialogTitle>
          <DialogDescription className="sr-only">
            {t("Поиск по горячим клавишам...")}
          </DialogDescription>
        </DialogHeader>
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("Поиск по горячим клавишам...")}
          className="h-8 text-xs"
          autoFocus
        />
        <div className="max-h-[46vh] overflow-y-auto space-y-0.5 pr-1">
          {filtered.length === 0 ? (
            <p className="text-xs text-slate-400 text-center py-6">{t("Нет совпадений")}</p>
          ) : (
            filtered.map((r) => (
              <div key={r.key} className="flex items-center justify-between gap-3 rounded-md px-1.5 py-1 hover:bg-slate-50">
                <span className="text-[11px] text-slate-600 text-right min-w-0 truncate flex-1">
                  {r.label}
                </span>
                <kbd className="text-[10px] font-mono font-semibold bg-slate-100 border border-slate-200 rounded px-1.5 py-0.5 text-slate-600 whitespace-nowrap">
                  {r.key}
                </kbd>
              </div>
            ))
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
