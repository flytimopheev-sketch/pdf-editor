"use client";

import { useEffect, useReducer } from "react";

/**
 * Лёгкая локализация интерфейса (ROADMAP п. 21).
 *
 * Решение против next-intl: приложение офлайн и должно держать минимум
 * зависимостей (сейчас их 25). Словарь — обычный модуль: ключ = русская
 * строка (она же текст по умолчанию), значение = перевод на английский.
 * Это даёт полную локализацию хрома интерфейса без рантайм-зависимостей
 * и работает в store-файлах (t() доступна вне React).
 *
 * Язык сохраняется в localStorage, подписка через subscribeLang/useLang
 * (перерисовка компонентов при смене языка).
 */

export type Lang = "ru" | "en";

const LS_KEY = "pdf-editor-lang";

const EN: Record<string, string> = {
  // ── Шапка ──
  "Редактор PDF": "PDF Editor",
  "Профессиональное редактирование документов": "Professional document editing",
  "Тема": "Theme",
  "Тема оформления": "Color theme",
  "Горячие клавиши": "Keyboard shortcuts",
  "О программе": "About",
  "Настройки темы": "Theme settings",
  "Версия": "Version",
  "Профессиональный редактор документов": "Professional document editor",
  "Обратная связь · разработчик": "Feedback · developer",
  "Лицензия MIT": "MIT license",
  "Офлайн": "Offline",
  "Для РЕД ОС (x86_64)": "For RED OS (x86_64)",
  "Слои и история": "Layers and history",
  "Текст и заметки": "Text and notes",
  "Сжатие и экспорт": "Compression and export",
  "В буфере": "In clipboard",
  "Обработка...": "Processing…",
  "Недавние": "Recent files",
  "Недавние документы": "Recent documents",
  "Нет недавних документов": "No recent documents",
  "Язык": "Language",
  "Режим": "Mode",
  "Просмотр": "View",
  "Редактирование": "Edit",
  "Режим просмотра — инструменты редактирования отключены":
    "View mode — editing tools are disabled",
  "Режим редактирования — все инструменты доступны":
    "Edit mode — all tools are available",
  "Память (диагностика)": "Memory (diagnostics)",
  "Метрики процесса": "Process metrics",
  "Обновить": "Refresh",
  "Закрыть": "Close",

  // ── Тулбар ──
  "Открыть PDF или изображение (JPEG / PNG → PDF). Несколько PDF — откроются вместе":
    "Open PDF or image (JPEG / PNG → PDF). Multiple PDFs are opened together",
  "Добавить PDF — приклеить в конец текущего документа (Ctrl+Shift+O)":
    "Append PDF — merge into the end of the current document (Ctrl+Shift+O)",
  "Отменить — последний слой (Ctrl+Z)": "Undo last layer (Ctrl+Z)",
  "Вернуть отменённое (Ctrl+Y)": "Redo (Ctrl+Y)",
  "Сохранить — вшить все слои в PDF (Ctrl+S)": "Save — bake all layers into PDF (Ctrl+S)",
  "Закрыть документ — очистить окно, чтобы открыть другой файл (Ctrl+W)":
    "Close document (Ctrl+W)",
  "Сжать PDF (DPI)": "Compress PDF (DPI)",
  "DPI сжатия": "Compression DPI",
  "низкое": "low",
  "среднее": "medium",
  "высокое": "high",
  "−90°": "−90°",
  "+90°": "+90°",
  "−1° выровнять скан": "−1° straighten scan",
  "+1° выровнять скан": "+1° straighten scan",
  "Текст (T)": "Text (T)",
  "Пипетка (I)": "Eyedropper (I)",
  "Выделить фрагмент (S)": "Select fragment (S)",
  "Ластик (E)": "Eraser (E)",
  "Перо (P)": "Pen (P)",
  "Осветление (кисть)": "Dodge brush (lighten)",
  "Затемнение (кисть)": "Burn brush (darken)",
  "Сглаживание (кисть)": "Smudge brush (blur)",
  "Выделение (H)": "Highlight (H)",
  "Подчёркивание": "Underline",
  "Зачёркивание": "Strikethrough",
  "Заметка (N)": "Sticky note (N)",
  "Вставить (V)": "Paste (V)",
  "Копировать (Ctrl+C)": "Copy (Ctrl+C)",
  "Настройки пера и ластика": "Pen and eraser settings",
  "Толщина пера": "Pen width",
  "Цвет пера": "Pen color",
  "Размер ластика": "Eraser size",
  "Выделить все": "Select all pages",
  "Снять выделение": "Clear selection",
  "Удалить страницы": "Delete pages",
  "Извлечь страницы": "Extract pages",
  "Обрезать до выделения": "Crop to selection",
  "Удалить пустых страниц": "Delete blank pages",
  "Цвет текста": "Text color",
  "Размер шрифта": "Font size",
  "Автокоррекция": "Auto-enhance",
  "Яркость / Контраст": "Brightness / Contrast",
  "Яркость": "Brightness",
  "Контраст": "Contrast",
  "Предпросмотр": "Preview",
  "Применить": "Apply",
  "Отмена": "Cancel",
  "Сброс": "Reset",
  "Уменьшить": "Zoom out",
  "Увеличить": "Zoom in",
  "По ширине": "Fit width",
  "Поиск по документу (Ctrl+F)": "Search document (Ctrl+F)",
  "Поиск...": "Search…",
  "Искать (Enter)": "Search (Enter)",
  "Предыдущее совпадение": "Previous match",
  "Следующее совпадение": "Next match",
  "Нет совпадений": "No matches",
  "Идёт поиск...": "Searching…",
  "Шаблоны подписей": "Signature templates",
  "Сохранить": "Save",
  "Вставить": "Paste",
  "Удалить": "Delete",
  "Экспорт": "Export",
  "Импорт": "Import",
  "Нечего сохранять": "Nothing to save",
  "Выделите фрагмент (S) и скопируйте (Ctrl+C) или нарисуйте подпись пером (P), затем нажмите «Сохранить».":
    "Select a fragment (S) and copy it (Ctrl+C), or draw a signature with the pen (P), then press Save.",
  "Сначала выделите фрагмент или нарисуйте подпись пером.":
    "First select a fragment or draw a signature with the pen.",
  "Подпись сохранена": "Signature saved",
  "добавлена в шаблоны подписей.": "added to signature templates.",
  "Название подписи": "Signature name",
  "Например: Подпись директора": "e.g. Director's signature",
  "Сохранить в шаблоны подписей": "Save to signature templates",
  "Введите название и подтвердите сохранение выделенного фрагмента в шаблоны подписей.":
    "Enter a name and confirm saving the selected fragment to signature templates.",
  "Нет сохранённых шаблонов.": "No saved templates.",
  "Выделите фрагмент, скопируйте (Ctrl+C)": "Select a fragment, copy it (Ctrl+C)",
  "или нарисуйте подпись пером — и нажмите «Сохранить».": "or draw a signature with the pen — then press Save.",
  "Печать — предпросмотр всех страниц (или выбранных)": "Print — preview all (or selected) pages",
  "Экспорт страниц в изображения (ZIP)": "Export pages as images (ZIP)",
  "Формат": "Format",
  "Экспорт текста в Word (.docx)": "Export text to Word (.docx)",
  "Экспорт текста в Excel (.xlsx)": "Export text to Excel (.xlsx)",
  "Второй документ": "Second document",
  "Ещё инструменты": "More tools",
  "Команды (Ctrl+K)": "Commands (Ctrl+K)",

  // ── Слои (история) ──
  "Слои изменений (история)": "Change layers (history)",
  "Слои изменений": "Change layers",
  "Отменить": "Undo",
  "Вернуть": "Redo",
  "Очистить историю": "Clear history",
  "Сохранить итоговый PDF (вшить слои)": "Save final PDF (bake layers)",
  "Пока нет слоёв изменений.": "No change layers yet.",
  "Каждое действие (текст, рисунок, поворот, вставка)": "Every action (text, drawing, rotation, paste)",
  "сохраняется здесь как отдельный слой.": "is stored here as a separate layer.",
  "Исходный документ": "Original document",
  "СЕЙЧАС": "NOW",
  "Клик по слою — вернуться к этому состоянию. «Сохранить» вшивает все слои в PDF.":
    "Click a layer to return to that state. Save bakes all layers into the PDF.",

  // ── Строка состояния ──
  "Стр.": "Page",
  "из": "of",
  "Первая страница": "First page",
  "Предыдущая страница": "Previous page",
  "Следующая страница": "Next page",
  "Последняя страница": "Last page",
  "Страница {0} из {1}": "Page {0} of {1}",
  "Фрагмент: {0}×{1}": "Fragment: {0}×{1}",

  // ── Зритель ──
  "Добро пожаловать в Редактор PDF": "Welcome to PDF Editor",
  "Отпустите файл — откроем!": "Drop the file to open it!",
  "PDF откроется для редактирования, JPEG / PNG станут страницами":
    "The PDF opens for editing, JPEG / PNG files become pages",
  "Нажмите «Открыть» на панели инструментов или перетащите сюда PDF, JPEG или PNG":
    "Press Open on the toolbar, or drop a PDF, JPEG or PNG here",
  "Откройте PDF-источник через панель инструментов": "Open a PDF source via the toolbar",
  "Поворот и выравнивание": "Rotate and straighten",
  "Загрузка...": "Loading…",
  "Введите текст...": "Type text…",
  "Текст будет перенесён по ширине страницы": "Text will wrap to the page width",
  "Заметка...": "Note…",
  "Перемещение — отпустите для размещения": "Moving — release to place",
  "переместить · Shift = крупный шаг · Delete — удалить · Esc — снять выделение":
    "move · Shift = bigger step · Delete — remove · Esc — deselect",

  // ── Диалоги ──
  "Предпросмотр печати": "Print preview",
  "подготовка...": "preparing…",
  "Рендер страниц...": "Rendering pages…",
  "Печать всех страниц": "Print all pages",
  "Обработка PDF": "Processing PDF",
  "Пожалуйста, подождите...": "Please wait…",
  "Страницы": "Pages",
  "Поиск по горячим клавишам...": "Filter shortcuts…",
  "Действие": "Action",
  "Комбинация": "Shortcut",

  // ── Палитра команд ──
  "Введите команду...": "Type a command…",
  "Файл": "File",
  "Инструменты": "Tools",
  "Вид": "View",
  "Экспорт и печать": "Export and print",
  "Прочее": "Other",
  "Палитра команд": "Command palette",

  // ── Store: тосты и слои ──
  "Ошибка при удалении страниц": "Error deleting pages",
  "Ошибка при извлечении страниц": "Error extracting pages",
  "Не удалось добавить выбранные файлы": "Could not add the selected files",
  "Убедитесь, что это PDF-документы.": "Make sure these are PDF documents.",
  "Не удалось добавить:": "Failed to append:",
  "Не удалось продублировать страницу": "Could not duplicate the page",
  "извлечено": "extracted",
  "Не удалось прочитать Blob": "Could not read the Blob",
  "Не удалось создать canvas для OCR": "Could not create OCR canvas",
  "Не удалось закодировать страницу для OCR": "Could not encode the page for OCR",
  "Дублирование страницы: {0} → {1}": "Page duplicated: {0} → {1}",
  "Выделите фрагмент (S) и скопируйте (Ctrl+C), или нарисуйте подпись пером (P), затем нажмите «Сохранить».":
    "Select a fragment (S) and copy it (Ctrl+C), or draw a signature with the pen (P), then press Save.",
  "Всё для работы с PDF в одном окне: слои изменений с мгновенной отменой, текст и подписи, фрагменты между документами, сжатие и экспорт — а ещё изображения JPEG и PNG превращаются в PDF в один клик.":
    "Everything for PDF work in one window: change layers with instant undo, text and signatures, fragments between documents, compression and export — JPEG and PNG images become PDFs in one click.",
  "JPEG / PNG → PDF": "JPEG / PNG → PDF",
  "Ошибка при добавлении PDF": "Error appending PDF",
  "Не удалось открыть файл": "Could not open the file",
  "Документ открыт": "Document opened",
  "Документ не открыт": "No document is open",
  "Не удалось собрать PDF": "Could not build the PDF",
  "Не удалось сжать PDF": "Could not compress the PDF",
  "Не удалось экспортировать изображения": "Could not export images",
  "Не удалось экспортировать в Word": "Could not export to Word",
  "Не удалось экспортировать в Excel": "Could not export to Excel",
  "Ошибка OCR (экспорт)": "OCR error (export)",
  "Добавление текста": "Add text",
  "Изменение текста": "Edit text",
  "Удаление текста": "Delete text",
  "Вставка фрагмента": "Paste fragment",
  "Изменение фрагмента": "Edit fragment",
  "Изменение размера фрагмента": "Resize fragment",
  "Перемещение фрагмента": "Move fragment",
  "Удаление фрагмента": "Delete fragment",
  "Дублирование фрагмента": "Duplicate fragment",
  "Ластик": "Eraser",
  "Отмена ластика": "Eraser undo",
  "Очистка ластика": "Clear eraser",
  "Яркость / контраст": "Brightness / contrast",
  "Сброс яркости / контраста": "Reset brightness / contrast",
  "Открытие источника фрагментов": "Open fragment source",
  "Закрытие источника фрагментов": "Close fragment source",
  "Удаление страниц": "Delete pages",
  "Перемещение страницы": "Move page",
  "Дублирование страницы": "Duplicate page",
  "Добавление PDF": "Append PDF",
  "Рисование пером": "Pen drawing",
  "Осветление": "Lighten",
  "Затемнение": "Darken",
  "Сглаживание": "Smooth",
  "Удаление штриха": "Delete stroke",
  "Очистка рисования": "Clear drawing",
  "Добавление заметки": "Add note",
  "Изменение заметки": "Edit note",
  "Перемещение заметки": "Move note",
  "Удаление заметки": "Delete note",
  "Выделение маркером": "Highlight",
  "Удаление пометки": "Delete mark",
  "Поворот": "Rotate",
  "Обрезка краёв страницы": "Crop page edges",
  "Обрезка до выделения": "Crop to selection",
  "Страница из изображения": "Page from image",
  "Страницы из изображений": "Pages from images",
  "Удалить страницы?": "Delete pages?",
  "Выбрать все страницы": "Select all pages",
  "Страница {0}": "Page {0}",
  "Удалить страницу {0}?": "Delete page {0}?",

  // ── Ошибки и предупреждения ──
  "Нет поворота на текущей странице. Сначала поверните страницу на 1° или больше.":
    "No rotation on the current page. Rotate the page by 1° or more first.",
  "Фрагмент относится к другой странице или документу.":
    "The fragment belongs to another page or document.",
  "Область выделения некорректна.": "The selection area is invalid.",
  "Ошибка при обрезке краёв": "Error cropping edges",
  "Ошибка при обрезке до выделения": "Error cropping to selection",
  "Ошибка автокоррекции": "Auto-enhance error",
  "Ошибка при поиске пустых страниц": "Error searching for blank pages",
  "Пустых страниц не найдено.": "No blank pages found.",
  "Найдено пустых страниц: {0}": "Blank pages found: {0}",
  "Коррекция не требуется — документ уже в хорошем состоянии":
    "No correction needed — the document is already in good shape",
  "Ошибка сохранения": "Save error",
  "Ошибка сжатия": "Compression error",
  "Ошибка экспорта изображений": "Image export error",
  "Ошибка экспорта Word": "Word export error",
  "Ошибка экспорта Excel": "Excel export error",

  // ── Экспорт ──
  "Сохранить PDF-документ": "Save PDF document",
  "Сохранить PDF (источник)": "Save PDF (source)",
  "все слои изменений будут вшиты в PDF": "all change layers will be baked into the PDF",
  "страницы будут преобразованы в изображения со слоями": "pages will be converted to images with layers",
  "Экспорт страниц в изображения": "Export pages as images",
  "Экспорт текста в Word": "Export text to Word",
  "Экспорт текста в Excel": "Export text to Excel",
  "каждая страница — отдельный лист": "each page becomes a separate sheet",
  "PDF документ": "PDF document",
  "ZIP архив": "ZIP archive",
  "Документ Word (.docx)": "Word document (.docx)",
  "Книга Excel (.xlsx)": "Excel workbook (.xlsx)",
  "выбранные страницы:": "selected pages:",
  "все страницы": "all pages",
  "стр.": "p.",
  "страница": "page",
  "страницы": "pages",
  "изображение": "image",
  "документ": "document",
  "редактированный": "edited",
  "нет текста": "no text",
  "источник": "source",
  "Источник": "Source",

  // ── Drag-n-drop / тосты ──
  "PDF добавлены в документ": "PDF appended to the document",
  "Документы объединены": "Documents merged",
  "Склеено страниц:": "Merged pages:",
  "Добавлено страниц:": "Pages added:",
  "сохранить всё вместе — Ctrl+S": "save everything together — Ctrl+S",
  "Изображения добавлены в документ": "Images appended to the document",
  "Изображения преобразованы в PDF": "Images converted to PDF",
  "Создан новый PDF:": "New PDF created:",
  "Не удалось преобразовать изображения": "Could not convert the images",
  "Страницы с {0}-й · слой истории создан — отменить через Ctrl+Z":
    "Pages starting at {0} · a history layer was created — undo with Ctrl+Z",
  "Стр {0}": "Page {0}",
  "не найдено": "not found",
  "OCR: распознано страниц — {0}": "OCR: pages recognized — {0}",
  "Текст скана теперь доступен для поиска": "Scanned text is now searchable",
  "Документ — скан без текстового слоя, и OCR не распознал текст. Попробуйте улучшить качество скана.":
    "The document is a scan without a text layer and OCR found no text. Try improving the scan quality.",
};

