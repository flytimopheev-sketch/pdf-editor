"use client";

/**
 * Строка меню приложения (запрос пользователя v2.1.0, п.6/7):
 *   Файл · Правка · Инструменты · Настройка · Справка
 *
 * Файл — Открыть, Открыть недавние, Добавить, Сохранить, Сохранить как,
 *        Экспорт (Word/Excel/изображения/сжатие), Печать, Предпросмотр,
 *        Поделиться, Закрыть, Выход.
 * Правка — слои (отмена/возврат), фрагменты (копировать/вставить/удалить),
 *        поиск, выделение страниц, режим Просмотр/Редактирование.
 * Инструменты — настройка панели инструментов (какие инструменты показывать),
 *        дополнительные инструменты (галочки: инструмент появляется на панели
 *        в окне программы), цвет страницы (оттенки серого / чёрно-белое),
 *        поворот на 1° и операции со страницами.
 * Настройка — окно настроек (тема, язык, горячие клавиши).
 * Справка — О программе, Инструкция (п.4 v2.1.1: «Память (диагностика)» удалена).
 *
 * Меню построено на Popover (radix уже в проекте — без новых зависимостей).
 * Открытое меню переключается наведением на соседнее (как в настольных приложениях).
 */

import React, { useState, useRef, useCallback, useEffect } from "react";
import {
  FolderOpen, FilePlus2, ImagePlus, Save, Clock, Printer, Eye, Share2,
  FileX2, LogOut, Undo2, Redo2, Copy, ClipboardPaste, Trash2, Search,
  Square, CheckSquare, Eye as EyeIcon, PencilLine, Pipette, Sun, Moon,
  Droplets, Underline, Strikethrough, Wand2, SunMedium, Contrast,
  CircleSlash, Palette, Crop, Scissors, FileOutput, Settings,
  Info, BookOpen, Check, RotateCcw, RotateCw, FileText, Mail, FolderOpenDot,
  FileSearch,
  FileDown, FileSpreadsheet, FileImage, ImageDown, SlidersHorizontal, Globe,
  FilePenLine,
} from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import { usePdfEditorStore } from "@/lib/pdf-store";
import { t, useLang, setLang, getLang } from "@/lib/i18n";
import { getRecents, openRecent, type RecentItem } from "@/lib/recents";
import { TOOLBAR_ITEMS, ADDITIONAL_TOOL_ITEMS, useToolbarConfig } from "@/lib/toolbar-config";
import { openPropertiesDialog } from "@/components/pdf-editor/properties-dialog";
import { toast, useToast } from "@/hooks/use-toast";

/** Разделитель внутри меню */
function MenuSep() {
  return <Separator className="my-1.5" />;
}

function MenuItem({
  icon,
  label,
  shortcut,
  onClick,
  disabled,
  active,
  danger,
  checkmark,
}: {
  icon?: React.ReactNode;
  label: string;
  shortcut?: string;
  onClick: () => void;
  disabled?: boolean;
  active?: boolean;
  danger?: boolean;
  checkmark?: boolean;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      aria-label={label}
      className={[
        "w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-md text-xs transition-colors text-left",
        disabled ? "opacity-40 cursor-not-allowed" : "",
        danger && !disabled
          ? "text-rose-600 hover:bg-rose-50"
          : active
            ? "bg-violet-50 text-violet-700"
            : "hover:bg-slate-100 text-slate-700",
      ].join(" ")}
    >
      <span className={active ? "text-violet-500" : "text-slate-400"}>{icon}</span>
      <span className="flex-1 truncate">{label}</span>
      {checkmark && <Check className="h-3.5 w-3.5 text-violet-600" />}
      {shortcut && (
        <kbd className="text-[9px] font-mono font-semibold bg-slate-100 border border-slate-200 rounded px-1 py-0.5 text-slate-500 whitespace-nowrap">
          {shortcut}
        </kbd>
      )}
    </button>
  );
}

function MenuSectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <p className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold px-2.5 py-1">
      {children}
    </p>
  );
}

