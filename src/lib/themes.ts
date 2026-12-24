"use client";

/**
 * Темы оформления (вынесено из page.tsx для меню «Настройки» и шапки).
 * id синхронизирован с CSS-классами html.theme-<id> в globals.css.
 */

const THEME_STORAGE_KEY = "pdf-editor-theme";

export const THEMES: Array<{ id: string; name: string; dot: string }> = [
  { id: "light", name: "Светлая", dot: "#f1f5f9" },
  { id: "dark", name: "Тёмная", dot: "#0f172a" },
  // v2.1.6 (пдф.txt п.3): праздничная тема — снег, ёлка, подарки, Дед Мороз
  { id: "newyear", name: "Новогодняя", dot: "#dc2626" },
  { id: "ocean", name: "Океан", dot: "#0ea5e9" },
  { id: "forest", name: "Лес", dot: "#16a34a" },
  { id: "sunset", name: "Закат", dot: "#f97316" },
  { id: "lavender", name: "Лаванда", dot: "#a855f7" },
  { id: "rose", name: "Роза", dot: "#f43f5e" },
  { id: "mint", name: "Мята", dot: "#2dd4bf" },
  { id: "amber", name: "Янтарь", dot: "#f59e0b" },
  { id: "cherry", name: "Вишня", dot: "#dc2626" },
  { id: "coffee", name: "Кофе", dot: "#92400e" },
  { id: "graphite", name: "Графит", dot: "#475569" },
];

export function getThemeStorageKey(): string {
  return THEME_STORAGE_KEY;
}

/** Применить тему: убирает все theme-* классы и класс dark, ставит нужный, сохраняет выбор */
export function applyTheme(themeId: string): void {
  const classes = document.documentElement.classList;
  for (const t of THEMES) {
    if (t.id !== "light" && t.id !== "dark") classes.remove(`theme-${t.id}`);
  }
  classes.remove("dark");
  if (themeId === "dark") classes.add("dark");
  else if (themeId !== "light") classes.add(`theme-${themeId}`);
  try {
    localStorage.setItem(THEME_STORAGE_KEY, themeId);
  } catch {
    // ignore
  }
}

/** Текущая тема (localStorage) */
export function getCurrentTheme(): string {
  try {
    return localStorage.getItem(THEME_STORAGE_KEY) || "light";
  } catch {
    return "light";
  }
}