let currentLang: Lang = "ru";
let initialized = false;

const listeners = new Set<() => void>();

function initLang(): void {
  if (initialized) return;
  initialized = true;
  if (typeof window === "undefined") return;
  try {
    const saved = localStorage.getItem(LS_KEY);
    if (saved === "ru" || saved === "en") currentLang = saved;
  } catch {
    // нет localStorage — остаёмся на русском
  }
}

/** Текущий язык интерфейса */
export function getLang(): Lang {
  initLang();
  return currentLang;
}

/** Сменить язык (сохраняется в localStorage) */
export function setLang(lang: Lang): void {
  initLang();
  currentLang = lang;
  try {
    localStorage.setItem(LS_KEY, lang);
  } catch {
    // ignore
  }
  listeners.forEach((fn) => {
    try {
      fn();
    } catch {}
  });
}

/** Подписка на смену языка (для useLang) */
export function subscribeLang(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function format(template: string, vars?: string[] | number[]): string {
  if (!vars || vars.length === 0) return template;
  return template.replace(/\{(\d+)\}/g, (m, i) => {
    const idx = Number(i);
    return idx < vars.length ? String(vars[idx]) : m;
  });
}

/**
 * Перевод строки интерфейса. Ключ — русская строка (текст по умолчанию),
 * при lang="en" возвращается перевод. Подстановки: {0}, {1}…
 */
export function t(key: string, vars?: string[] | number[]): string {
  initLang();
  if (currentLang === "en") {
    const translated = EN[key];
    if (translated !== undefined) return format(translated, vars);
  }
  return format(key, vars);
}

/** Число страниц: 1 страница / 2 страницы / 5 страниц (ru) — en: page(s) */
export function pluralPages(n: number): string {
  return t(n === 1 ? "страница" : "стр.");
}

/**
 * Хук-подписка на язык: заставляет компонент перерисоваться при смене
 * языка (t() — обычная функция, React сам по себе о смене не узнаёт).
 */
export function useLang(): Lang {
  const [, force] = useReducer((c: number) => c + 1, 0);
  useEffect(() => subscribeLang(force), [force]);
  return getLang();
}
