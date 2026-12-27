"use client";

/**
 * Палитра команд (ROADMAP п. 26): Ctrl+K — быстрый поиск и запуск
 * любого действия редактора. cmdk + существующие события окна —
 * палитра не дублирует логику, а вызывает те же обработчики, что
 * кнопки тулбара.
 */

import { useEffect, useMemo, useState } from "react";
import { Command } from "cmdk";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  FolderOpen, FilePlus2, Save, FileX2, Undo2, Redo2, History, FileSearch,
  RotateCcw, RotateCw, Type, BoxSelect, Pen, Eraser, StickyNote,
  Highlighter, Underline, ClipboardPaste, Copy, Pipette, Sun, Moon,
  Droplets, Square, Trash2, FileOutput, Crop, Printer, FileDown,
  FileSpreadsheet, FileImage, ImageDown, SunMedium, SlidersHorizontal, Globe,
  Search, Signature, FileText, Eye, PencilLine, Languages, Keyboard,
  Contrast, CircleSlash, Palette, BookOpen,
} from "lucide-react";
import { usePdfEditorStore } from "@/lib/pdf-store";
import { t, useLang } from "@/lib/i18n";

/** Открыть палитру команд (кнопка тулбара / глобальное событие) */
export function openCommandPalette(): void {
  window.dispatchEvent(new CustomEvent("pdf-command-palette"));
}

interface Cmd {
  id: string;
  label: string;
  group: string;
  icon: React.ReactNode;
  shortcut?: string;
  run: () => void;
  enabled?: (s: ReturnType<typeof usePdfEditorStore.getState>) => boolean;
}

