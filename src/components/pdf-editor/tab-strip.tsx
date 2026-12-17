"use client";

/**
 * Вкладки документов (запрос пользователя v2.1.0, п.5):
 * вместо кнопки «Второй документ» — вкладки, сколько угодно файлов
 * в одном окне, переход кликом или Ctrl+Tab / Ctrl+Shift+Tab.
 * Закрытие — крестик или средняя кнопка мыши; с несохранёнными
 * изменениями — подтверждение.
 */

import { useEffect, useCallback } from "react";
import { Plus, X, FileText } from "lucide-react";
import { usePdfEditorStore, MAX_TABS } from "@/lib/pdf-store";
import { t, useLang } from "@/lib/i18n";
import { toast, useToast } from "@/hooks/use-toast";

export function TabStrip() {
  useLang();
  const { toast } = useToast();
  const tabs = usePdfEditorStore((s) => s.tabs);
  const activeTabId = usePdfEditorStore((s) => s.activeTabId);
  const fileName = usePdfEditorStore((s) => s.fileName);
  const hasUnsavedChanges = usePdfEditorStore((s) => s.hasUnsavedChanges);
  const switchTab = usePdfEditorStore((s) => s.switchTab);
  const closeTab = usePdfEditorStore((s) => s.closeTab);
  const cycleTab = usePdfEditorStore((s) => s.cycleTab);
  const openDialog = usePdfEditorStore((s) => s.openDocumentInTab);

  // Синхронизация имени/несохранённости активной вкладки
  useEffect(() => {
    usePdfEditorStore.getState().syncActiveTab();
  }, [fileName, hasUnsavedChanges, activeTabId]);

  // Ctrl+Tab / Ctrl+Shift+Tab — переключение вкладок
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey) {
        if (e.key === "Tab") {
          e.preventDefault();
          void cycleTab(e.shiftKey ? -1 : 1);
        }
        // Цифры 1..8 — быстрый переход на вкладку
        if (/^[1-8]$/.test(e.key) && !e.shiftKey && !e.altKey) {
          const idx = parseInt(e.key) - 1;
          const target = usePdfEditorStore.getState().tabs[idx];
          if (target && target.id !== usePdfEditorStore.getState().activeTabId) {
            e.preventDefault();
            void switchTab(target.id);
          }
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [cycleTab, switchTab]);

  const confirmUnsaved = useCallback(() => {
    // confirm() синхронный — как и в остальной части приложения
    return confirm(
      `${t("Закрыть документ без сохранения?")}\n\n${t("Несохранённые изменения будут потеряны.")}`,
    );
  }, []);

  const handleOpenNew = useCallback(() => {
    // «Открыть» через диалог — файл попадёт в новую вкладку
    window.dispatchEvent(new CustomEvent("pdf-open-dialog"));
    void openDialog;
  }, [openDialog]);

  const handleCloseClick = useCallback(
    (e: React.MouseEvent, id: string) => {
      e.stopPropagation();
      void closeTab(id, confirmUnsaved).then((closed) => {
        // v2.1.2 (пдф.txt п.7): уведомление — только если вкладка реально закрыта,
        // а не когда пользователь нажал «Отмена» в подтверждении.
        if (closed) toast({ title: t("Вкладка закрыта") });
      });
    },
    [closeTab, confirmUnsaved, toast],
  );

  return (
    <div
      role="tablist"
      aria-label={t("Открытые документы")}
      className="flex items-center gap-1 px-2 py-1 border-b border-slate-200/70 bg-slate-100/70 dark:bg-slate-50/60 overflow-x-auto shrink-0 tabstrip-scroll"
    >
      {tabs.map((tab) => {
        const active = tab.id === activeTabId;
        return (
          <button
            key={tab.id}
            role="tab"
            aria-selected={active}
            type="button"
            onClick={() => void switchTab(tab.id)}
            onAuxClick={(e) => {
              // Средняя кнопка мыши — закрыть вкладку
              if (e.button === 1) {
                e.preventDefault();
                void closeTab(tab.id, confirmUnsaved);
              }
            }}
            title={tab.name || t("Новый документ")}
            className={[
              "group flex items-center gap-1.5 h-7 px-2.5 rounded-t-lg rounded-b-md text-xs font-medium whitespace-nowrap max-w-[220px] transition-colors border-t border-x",
              // v2.1.2 (пдф.txt п.1): в тёмной теме палитра slate инвертирована
              // (slate-50 — тёмный, slate-800 — светлый), поэтому для активной
              // вкладки берём высокие ступени: светлая поверхность slate-300
              // и светлый текст slate-800 — контраст читается.
              active
                ? "bg-white text-slate-800 border-slate-200/70 shadow-sm dark:bg-slate-300 dark:text-slate-800 dark:border-slate-400/40"
                : "bg-transparent text-slate-500 border-transparent hover:bg-slate-200/60 hover:text-slate-700 dark:text-slate-400 dark:hover:bg-slate-200/40 dark:hover:text-slate-600",
            ].join(" ")}
          >
            <FileText className={[
              "h-3.5 w-3.5 shrink-0",
              // v2.1.2 (пдф.txt п.1): контраст иконки в тёмной теме
              active ? "text-violet-500 dark:text-violet-300" : "text-slate-400 dark:text-slate-500",
            ].join(" ")} />
            <span className="truncate max-w-[160px]">
              {tab.name || t("Новый документ")}
            </span>
            {tab.unsaved && (
              <span
                className="h-1.5 w-1.5 rounded-full bg-amber-500 shrink-0"
                aria-label={t("Есть несохранённые изменения")}
                title={t("Есть несохранённые изменения")}
              />
            )}
            <span
              role="button"
              tabIndex={0}
              aria-label={t("Закрыть вкладку")}
              onClick={(e) => handleCloseClick(e, tab.id)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  e.stopPropagation();
                  void closeTab(tab.id, confirmUnsaved);
                }
              }}
              className={[
                "inline-flex items-center justify-center h-4 w-4 rounded shrink-0 transition-colors",
                active
                  ? "hover:bg-slate-200 text-slate-500 dark:text-slate-500 dark:hover:bg-slate-400/30"
                  : "hover:bg-slate-300/70 text-slate-400 opacity-0 group-hover:opacity-100 dark:hover:bg-slate-200/30",
                "focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-violet-500",
              ].join(" ")}
            >
              <X className="h-3 w-3" />
            </span>
          </button>
        );
      })}

      <button
        type="button"
        aria-label={t("Открыть документ в новой вкладке")}
        title={`${t("Открыть документ в новой вкладке")} (${tabs.length}/${MAX_TABS})`}
        onClick={handleOpenNew}
        className="ml-1 inline-flex items-center justify-center h-7 w-7 rounded-md text-slate-500 hover:bg-slate-200/70 hover:text-slate-700 transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
      >
        <Plus className="h-4 w-4" />
      </button>
    </div>
  );
}
