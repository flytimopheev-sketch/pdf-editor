"use client";

/**
 * Настройка панели инструментов (запрос пользователя v2.1.0, п.7):
 * каждый пользователь выбирает свои инструменты для панели —
 * чекбоксы в меню «Инструменты → Панель инструментов».
 * Выбор сохраняется в localStorage.
 */

import { create } from "zustand";
import { t } from "@/lib/i18n";

const LS_KEY = "pdf-editor-toolbar-v1";

/** Все переключаемые элементы тулбара (id → подпись для меню) */
export const TOOLBAR_ITEMS: Array<{ id: string; label: string }> = [
  { id: "open", label: "Открыть PDF" },
  { id: "append", label: "Добавить PDF (склеить)" },
  { id: "undo", label: "Отменить" },
  { id: "redo", label: "Вернуть" },
  { id: "history", label: "История слоёв" },
  { id: "save", label: "Сохранить" },
  { id: "rotate", label: "Поворот ±90°" },
  { id: "text", label: "Текст" },
  // v2.2.1: нативная правка текста — управляется галочкой в меню «Инструменты»
  { id: "native-text", label: "Правка текста (нативно)" },
  { id: "select", label: "Выделить фрагмент" },
  { id: "pen", label: "Перо" },
  { id: "pen-settings", label: "Настройки пера и ластика" },
  { id: "eraser", label: "Ластик" },
  { id: "paste", label: "Вставить фрагмент" },
  { id: "copy", label: "Копировать фрагмент" },
  { id: "highlight", label: "Выделение маркером" },
  { id: "sticky", label: "Заметки" },
  { id: "signature", label: "Шаблоны подписей" },
  { id: "pages", label: "Операции со страницами" },
  { id: "fonts", label: "Шрифт, цвет и размер текста" },
  { id: "search", label: "Поиск по документу" },
  { id: "print", label: "Печать" },
  { id: "export", label: "Экспорт Word / Excel" },
];

/**
 * v2.1.1 (правка 2): дополнительные инструменты — в меню «Инструменты →
 * Дополнительные инструменты» теперь ГАЛОЧКИ: отмеченный инструмент
 * появляется на панели в окне программы (по умолчанию скрыты, чтобы
 * не перегружать панель).
 */
export const ADDITIONAL_TOOL_ITEMS: Array<{ id: string; label: string }> = [
  { id: "eyedropper", label: "Пипетка (I)" },
  { id: "lighten", label: "Осветление (кисть)" },
  { id: "darken", label: "Затемнение (кисть)" },
  { id: "smooth", label: "Сглаживание (кисть)" },
  { id: "underline", label: "Подчёркивание" },
  { id: "strikethrough", label: "Зачёркивание" },
];

/** Все элементы тулбара: основные + дополнительные */
export const ALL_TOOLBAR_ITEMS: Array<{ id: string; label: string }> = [
  ...TOOLBAR_ITEMS,
  ...ADDITIONAL_TOOL_ITEMS,
];

export type ToolbarConfigState = Record<string, boolean>;

const DEFAULT_STATE: ToolbarConfigState = {
  ...Object.fromEntries(TOOLBAR_ITEMS.map((i) => [i.id, true])),
  // Дополнительные инструменты по умолчанию скрыты — включаются галочкой в меню
  ...Object.fromEntries(ADDITIONAL_TOOL_ITEMS.map((i) => [i.id, false])),
};

function loadState(): ToolbarConfigState {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return { ...DEFAULT_STATE };
    const parsed = JSON.parse(raw) as ToolbarConfigState;
    // Слияние: новые инструменты по умолчанию включены
    return { ...DEFAULT_STATE, ...parsed };
  } catch {
    return { ...DEFAULT_STATE };
  }
}

function saveState(state: ToolbarConfigState): void {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(state));
  } catch {
    // ignore
  }
}

interface ToolbarConfigStore {
  visible: ToolbarConfigState;
  toggle: (id: string) => void;
  showAll: () => void;
  /** Загрузить выбор пользователя из localStorage (вызывается после монтирования — SSR-безопасно) */
  hydrate: () => void;
  /** Виден ли элемент (по умолчанию — да) */
  isVisible: (id: string) => boolean;
}

export const useToolbarConfig = create<ToolbarConfigStore>((set, get) => ({
  // Начальное состояние — DEFAULT (совпадает на сервере и клиенте);
  // выбор пользователя подгружается в hydrate() после монтирования,
  // иначе SSR-гидрация ломается на скрытых кнопках тулбара.
  visible: { ...DEFAULT_STATE },
  hydrate: () => {
    set({ visible: loadState() });
  },
  toggle: (id) =>
    set((s) => {
      const next = { ...s.visible, [id]: !s.visible[id] };
      saveState(next);
      return { visible: next };
    }),
  showAll: () => {
    const next = { ...DEFAULT_STATE };
    saveState(next);
    set({ visible: next });
  },
  isVisible: (id) => get().visible[id] ?? true,
}));

/** Подпись элемента (локализованная) */
export function toolbarItemLabel(id: string): string {
  const item = ALL_TOOLBAR_ITEMS.find((i) => i.id === id);
  return item ? t(item.label) : id;
}