export function CommandPalette() {
  useLang();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");

  // Ctrl+K / глобальное событие → открыть
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        (e.ctrlKey || e.metaKey) &&
        (e.key === "k" || e.key === "K" || e.key === "л" || e.key === "Л")
      ) {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    const onEvent = () => setOpen(true);
    window.addEventListener("keydown", onKey);
    window.addEventListener("pdf-command-palette", onEvent);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pdf-command-palette", onEvent);
    };
  }, []);

  const st = usePdfEditorStore.getState;

  const commands: Cmd[] = useMemo(() => {
    const dispatch = (name: string, detail?: unknown) =>
      window.dispatchEvent(new CustomEvent(name, { detail }));

    return [
      // Файл
      { id: "open", label: t("Открыть PDF или изображение (JPEG / PNG → PDF). Откроется в новой вкладке"), group: t("Файл"), icon: <FolderOpen className="h-4 w-4" />, run: () => dispatch("pdf-open-dialog") },
      // ROADMAP п. 3: Office-документ → PDF (обработчик в page.tsx, движок LibreOffice/MS Office)
      { id: "office-import", label: t("Открыть Office-документ… (Word, Excel, PowerPoint → PDF)"), group: t("Файл"), icon: <FileSpreadsheet className="h-4 w-4" />, shortcut: "Ctrl+Alt+O", run: () => dispatch("pdf-office-import") },
      // ROADMAP п. 6: веб-страница → PDF (скрытое окно Chromium в main-процессе)
      { id: "web-to-pdf", label: t("Веб-страница в PDF…"), group: t("Файл"), icon: <Globe className="h-4 w-4" />, shortcut: "Ctrl+Shift+U", run: () => dispatch("pdf-web-to-pdf") },
      { id: "append", label: t("Добавить PDF — приклеить в конец текущего документа (Ctrl+Shift+O)"), group: t("Файл"), icon: <FilePlus2 className="h-4 w-4" />, shortcut: "Ctrl+Shift+O", run: () => dispatch("pdf-append") },
      { id: "tab-next", label: `${t("Следующая вкладка")} (Ctrl+Tab)`, group: t("Файл"), icon: <FileText className="h-4 w-4" />, shortcut: "Ctrl+Tab", run: () => void st().cycleTab(1) },
      { id: "tab-prev", label: `${t("Предыдущая вкладка")} (Ctrl+Shift+Tab)`, group: t("Файл"), icon: <FileText className="h-4 w-4" />, shortcut: "Ctrl+Shift+Tab", run: () => void st().cycleTab(-1) },
      { id: "save", label: t("Сохранить — вшить все слои в PDF (Ctrl+S)"), group: t("Файл"), icon: <Save className="h-4 w-4" />, shortcut: "Ctrl+S", run: () => dispatch("pdf-save"), enabled: (s) => !!s.pdfFile },
      // v2.1.1 (пдф.txt п.2): свойства документа
      { id: "properties", label: t("Свойства"), group: t("Файл"), icon: <FileSearch className="h-4 w-4" />, run: () => dispatch("pdf-properties-dialog"), enabled: (s) => !!s.pdfFile },
      { id: "close", label: t("Закрыть документ — очистить окно, чтобы открыть другой файл (Ctrl+W)"), group: t("Файл"), icon: <FileX2 className="h-4 w-4" />, shortcut: "Ctrl+W", run: () => dispatch("pdf-close-document"), enabled: (s) => !!s.pdfFile },
      // История
      { id: "undo", label: t("Отменить — последний слой (Ctrl+Z)"), group: t("Файл"), icon: <Undo2 className="h-4 w-4" />, shortcut: "Ctrl+Z", run: () => st().undo(), enabled: (s) => s.canUndo },
      { id: "redo", label: t("Вернуть отменённое (Ctrl+Y)"), group: t("Файл"), icon: <Redo2 className="h-4 w-4" />, shortcut: "Ctrl+Y", run: () => st().redo(), enabled: (s) => s.canRedo },
      { id: "history", label: t("Слои изменений (история)"), group: t("Файл"), icon: <History className="h-4 w-4" />, run: () => dispatch("pdf-history-panel") },
      // Инструменты
      { id: "tool-text", label: t("Текст (T)"), group: t("Инструменты"), icon: <Type className="h-4 w-4" />, shortcut: "T", run: () => st().setActiveTool("text"), enabled: (s) => s.uiMode === "edit" && !!s.pdfFile },
      { id: "tool-select", label: t("Выделить фрагмент (S)"), group: t("Инструменты"), icon: <BoxSelect className="h-4 w-4" />, shortcut: "S", run: () => st().setActiveTool("crop"), enabled: (s) => s.uiMode === "edit" && !!s.pdfFile },
      { id: "tool-pen", label: t("Перо (P)"), group: t("Инструменты"), icon: <Pen className="h-4 w-4" />, shortcut: "P", run: () => st().setActiveTool("pen"), enabled: (s) => s.uiMode === "edit" && !!s.pdfFile },
      { id: "tool-eraser", label: t("Ластик (E)"), group: t("Инструменты"), icon: <Eraser className="h-4 w-4" />, shortcut: "E", run: () => st().setActiveTool("eraser"), enabled: (s) => s.uiMode === "edit" && !!s.pdfFile },
      { id: "tool-highlight", label: t("Выделение (H)"), group: t("Инструменты"), icon: <Highlighter className="h-4 w-4" />, shortcut: "H", run: () => st().setActiveTool("highlight"), enabled: (s) => s.uiMode === "edit" && !!s.pdfFile },
      { id: "tool-underline", label: t("Подчёркивание"), group: t("Инструменты"), icon: <Underline className="h-4 w-4" />, run: () => st().setActiveTool("underline"), enabled: (s) => s.uiMode === "edit" && !!s.pdfFile },
      { id: "tool-sticky", label: t("Заметка (N)"), group: t("Инструменты"), icon: <StickyNote className="h-4 w-4" />, shortcut: "N", run: () => st().setActiveTool("sticky"), enabled: (s) => s.uiMode === "edit" && !!s.pdfFile },
      { id: "tool-paste", label: t("Вставить (V)"), group: t("Инструменты"), icon: <ClipboardPaste className="h-4 w-4" />, shortcut: "V", run: () => st().setActiveTool("paste"), enabled: (s) => s.uiMode === "edit" && !!s.clipboardFragment },
      { id: "copy", label: t("Копировать (Ctrl+C)"), group: t("Инструменты"), icon: <Copy className="h-4 w-4" />, shortcut: "Ctrl+C", run: () => st().copyFragment(), enabled: (s) => !!s.selectedFragment },
      { id: "tool-eyedropper", label: t("Пипетка (I)"), group: t("Инструменты"), icon: <Pipette className="h-4 w-4" />, shortcut: "I", run: () => st().setActiveTool("eyedropper"), enabled: (s) => s.uiMode === "edit" && !!s.pdfFile },
      { id: "brush-lighten", label: t("Осветление (кисть)"), group: t("Инструменты"), icon: <Sun className="h-4 w-4" />, run: () => st().setActiveTool("lighten"), enabled: (s) => s.uiMode === "edit" && !!s.pdfFile },
      { id: "brush-darken", label: t("Затемнение (кисть)"), group: t("Инструменты"), icon: <Moon className="h-4 w-4" />, run: () => st().setActiveTool("darken"), enabled: (s) => s.uiMode === "edit" && !!s.pdfFile },
      { id: "brush-smooth", label: t("Сглаживание (кисть)"), group: t("Инструменты"), icon: <Droplets className="h-4 w-4" />, run: () => st().setActiveTool("smooth"), enabled: (s) => s.uiMode === "edit" && !!s.pdfFile },
      { id: "pen-settings", label: t("Настройки пера и ластика"), group: t("Инструменты"), icon: <SlidersHorizontal className="h-4 w-4" />, run: () => dispatch("pdf-pen-settings") },
      { id: "signatures", label: t("Шаблоны подписей"), group: t("Инструменты"), icon: <Signature className="h-4 w-4" />, run: () => dispatch("pdf-signatures-panel") },
      // Страницы
      { id: "rot-left", label: "−90°", group: t("Страницы"), icon: <RotateCcw className="h-4 w-4" />, run: () => st().rotatePage(-90), enabled: (s) => !!s.pdfFile },
      { id: "rot-right", label: "+90°", group: t("Страницы"), icon: <RotateCw className="h-4 w-4" />, run: () => st().rotatePage(90), enabled: (s) => !!s.pdfFile },
      { id: "dup-page", label: t("Дублирование страницы"), group: t("Страницы"), icon: <FileText className="h-4 w-4" />, run: () => st().duplicatePage(st().currentPage), enabled: (s) => !!s.pdfFile },
      { id: "select-all", label: t("Выделить все"), group: t("Страницы"), icon: <Square className="h-4 w-4" />, run: () => st().selectAllPages(), enabled: (s) => !!s.pdfFile },
      { id: "clear-sel", label: t("Снять выделение"), group: t("Страницы"), icon: <Square className="h-4 w-4" />, run: () => st().clearPageSelections(), enabled: (s) => s.pageSelections.length > 0 },
      { id: "del-pages", label: t("Удалить страницы"), group: t("Страницы"), icon: <Trash2 className="h-4 w-4" />, run: () => dispatch("pdf-delete-selected-pages"), enabled: (s) => s.pageSelections.length > 0 },
      { id: "extract-pages", label: t("Извлечь страницы"), group: t("Страницы"), icon: <FileOutput className="h-4 w-4" />, run: () => dispatch("pdf-extract-selected-pages"), enabled: (s) => s.pageSelections.length > 0 },
      { id: "del-blank", label: t("Удалить пустых страниц"), group: t("Страницы"), icon: <Trash2 className="h-4 w-4" />, run: () => dispatch("pdf-auto-delete-blank"), enabled: (s) => !!s.pdfFile },
      // Вид
      { id: "zoom-in", label: t("Увеличить"), group: t("Вид"), icon: <FileText className="h-4 w-4" />, run: () => st().setZoomLevel(st().zoomLevel + 0.15), enabled: (s) => !!s.pdfFile },
      { id: "zoom-out", label: t("Уменьшить"), group: t("Вид"), icon: <FileText className="h-4 w-4" />, run: () => st().setZoomLevel(st().zoomLevel - 0.15), enabled: (s) => !!s.pdfFile },
      { id: "fit-width", label: t("По ширине"), group: t("Вид"), icon: <FileText className="h-4 w-4" />, run: () => dispatch("pdf-fit-width"), enabled: (s) => !!s.pdfFile },
      { id: "mode-view", label: t("Просмотр"), group: t("Вид"), icon: <Eye className="h-4 w-4" />, run: () => st().setUiMode("view"), enabled: (s) => s.uiMode === "edit" },
      { id: "mode-edit", label: t("Редактирование"), group: t("Вид"), icon: <PencilLine className="h-4 w-4" />, run: () => st().setUiMode("edit"), enabled: (s) => s.uiMode === "view" },
      { id: "search", label: t("Поиск по документу (Ctrl+F)"), group: t("Вид"), icon: <Search className="h-4 w-4" />, shortcut: "Ctrl+F", run: () => dispatch("pdf-open-search") },
      { id: "shortcuts", label: t("Горячие клавиши"), group: t("Вид"), icon: <Keyboard className="h-4 w-4" />, run: () => dispatch("pdf-shortcuts-dialog") },
      { id: "lang", label: `${t("Язык")}: ${getLangToggleLabel()}`, group: t("Вид"), icon: <Languages className="h-4 w-4" />, run: () => dispatch("pdf-toggle-lang") },
      // Экспорт и печать
      { id: "print", label: t("Печать — предпросмотр всех страниц (или выбранных)"), group: t("Экспорт и печать"), icon: <Printer className="h-4 w-4" />, run: () => dispatch("pdf-print"), enabled: (s) => !!s.pdfFile },
      { id: "compress", label: t("Сжать PDF (DPI)"), group: t("Экспорт и печать"), icon: <ImageDown className="h-4 w-4" />, run: () => dispatch("pdf-compress", { detail: { dpi: 150 } }), enabled: (s) => !!s.pdfFile },
      { id: "adjust", label: t("Яркость / Контраст"), group: t("Экспорт и печать"), icon: <SunMedium className="h-4 w-4" />, run: () => dispatch("pdf-manual-adjust"), enabled: (s) => !!s.pdfFile },
      { id: "auto-correct", label: t("Автокоррекция"), group: t("Экспорт и печать"), icon: <SunMedium className="h-4 w-4" />, run: () => dispatch("pdf-autocorrect"), enabled: (s) => !!s.pdfFile },
      // v2.1.0: режимы цвета страницы
      { id: "color-gray", label: t("Оттенки серого (текущая страница)"), group: t("Экспорт и печать"), icon: <Contrast className="h-4 w-4" />, run: () => st().setPageColorMode(st().currentPage, "gray"), enabled: (s) => !!s.pdfFile },
      { id: "color-bw", label: t("Чёрно-белый режим (текущая страница)"), group: t("Экспорт и печать"), icon: <CircleSlash className="h-4 w-4" />, run: () => st().setPageColorMode(st().currentPage, "bw"), enabled: (s) => !!s.pdfFile },
      { id: "color-reset", label: t("Вернуть цвет (текущая страница)"), group: t("Экспорт и печать"), icon: <Palette className="h-4 w-4" />, run: () => st().setPageColorMode(st().currentPage, null), enabled: (s) => !!s.pdfFile },
      { id: "color-gray-all", label: t("Оттенки серого (все страницы)"), group: t("Экспорт и печать"), icon: <Contrast className="h-4 w-4" />, run: () => st().setAllPagesColorMode("gray"), enabled: (s) => !!s.pdfFile },
      { id: "color-bw-all", label: t("Чёрно-белый режим (все страницы)"), group: t("Экспорт и печать"), icon: <CircleSlash className="h-4 w-4" />, run: () => st().setAllPagesColorMode("bw"), enabled: (s) => !!s.pdfFile },
      { id: "color-reset-all", label: t("Вернуть цвет (все страницы)"), group: t("Экспорт и печать"), icon: <Palette className="h-4 w-4" />, run: () => st().setAllPagesColorMode(null), enabled: (s) => !!s.pdfFile },
      // v2.1.0: окна из меню
      { id: "settings", label: t("Настройки…"), group: t("Вид"), icon: <SlidersHorizontal className="h-4 w-4" />, run: () => dispatch("pdf-settings-dialog") },
      { id: "help", label: t("Инструкция как пользоваться"), group: t("Вид"), icon: <BookOpen className="h-4 w-4" />, run: () => dispatch("pdf-help-dialog") },
      { id: "about", label: t("О программе"), group: t("Вид"), icon: <FileText className="h-4 w-4" />, run: () => dispatch("pdf-about-dialog") },
      // v2.1.1 (правка 4): пункт «Память (диагностика)» удалён по запросу пользователя
      { id: "export-png", label: `${t("Экспорт страниц в изображения (ZIP)")}: PNG`, group: t("Экспорт и печать"), icon: <FileImage className="h-4 w-4" />, run: () => dispatch("pdf-export-image", { detail: { format: "png" } }), enabled: (s) => !!s.pdfFile },
      { id: "export-jpg", label: `${t("Экспорт страниц в изображения (ZIP)")}: JPG`, group: t("Экспорт и печать"), icon: <FileImage className="h-4 w-4" />, run: () => dispatch("pdf-export-image", { detail: { format: "jpg" } }), enabled: (s) => !!s.pdfFile },
      { id: "export-word", label: t("Экспорт текста в Word (.docx)"), group: t("Экспорт и печать"), icon: <FileDown className="h-4 w-4" />, run: () => dispatch("pdf-export-word"), enabled: (s) => !!s.pdfFile },
      { id: "export-excel", label: t("Экспорт текста в Excel (.xlsx)"), group: t("Экспорт и печать"), icon: <FileSpreadsheet className="h-4 w-4" />, run: () => dispatch("pdf-export-excel"), enabled: (s) => !!s.pdfFile },
      { id: "crop-selection", label: t("Обрезать до выделения"), group: t("Экспорт и печать"), icon: <Crop className="h-4 w-4" />, run: () => dispatch("pdf-crop-to-selection"), enabled: (s) => !!s.selectedFragment },
    ];
     
  }, [st]);

  const groups = useMemo(() => {
    const map = new Map<string, Cmd[]>();
    for (const c of commands) {
      const enabled = c.enabled ? c.enabled(st()) : true;
      if (!enabled) continue;
      const list = map.get(c.group) || [];
      list.push(c);
      map.set(c.group, list);
    }
    return Array.from(map.entries());
     
  }, [commands, open, search]);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-w-lg p-0 overflow-hidden gap-0" aria-describedby={undefined}>
        <DialogHeader className="sr-only">
          <DialogTitle>{t("Палитра команд")}</DialogTitle>
          <DialogDescription>{t("Введите команду...")}</DialogDescription>
        </DialogHeader>
        <Command className="[&_[cmdk-group-heading]]:text-[10px] [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-wider [&_[cmdk-group-heading]]:text-slate-400 [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:py-1.5">
          <div className="border-b border-slate-100">
            <Command.Input
              value={search}
              onValueChange={setSearch}
              autoFocus
              placeholder={t("Введите команду...")}
              className="w-full px-4 py-3 text-sm outline-none bg-transparent"
            />
          </div>
          <Command.List className="max-h-[380px] overflow-y-auto py-1.5">
            <Command.Empty className="px-4 py-6 text-center text-xs text-slate-400">
              {t("Нет совпадений")}
            </Command.Empty>
            {groups.map(([group, items]) => (
              <Command.Group key={group} heading={group}>
                {items.map((c) => (
                  <Command.Item
                    key={c.id}
                    value={`${c.label} ${c.id}`}
                    onSelect={() => {
                      setOpen(false);
                      setSearch("");
                      c.run();
                    }}
                    className="flex items-center gap-2.5 px-3 py-2 text-xs text-slate-700 cursor-pointer aria-selected:bg-emerald-50 aria-selected:text-emerald-800"
                  >
                    <span className="text-slate-400">{c.icon}</span>
                    <span className="flex-1 truncate">{c.label}</span>
                    {c.shortcut && (
                      <kbd className="text-[9px] font-mono font-semibold bg-slate-100 border border-slate-200 rounded px-1.5 py-0.5 text-slate-500 whitespace-nowrap">
                        {c.shortcut}
                      </kbd>
                    )}
                  </Command.Item>
                ))}
              </Command.Group>
            ))}
          </Command.List>
        </Command>
      </DialogContent>
    </Dialog>
  );
}

function getLangToggleLabel(): string {
  const current = typeof window !== "undefined" ? document.documentElement.lang : "ru";
  return current === "en" ? "English → Русский" : "Русский → English";
}