/** Кнопка верхнего уровня меню */
function MenuButton({
  label,
  open,
  onOpenChange,
  children,
  onHoverOpen,
}: {
  label: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: React.ReactNode;
  onHoverOpen?: () => void;
}) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-expanded={open}
          aria-haspopup="menu"
          onMouseEnter={onHoverOpen}
          className={[
            "px-2.5 py-1 rounded-md text-xs font-medium transition-colors select-none",
            open
              ? "bg-violet-100 text-violet-800"
              : "text-slate-600 hover:bg-slate-100 hover:text-slate-800",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500",
          ].join(" ")}
        >
          {label}
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="bottom"
        align="start"
        className="w-72 p-1.5 max-h-[70vh] overflow-y-auto"
        onOpenAutoFocus={(e) => e.preventDefault()}
      >
        {children}
      </PopoverContent>
    </Popover>
  );
}

/** Строка меню: Файл · Правка · Инструменты · Настройка · Справка */
export function MenuBar() {
  useLang();
  const { toast } = useToast();
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [recentFiles, setRecentFiles] = useState<RecentItem[]>([]);
  const [lang, setLangState] = useState<string>(() => getLang());
  // Кастомизация панели инструментов
  const toolbarVisible = useToolbarConfig((s) => s.visible);
  const toggleToolbarItem = useToolbarConfig((s) => s.toggle);
  const showAllToolbar = useToolbarConfig((s) => s.showAll);

  const close = () => setOpenMenu(null);
  const dispatch = useCallback((name: string, detail?: unknown) => {
    window.dispatchEvent(new CustomEvent(name, { detail }));
  }, []);

  // Состояние для активных пунктов меню
  const canUndo = usePdfEditorStore((s) => s.canUndo);
  const canRedo = usePdfEditorStore((s) => s.canRedo);
  const pdfFile = usePdfEditorStore((s) => s.pdfFile);
  const fileName = usePdfEditorStore((s) => s.fileName);
  const selectedFragment = usePdfEditorStore((s) => s.selectedFragment);
  const clipboardFragment = usePdfEditorStore((s) => s.clipboardFragment);
  const pageSelections = usePdfEditorStore((s) => s.pageSelections);
  const totalPages = usePdfEditorStore((s) => s.totalPages);
  const uiMode = usePdfEditorStore((s) => s.uiMode);
  const currentPage = usePdfEditorStore((s) => s.currentPage);
  const colorMode = usePdfEditorStore((s) => s.pageAdjustments[s.currentPage]?.colorMode);
  const isElectron =
    typeof window !== "undefined" &&
    !!(window as unknown as { electronAPI?: { isElectron?: boolean } }).electronAPI?.isElectron;

  const reloadRecents = useCallback(() => {
    void getRecents().then(setRecentFiles).catch(() => setRecentFiles([]));
  }, []);

  // Обновляем список недавних при открытии меню «Файл»
  useEffect(() => {
    if (openMenu === "file") reloadRecents();
  }, [openMenu, reloadRecents]);

  const handleOpenRecent = async (item: RecentItem) => {
    close();
    const ok = await openRecent(item);
    if (!ok) {
      toast({
        title: t("Документ недоступен"),
        description: isElectron
          ? t("Файл не найден или был перемещён.")
          : t("В веб-версии откройте файл кнопкой «Открыть» — путь к файлу недоступен."),
      });
    }
  };

  const handleShareCopy = async () => {
    close();
    try {
      let text = fileName || "";
      if (isElectron) {
        // Полный путь — у main-процесса (последний открытый/сохранённый файл)
        const api = (window as unknown as {
          electronAPI?: { getLastFilePath?: () => Promise<string | null> };
        }).electronAPI;
        const path = await api?.getLastFilePath?.();
        if (path) text = path;
      }
      await navigator.clipboard.writeText(text);
      toast({ title: t("Скопировано в буфер обмена"), description: text || t("Нет открытого документа") });
    } catch (err) {
      toast({ variant: "destructive", title: t("Не удалось скопировать"), description: String(err) });
    }
  };

  const handleShareFolder = async () => {
    close();
    if (!isElectron) {
      toast({ title: t("Доступно в приложении для РЕД ОС") });
      return;
    }
    const api = (window as unknown as {
      electronAPI?: { revealLastFile?: () => Promise<boolean> };
    }).electronAPI;
    const ok = await api?.revealLastFile?.();
    if (!ok) toast({ title: t("Файл не найден"), description: t("Сначала сохраните документ.") });
  };

  /**
   * v2.1.1 (правка 1): «Отправить по почте» — открыть почтовый клиент.
   * В Electron: IPC → xdg-email с вложением документа (или mailto —
   * клиент по умолчанию, система сама предложит выбор, если их несколько).
   * В вебе: mailto: как раньше.
   */
  const handleShareMail = async () => {
    close();
    if (isElectron) {
      const api = (window as unknown as {
        electronAPI?: { sendByEmail?: () => Promise<boolean> };
      }).electronAPI;
      const ok = await api?.sendByEmail?.();
      if (!ok) {
        toast({
          variant: "destructive",
          title: t("Не удалось открыть почтовый клиент"),
          description: t("Проверьте, что в системе выбрано приложение для электронной почты."),
        });
      }
      return;
    }
    const subject = encodeURIComponent(fileName || t("Редактор PDF"));
    window.location.href = `mailto:?subject=${subject}`;
  };

  const handleQuit = async () => {
    close();
    if (isElectron) {
      const api = (window as unknown as {
        electronAPI?: { quitApp?: () => void };
      }).electronAPI;
      api?.quitApp?.();
    } else {
      toast({ title: t("Веб-версия"), description: t("Просто закройте вкладку браузера.") });
    }
  };

  const handleColorMode = (mode: "gray" | "bw" | null, all: boolean) => {
    close();
    const s = usePdfEditorStore.getState();
    if (all) s.setAllPagesColorMode(mode);
    else s.setPageColorMode(s.currentPage, mode);
  };

  /** Все меню: наведение на соседнюю кнопку переключает открытое меню */
  const hoverOpen = (id: string) => {
    if (openMenu && openMenu !== id) setOpenMenu(id);
  };

  const openFileMenu = () => {
    reloadRecents();
    setOpenMenu("file");
  };

  return (
    <nav
      aria-label={t("Главное меню")}
      className="flex items-center gap-0.5 shrink-0 overflow-x-auto max-w-full tabstrip-scroll"
      onKeyDown={(e) => {
        if (e.key === "Escape") close();
      }}
    >
      {/* ── Файл ─────────────────────────────────────────────── */}
      <MenuButton
        label={t("Файл")}
        open={openMenu === "file"}
        onOpenChange={(o) => (o ? openFileMenu() : close())}
        onHoverOpen={() => hoverOpen("file")}
      >
        <MenuItem
          icon={<FolderOpen className="w-4 h-4" />}
          label={t("Открыть…")}
          shortcut="Ctrl+O"
          onClick={() => { close(); dispatch("pdf-open-dialog"); }}
        />
        <MenuItem
          icon={<ImagePlus className="w-4 h-4" />}
          label={t("Открыть изображения (JPEG / PNG → PDF)")}
          onClick={() => { close(); dispatch("pdf-open-images-dialog"); }}
        />
        {/* ROADMAP п. 3: Office-документ → PDF (тот же обработчик, что у нативного
            меню Ctrl+Alt+O — IPC «import-office-doc» → page.tsx) */}
        <MenuItem
          icon={<FileSpreadsheet className="w-4 h-4" />}
          label={t("Открыть Office-документ…")}
          shortcut="Ctrl+Alt+O"
          onClick={() => { close(); dispatch("pdf-office-import"); }}
        />
        {/* ROADMAP п. 6: веб-страница → PDF (тот же обработчик, что у нативного
            меню Ctrl+Shift+U — окно диалога в page.tsx) */}
        <MenuItem
          icon={<Globe className="w-4 h-4" />}
          label={t("Веб-страница в PDF…")}
          shortcut="Ctrl+Shift+U"
          onClick={() => { close(); dispatch("pdf-web-to-pdf"); }}
        />
        <MenuSep />
        <MenuSectionLabel>{t("Открыть недавние")}</MenuSectionLabel>
        {recentFiles.length === 0 ? (
          <p className="text-[11px] text-slate-400 px-2.5 py-2">{t("Нет недавних документов")}</p>
        ) : (
          recentFiles.map((f) => (
            <MenuItem
              key={f.path || f.name}
              icon={<Clock className="w-4 h-4" />}
              label={f.name}
              onClick={() => void handleOpenRecent(f)}
            />
          ))
        )}
        <MenuSep />
        <MenuItem
          icon={<FilePlus2 className="w-4 h-4" />}
          label={t("Добавить PDF (склеить)")}
          shortcut="Ctrl+Shift+O"
          disabled={!pdfFile}
          onClick={() => { close(); dispatch("pdf-append"); }}
        />
        <MenuItem
          icon={<ImagePlus className="w-4 h-4" />}
          label={t("Добавить изображения как страницы")}
          disabled={!pdfFile}
          onClick={() => { close(); dispatch("pdf-append-images-dialog"); }}
        />
        <MenuSep />
        <MenuItem
          icon={<Save className="w-4 h-4" />}
          label={t("Сохранить")}
          shortcut="Ctrl+S"
          disabled={!pdfFile}
          onClick={() => { close(); dispatch("pdf-save"); }}
        />
        <MenuItem
          icon={<Save className="w-4 h-4" />}
          label={t("Сохранить как…")}
          disabled={!pdfFile}
          onClick={() => { close(); dispatch("pdf-save-as"); }}
        />
        <MenuSep />
        <MenuSectionLabel>{t("Экспорт")}</MenuSectionLabel>
        <MenuItem
          icon={<FileDown className="w-4 h-4" />}
          label={t("Экспорт текста в Word (.docx)")}
          disabled={!pdfFile}
          onClick={() => { close(); dispatch("pdf-export-word"); }}
        />
        <MenuItem
          icon={<FileSpreadsheet className="w-4 h-4" />}
          label={t("Экспорт текста в Excel (.xlsx)")}
          disabled={!pdfFile}
          onClick={() => { close(); dispatch("pdf-export-excel"); }}
        />
        <MenuItem
          icon={<FileImage className="w-4 h-4" />}
          label={`${t("Экспорт страниц в изображения (ZIP)")} — PNG`}
          disabled={!pdfFile}
          onClick={() => { close(); dispatch("pdf-export-image", { detail: { format: "png" } }); }}
        />
        <MenuItem
          icon={<FileImage className="w-4 h-4" />}
          label={`${t("Экспорт страниц в изображения (ZIP)")} — JPG`}
          disabled={!pdfFile}
          onClick={() => { close(); dispatch("pdf-export-image", { detail: { format: "jpg" } }); }}
        />
        {/* v2.1.7 (пдф.txt п.2): «Максимального сжатия нет» — явный пункт
            меню с максимальной степенью сжатия (96 DPI, JPEG 0.4) */}
        <MenuItem
          icon={<ImageDown className="w-4 h-4" />}
          label={t("Сжать PDF — максимальное сжатие")}
          disabled={!pdfFile}
          onClick={() => { close(); dispatch("pdf-compress", { detail: { dpi: 96 } }); }}
        />
        <MenuItem
          icon={<ImageDown className="w-4 h-4" />}
          label={`${t("Сжать PDF (DPI)")} — 150`}
          disabled={!pdfFile}
          onClick={() => { close(); dispatch("pdf-compress", { detail: { dpi: 150 } }); }}
        />
        <MenuItem
          icon={<ImageDown className="w-4 h-4" />}
          label={`${t("Сжать PDF (DPI)")} — 200`}
          disabled={!pdfFile}
          onClick={() => { close(); dispatch("pdf-compress", { detail: { dpi: 200 } }); }}
        />
        <MenuItem
          icon={<ImageDown className="w-4 h-4" />}
          label={`${t("Сжать PDF (DPI)")} — 300`}
          disabled={!pdfFile}
          onClick={() => { close(); dispatch("pdf-compress", { detail: { dpi: 300 } }); }}
        />
        <MenuSep />
        <MenuItem
          icon={<Printer className="w-4 h-4" />}
          label={t("Печать")}
          shortcut="Ctrl+P"
          disabled={!pdfFile}
          onClick={() => { close(); dispatch("pdf-print"); }}
        />
        <MenuItem
          icon={<Eye className="w-4 h-4" />}
          label={t("Предварительный просмотр")}
          disabled={!pdfFile}
          onClick={() => { close(); dispatch("pdf-print"); }}
        />
        {/* v2.1.1 (пдф.txt п.2): свойства документа */}
        <MenuItem
          icon={<FileSearch className="w-4 h-4" />}
          label={t("Свойства")}
          disabled={!pdfFile}
          onClick={() => { close(); openPropertiesDialog(); }}
        />
        <MenuSep />
        <MenuSectionLabel>{t("Поделиться")}</MenuSectionLabel>
        <MenuItem
          icon={<Copy className="w-4 h-4" />}
          label={isElectron ? t("Скопировать путь к файлу") : t("Скопировать имя файла")}
          disabled={!pdfFile}
          onClick={() => void handleShareCopy()}
        />
        {isElectron && (
          <MenuItem
            icon={<FolderOpenDot className="w-4 h-4" />}
            label={t("Показать в папке")}
            disabled={!pdfFile}
            onClick={() => void handleShareFolder()}
          />
        )}
        <MenuItem
          icon={<Mail className="w-4 h-4" />}
          label={t("Отправить по почте")}
          disabled={!pdfFile}
          onClick={handleShareMail}
        />
        <MenuSep />
        <MenuItem
          icon={<FileX2 className="w-4 h-4" />}
          label={t("Закрыть документ")}
          shortcut="Ctrl+W"
          disabled={!pdfFile}
          danger
          onClick={() => { close(); dispatch("pdf-close-document"); }}
        />
        <MenuItem
          icon={<LogOut className="w-4 h-4" />}
          label={t("Выход")}
          onClick={() => void handleQuit()}
        />
      </MenuButton>

      {/* ── Правка ───────────────────────────────────────────── */}
      <MenuButton
        label={t("Правка")}
        open={openMenu === "edit"}
        onOpenChange={(o) => (o ? setOpenMenu("edit") : close())}
        onHoverOpen={() => hoverOpen("edit")}
      >
        <MenuItem
          icon={<Undo2 className="w-4 h-4" />}
          label={t("Отменить")}
          shortcut="Ctrl+Z"
          disabled={!canUndo}
          onClick={() => { close(); usePdfEditorStore.getState().undo(); }}
        />
        <MenuItem
          icon={<Redo2 className="w-4 h-4" />}
          label={t("Повторить")}
          shortcut="Ctrl+Y"
          disabled={!canRedo}
          onClick={() => { close(); usePdfEditorStore.getState().redo(); }}
        />
        <MenuSep />
        <MenuItem
          icon={<Copy className="w-4 h-4" />}
          label={t("Копировать фрагмент")}
          shortcut="Ctrl+C"
          disabled={!selectedFragment}
          onClick={() => { close(); usePdfEditorStore.getState().copyFragment(); }}
        />
        <MenuItem
          icon={<ClipboardPaste className="w-4 h-4" />}
          label={t("Вставить фрагмент")}
          shortcut="V"
          disabled={!clipboardFragment || uiMode !== "edit"}
          onClick={() => { close(); usePdfEditorStore.getState().setActiveTool("paste"); }}
        />
        <MenuItem
          icon={<Trash2 className="w-4 h-4" />}
          label={t("Удалить выделенный фрагмент")}
          shortcut="Delete"
          disabled={!selectedFragment}
          danger
          onClick={() => {
            close();
            // v2.1.2 (пдф.txt п.6): раньше брали id у захваченного фрагмента
            // (его там нет) — команда ничего не делала. Теперь решение
            // принимает канвас: удалит выделенный на странице фрагмент,
            // а при простом выделении снимет пунктир.
            window.dispatchEvent(new CustomEvent("pdf-delete-selected"));
          }}
        />
        <MenuSep />
        <MenuItem
          icon={<Search className="w-4 h-4" />}
          label={t("Поиск по документу (Ctrl+F)")}
          shortcut="Ctrl+F"
          onClick={() => { close(); dispatch("pdf-open-search"); }}
        />
        <MenuItem
          icon={<CheckSquare className="w-4 h-4" />}
          label={t("Выделить все страницы")}
          disabled={!pdfFile}
          onClick={() => { close(); usePdfEditorStore.getState().selectAllPages(); }}
        />
        <MenuItem
          icon={<Square className="w-4 h-4" />}
          label={t("Снять выделение страниц")}
          disabled={pageSelections.length === 0}
          onClick={() => { close(); usePdfEditorStore.getState().clearPageSelections(); }}
        />
        <MenuSep />
        <MenuItem
          icon={<EyeIcon className="w-4 h-4" />}
          label={t("Режим просмотра")}
          active={uiMode === "view"}
          checkmark={uiMode === "view"}
          onClick={() => { close(); usePdfEditorStore.getState().setUiMode("view"); }}
        />
        <MenuItem
          icon={<PencilLine className="w-4 h-4" />}
          label={t("Режим редактирования")}
          active={uiMode === "edit"}
          checkmark={uiMode === "edit"}
          onClick={() => { close(); usePdfEditorStore.getState().setUiMode("edit"); }}
        />
      </MenuButton>

      {/* ── Инструменты ──────────────────────────────────────── */}
      <MenuButton
        label={t("Инструменты")}
        open={openMenu === "tools"}
        onOpenChange={(o) => (o ? setOpenMenu("tools") : close())}
        onHoverOpen={() => hoverOpen("tools")}
      >
        <MenuSectionLabel>{t("Панель инструментов")}</MenuSectionLabel>
        {TOOLBAR_ITEMS.map((item) => (
          <MenuItem
            key={item.id}
            icon={<SlidersHorizontal className="w-4 h-4" />}
            label={t(item.label)}
            checkmark={toolbarVisible[item.id] ?? true}
            onClick={() => toggleToolbarItem(item.id)}
          />
        ))}
        <MenuItem
          icon={<RotateCcw className="w-4 h-4" />}
          label={t("Показать все инструменты")}
          onClick={() => { showAllToolbar(); }}
        />
        <MenuSep />
        {/* v2.2.1 (запрос пользователя): прямой запуск нативной правки текста
            из меню «Инструменты» — раньше инструмент был только на панели */}
        <MenuItem
          icon={<FilePenLine className="w-4 h-4" />}
          label={t("Правка текста (нативно)")}
          disabled={!pdfFile}
          onClick={() => { close(); usePdfEditorStore.getState().setActiveTool("native-text"); }}
        />
        <MenuSep />
        {/*
          v2.1.1 (правка 2): «Дополнительные инструменты» — ГАЛОЧКИ.
          Отмеченный инструмент появляется на панели в окне программы.
        */}
        <MenuSectionLabel>{t("Дополнительные инструменты")}</MenuSectionLabel>
        {ADDITIONAL_TOOL_ITEMS.map((item) => {
          const icons: Record<string, React.ReactNode> = {
            eyedropper: <Pipette className="w-4 h-4" />,
            lighten: <Sun className="w-4 h-4" />,
            darken: <Moon className="w-4 h-4" />,
            smooth: <Droplets className="w-4 h-4" />,
            underline: <Underline className="w-4 h-4" />,
            strikethrough: <Strikethrough className="w-4 h-4" />,
          };
          return (
            <MenuItem
              key={item.id}
              icon={icons[item.id] ?? <SlidersHorizontal className="w-4 h-4" />}
              label={t(item.label)}
              checkmark={toolbarVisible[item.id] ?? false}
              onClick={() => toggleToolbarItem(item.id)}
            />
          );
        })}
        <MenuSep />
        <MenuSectionLabel>{t("Цвет страницы")}</MenuSectionLabel>
        <MenuItem
          icon={<Contrast className="w-4 h-4" />}
          label={t("Оттенки серого (текущая страница)")}
          disabled={!pdfFile}
          checkmark={colorMode === "gray"}
          onClick={() => handleColorMode("gray", false)}
        />
        <MenuItem
          icon={<CircleSlash className="w-4 h-4" />}
          label={t("Чёрно-белый режим (текущая страница)")}
          disabled={!pdfFile}
          checkmark={colorMode === "bw"}
          onClick={() => handleColorMode("bw", false)}
        />
        <MenuItem
          icon={<Palette className="w-4 h-4" />}
          label={t("Вернуть цвет (текущая страница)")}
          disabled={!pdfFile || !colorMode}
          onClick={() => handleColorMode(null, false)}
        />
        <MenuItem
          icon={<Contrast className="w-4 h-4" />}
          label={t("Оттенки серого (все страницы)")}
          disabled={!pdfFile}
          onClick={() => handleColorMode("gray", true)}
        />
        <MenuItem
          icon={<CircleSlash className="w-4 h-4" />}
          label={t("Чёрно-белый режим (все страницы)")}
          disabled={!pdfFile}
          onClick={() => handleColorMode("bw", true)}
        />
        <MenuItem
          icon={<Palette className="w-4 h-4" />}
          label={t("Вернуть цвет (все страницы)")}
          disabled={!pdfFile}
          onClick={() => handleColorMode(null, true)}
        />
        <MenuSep />
        <MenuSectionLabel>{t("Страницы")}</MenuSectionLabel>
        {/* v2.1.1 (правка 5): поворот на 1° — выравнивание сканов */}
        <MenuItem
          icon={<RotateCcw className="w-4 h-4" />}
          label={t("Поворот на 1° против часовой стрелки")}
          disabled={!pdfFile}
          onClick={() => { close(); dispatch("pdf-fine-rotate", { detail: { deg: -1 } }); }}
        />
        <MenuItem
          icon={<RotateCw className="w-4 h-4" />}
          label={t("Поворот на 1° по часовой стрелке")}
          disabled={!pdfFile}
          onClick={() => { close(); dispatch("pdf-fine-rotate", { detail: { deg: 1 } }); }}
        />
        <MenuItem
          icon={<Wand2 className="w-4 h-4" />}
          label={t("Автокоррекция")}
          disabled={!pdfFile}
          onClick={() => { close(); dispatch("pdf-autocorrect"); }}
        />
        <MenuItem
          icon={<SunMedium className="w-4 h-4" />}
          label={t("Яркость / Контраст")}
          disabled={!pdfFile}
          onClick={() => { close(); dispatch("pdf-manual-adjust"); }}
        />
        <MenuItem
          icon={<Crop className="w-4 h-4" />}
          label={t("Обрезать до выделения")}
          disabled={!selectedFragment}
          onClick={() => { close(); dispatch("pdf-crop-to-selection"); }}
        />
        <MenuItem
          icon={<Scissors className="w-4 h-4" />}
          label={t("Удалить пустых страниц")}
          disabled={!pdfFile}
          onClick={() => { close(); dispatch("pdf-auto-delete-blank"); }}
        />
        <MenuItem
          icon={<FileOutput className="w-4 h-4" />}
          label={t("Извлечь страницы")}
          disabled={pageSelections.length === 0}
          onClick={() => { close(); dispatch("pdf-extract-selected-pages"); }}
        />
        <MenuItem
          icon={<Trash2 className="w-4 h-4" />}
          label={t("Удалить страницы")}
          disabled={pageSelections.length === 0}
          danger
          onClick={() => { close(); dispatch("pdf-delete-selected-pages"); }}
        />
      </MenuButton>

      {/* ── Настройка ────────────────────────────────────────── */}
      <MenuButton
        label={t("Настройка")}
        open={openMenu === "settings"}
        onOpenChange={(o) => (o ? setOpenMenu("settings") : close())}
        onHoverOpen={() => hoverOpen("settings")}
      >
        <MenuItem
          icon={<Settings className="w-4 h-4" />}
          label={t("Настройки…")}
          onClick={() => { close(); dispatch("pdf-settings-dialog"); }}
        />
        <MenuSep />
        <MenuSectionLabel>{t("Язык")}</MenuSectionLabel>
        {(["ru", "en"] as const).map((lng) => (
          <MenuItem
            key={lng}
            icon={<FileText className="w-4 h-4" />}
            label={lng === "ru" ? "Русский" : "English"}
            checkmark={lang === lng}
            onClick={() => {
              setLang(lng);
              setLangState(lng);
              close();
            }}
          />
        ))}
      </MenuButton>

      {/* ── Справка ──────────────────────────────────────────── */}
      <MenuButton
        label={t("Справка")}
        open={openMenu === "help"}
        onOpenChange={(o) => (o ? setOpenMenu("help") : close())}
        onHoverOpen={() => hoverOpen("help")}
      >
        <MenuItem
          icon={<Info className="w-4 h-4" />}
          label={t("О программе")}
          onClick={() => { close(); dispatch("pdf-about-dialog"); }}
        />
        <MenuItem
          icon={<BookOpen className="w-4 h-4" />}
          label={t("Инструкция как пользоваться")}
          onClick={() => { close(); dispatch("pdf-help-dialog"); }}
        />
        {/* v2.1.1 (правка 4): «Память (диагностика)» удалена по запросу пользователя */}
      </MenuButton>
    </nav>
  );
}
