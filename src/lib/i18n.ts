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

  // ── v2.1.6: тонкий поворот без блокирующего диалога (пдф.txt п.1) ──
  "Страница повёрнута на {0}° (итого {1}°)": "Page rotated by {0}° (now {1}°)",
  "При сохранении страница станет изображением. Отменить — Ctrl+Z.":
    "On save the page will become an image. Undo with Ctrl+Z.",

  // ── v2.1.6: диалог «Сжать PDF» (пдф.txt п.2) ──
  "Сжать PDF": "Compress PDF",
  "Страницы будут преобразованы в изображения (как в FineReader). Все правки — подписи, текст, ластик — сохранятся.":
    "Pages will be converted to images (like FineReader). All edits — signatures, text, eraser — are kept.",
  "Размер документа": "Document size",
  "результат": "expected result",
  "обычно в 5–10 раз меньше": "usually 5–10× smaller",
  // v2.1.7 (пдф.txt п.2): максимальный пресет усилен до 96 DPI / 0.4
  "обычно в 6–12 раз меньше": "usually 6–12× smaller",
  "Сжать PDF — максимальное сжатие": "Compress PDF — maximum compression",
  "обычно в 2–5 раз меньше": "usually 2–5× smaller",
  "обычно в 1.5–3 раза меньше": "usually 1.5–3× smaller",
  "небольшое уменьшение": "small reduction",
  "Уровень сжатия": "Compression level",
  "Максимальное — 96 DPI": "Maximum — 96 DPI",
  "Сильное — 150 DPI": "Strong — 150 DPI",
  "Среднее — 200 DPI": "Medium — 200 DPI",
  "Высокое качество — 300 DPI": "High quality — 300 DPI",
  "Самый маленький файл: обычно в 6–12 раз меньше. Текст остаётся читаемым, фото — заметно мягче.":
    "Smallest file: usually 6–12× smaller. Text stays readable, photos are noticeably softer.",
  "Рекомендуется для сканов документов: обычно в 2–5 раз меньше, текст чёткий.":
    "Recommended for document scans: usually 2–5× smaller, text stays crisp.",
  "Баланс размера и качества: обычно в 1.5–3 раза меньше.":
    "Balance of size and quality: usually 1.5–3× smaller.",
  "Минимальное сжатие, подходит для печати. Страницы станут изображениями.":
    "Minimal compression, good for printing. Pages become images.",
  "Цвет страниц": "Page colors",
  "Цветной": "Color",
  "Цветной — без изменений, подходит для документов с картинками.":
    "Color — unchanged, best for documents with pictures.",
  "Оттенки серого — дополнительно уменьшает файл для текстовых сканов.":
    "Grayscale — shrinks text scans even further.",
  "Чёрно-белый — максимальная экономия для сканов текста (подписи и цветные пометки останутся цветными).":
    "Black and white — maximum savings for text scans (signatures and colored marks stay colored).",
  "Совет: если документ текстовый (без сканов), обычное сохранение уже даёт маленький файл — сжатие может его даже увеличить.":
    "Tip: for text-based (non-scanned) PDFs a normal save already produces a small file — compression may even enlarge it.",
  "Сжать и выбрать место": "Compress and choose location",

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
  // v2.1.4 (FIX 3): попап и крестик карточки заметки
  "Заметка": "Note",
  "Удалить заметку": "Delete note",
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

  // ── Нативное редактирование текста (п.1/п.2 ROADMAP) ──
  "Правка текста (нативно)": "Edit text (native)",
  "Правка текста (нативно) — клик по исходному тексту: замена, перемещение, удаление с пересборкой PDF":
    "Native text edit — click original text: replace, move, delete with PDF rebuilding",
  "🎯 Правка текста — кликните по исходному тексту в документе":
    "🎯 Edit text — click the original text in the document",
  "Нативная правка текста": "Native text edit",
  "Исходный текст": "Original text",
  "Шрифт": "Font",
  "Кегль": "Font size",
  "Цвет": "Color",
  "Текст": "Text",
  "Новый текст": "New text",
  "Перемещение текста (нативно)": "Move text (native)",
  "Удаление текста (нативно)": "Delete text (native)",
  "Правка применена к исходному тексту — результат виден после сохранения":
    "Edit applied to the original text — visible after saving",
  "Правка применена. Сохраните документ, чтобы вшить её в PDF.":
    "Edit applied. Save the document to bake it into the PDF.",
  "Текст удалён из документа (нативно)": "Text deleted from the document (natively)",
  "Не найдено текстовых объектов на этой странице":
    "No text objects found on this page",
  "Двигайте мышью или стрелками — правка применится по кнопке":
    "Drag with the mouse or use arrow keys — the edit applies on the button",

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

  // ── v2.1.1 (правки 1/5) ──
  "Поворот на 1° против часовой стрелки": "Rotate 1° counterclockwise",
  "Поворот на 1° по часовой стрелке": "Rotate 1° clockwise",
  "Не удалось открыть почтовый клиент": "Could not open the mail client",
  "Проверьте, что в системе выбрано приложение для электронной почты.":
    "Check that a mail application is set as the default in the system.",

  // ── v2.1.1 (пдф.txt п.2: свойства документа) ──
  "Свойства": "Properties",
  "Свойства документа": "Document properties",
  "Свойства открытого PDF-документа": "Properties of the open PDF document",
  "Имя файла": "File name",
  "Размер файла": "File size",
  "Страниц": "Pages",
  "Размер страницы (текущая)": "Page size (current)",
  "мм": "mm",
  "Версия PDF": "PDF version",
  "Заголовок": "Title",
  "Автор": "Author",
  "Тема документа": "Subject",
  "Дата создания": "Created",
  "Дата изменения": "Modified",
  "Путь к файлу": "File path",
  "Слоёв правок в истории": "Edit layers in history",
  "Загрузка…": "Loading…",
  "Без имени": "Untitled",
  "Б": "B",
  "КБ": "KB",
  "МБ": "MB",

  // ── v2.1.1 (пдф.txt п.4: горячие клавиши на все инструменты) ──
  "Переключение вкладок документов": "Switch document tabs",

  // ── v2.1.1: «О программе» в современном духе ──
  "Слои и история правок": "Layers and undo history",
  "Вкладки документов (до 8)": "Document tabs (up to 8)",
  "Текст, заметки, подписи": "Text, notes, signatures",
  "OCR и поиск по тексту": "OCR and text search",
  "Сжатие и экспорт Word / Excel": "Compression and Word/Excel export",
  "Тёмная и цветовые темы": "Dark and accent themes",
  "Горячие клавиши на все инструменты": "Shortcuts for every tool",
  "Исходный код · GitHub": "Source code · GitHub",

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

  // ── v2.1.0: меню, вкладки, настройки, режимы цвета ──
  "Главное меню": "Main menu",
  "Правка": "Edit",
  "Настройка": "Settings",
  "Справка": "Help",
  "Открыть…": "Open…",
  "Открыть изображения (JPEG / PNG → PDF)": "Open images (JPEG / PNG → PDF)",
  "Открыть недавние": "Open recent",
  "Добавить PDF (склеить)": "Append PDF (merge)",
  "Добавить изображения как страницы": "Add images as pages",
  "Сохранить как…": "Save as…",
  "Предварительный просмотр": "Print preview",
  "Поделиться": "Share",
  "Скопировать путь к файлу": "Copy file path",
  "Скопировать имя файла": "Copy file name",
  "Показать в папке": "Show in folder",
  "Отправить по почте": "Send by email",
  "Закрыть документ": "Close document",
  "Выход": "Quit",
  "Повторить": "Redo",
  "Копировать фрагмент": "Copy fragment",
  "Вставить фрагмент": "Paste fragment",
  "Удалить выделенный фрагмент": "Delete selected fragment",
  "Выделить все страницы": "Select all pages",
  "Снять выделение страниц": "Deselect pages",
  "Режим просмотра": "View mode",
  "Режим редактирования": "Edit mode",
  "Панель инструментов": "Toolbar",
  "Открыть PDF": "Open PDF",
  "История слоёв": "Layers history",
  "Поворот ±90°": "Rotate ±90°",
  "Заметки": "Sticky notes",
  "Операции со страницами": "Page operations",
  "Шрифт, цвет и размер текста": "Text font, color and size",
  "Поиск по документу": "Document search",
  "Экспорт Word / Excel": "Word / Excel export",
  "Показать все инструменты": "Show all tools",
  "Дополнительные инструменты": "Extra tools",
  "Цвет страницы": "Page color",
  "Оттенки серого": "Grayscale",
  "Чёрно-белый режим": "Black and white",
  "Чёрно-белый": "Black & white",
  "Возврат цвета страницы": "Restore page color",
  "Вернуть цвет (страница)": "Restore color (page)",
  "Вернуть цвет (текущая страница)": "Restore color (current page)",
  "Вернуть цвет (все страницы)": "Restore color (all pages)",
  "Оттенки серого (текущая страница)": "Grayscale (current page)",
  "Чёрно-белый режим (текущая страница)": "Black and white (current page)",
  "Оттенки серого (все страницы)": "Grayscale (all pages)",
  "Чёрно-белый режим (все страницы)": "Black and white (all pages)",
  "Нажмите, чтобы вернуть цвет странице": "Click to restore page color",
  "Настройки…": "Settings…",
  "Тема, язык интерфейса и горячие клавиши": "Theme, interface language and keyboard shortcuts",
  "Открыть список": "Open list",
  "Русский": "Russian",
  "English": "English",
  "Инструкция как пользоваться": "User guide",
  "Краткое руководство по работе с редактором PDF": "A quick guide to the PDF editor",
  "Документ недоступен": "Document is unavailable",
  "Файл не найден или был перемещён.": "The file was not found or has been moved.",
  "В веб-версии откройте файл кнопкой «Открыть» — путь к файлу недоступен.":
    "In the web version, open the file with the Open button — the file path is unavailable.",
  "Скопировано в буфер обмена": "Copied to clipboard",
  "Нет открытого документа": "No open document",
  "Не удалось скопировать": "Could not copy",
  "Доступно в приложении для РЕД ОС": "Available in the RED OS application",
  "Файл не найден": "File not found",
  "Сначала сохраните документ.": "Save the document first.",
  "Веб-версия": "Web version",
  "Просто закройте вкладку браузера.": "Just close the browser tab.",
  "Открытые документы": "Open documents",
  "Новый документ": "New document",
  "Есть несохранённые изменения": "Unsaved changes",
  "Закрыть вкладку": "Close tab",
  "Вкладка закрыта": "Tab closed",
  "Открыть документ в новой вкладке": "Open document in a new tab",
  "Следующая вкладка": "Next tab",
  "Предыдущая вкладка": "Previous tab",
  "Документ открыт в новой вкладке": "Document opened in a new tab",
  "Открыто вкладок: {0}": "Tabs opened: {0}",
  "Изображения преобразованы в PDF — новая вкладка": "Images converted to PDF — new tab",
  "Достигнут лимит вкладок": "Tab limit reached",
  "Одновременно открыто максимум {0} документов. Закройте ненужные вкладки и попробуйте снова.":
    "Up to {0} documents can be open at once. Close unused tabs and try again.",
  "Масштаб": "Zoom",
  "Страница целиком": "Fit page",
  // Инструкция — разделы
  "Открытие и вкладки": "Opening and tabs",
  "Перо, ластик и фрагменты": "Pen, eraser and fragments",
  "Сохранение, печать и экспорт": "Saving, printing and export",
  "Меню «Файл → Открыть…» (Ctrl+O) или кнопка на панели — документ откроется в своей вкладке.":
    "Menu File → Open… (Ctrl+O) or the toolbar button — the document opens in its own tab.",
  "Можно открыть несколько документов: между ними удобно переходить по вкладкам или сочетанием Ctrl+Tab.":
    "You can open several documents: switch between them via tabs or Ctrl+Tab.",
  "JPEG и PNG превращаются в PDF автоматически — просто выберите изображения в диалоге открытия.":
    "JPEG and PNG are converted to PDF automatically — just pick the images in the open dialog.",
  "Недавние документы — «Файл → Открыть недавние».":
    "Recent documents — File → Open recent.",
  "Перетащите PDF в окно программы — он откроется в новой вкладке.":
    "Drag a PDF into the program window — it opens in a new tab.",
  "Инструмент «Текст» (T): щёлкните по странице и введите текст; шрифт, цвет и размер — на панели сверху.":
    "The Text tool (T): click a page and type; font, color and size are on the top panel.",
  "«Заметка» (N) добавляет цветной стикер — перетаскивайте его мышью.":
    "Sticky note (N) adds a colored sticker — drag it with the mouse.",
  "Чтобы изменить или удалить текст: щёлкните по нему и правьте, Delete — удалить.":
    "To edit or remove text: click it and type; Delete removes it.",
  "«Перо» (P) рисует от руки, «Ластик» (E) стирает нарисованное и маскирует фон цветом бумаги.":
    "Pen (P) draws freehand; Eraser (E) erases drawings and masks the background with the paper color.",
  "«Выделить фрагмент» (S) вырезает область: Ctrl+C — копировать, V — вставить в любую вкладку или страницу.":
    "Select fragment (S) cuts an area: Ctrl+C to copy, V to paste into any tab or page.",
  "Все действия собираются в слои истории: Ctrl+Z отменяет, Ctrl+Y возвращает; панель «История» показывает список слоёв.":
    "Every action becomes a history layer: Ctrl+Z undo, Ctrl+Y redo; the History panel lists the layers.",
  "Панель миниатюр слева: поворот ±90°, дублирование, удаление и перетаскивание страниц.":
    "The thumbnail panel on the left: rotate ±90°, duplicate, delete and drag pages.",
  "Выделите несколько страниц (или «Выделить все») — станет доступно удаление и извлечение диапазона.":
    "Select several pages (or Select all) — delete and range extraction become available.",
  "Поворот, яркость/контраст, «Оттенки серого» и «Чёрно-белый режим» — в меню «Инструменты» и «⋯» на панели.":
    "Rotate, brightness/contrast, Grayscale and Black & white — in the Tools menu and the ⋯ toolbar menu.",
  "«Сохранить» (Ctrl+S) всегда спрашивает имя и место — слои изменений вшиваются в итоговый PDF.":
    "Save (Ctrl+S) always asks for name and location — all layers are baked into the final PDF.",
  "Меню «Файл → Экспорт»: Word, Excel, изображения PNG/JPG (ZIP), сжатый PDF (150/200/300 DPI).":
    "Menu File → Export: Word, Excel, PNG/JPG images (ZIP), compressed PDF (150/200/300 DPI).",
  "«Печать» (Ctrl+P) открывает предпросмотр всех страниц перед отправкой на принтер.":
    "Print (Ctrl+P) opens a preview of all pages before sending to the printer.",
  "«Поделиться»: скопировать путь к файлу, показать файл в папке или написать письмо.":
    "Share: copy the file path, show the file in the folder or compose an email.",
  "Подсказка: полный список сочетаний клавиш — «Настройка → Настройки → Горячие клавиши», быстрые команды — Ctrl+K.":
    "Tip: the full shortcut list is in Settings → Keyboard shortcuts; quick commands — Ctrl+K.",

  // ── v2.1.2 (пдф.txt п.3): недостающие переводы ──
  "Закрыть документ без сохранения?": "Close the document without saving?",
  "Несохранённые изменения будут потеряны.": "Unsaved changes will be lost.",
  "Настройки": "Settings",
  "Печать": "Print",
  "На передний план": "Bring to front",
  "Открыть PDF или изображение (JPEG / PNG → PDF). Откроется в новой вкладке":
    "Open a PDF or an image (JPEG / PNG → PDF). Opens in a new tab",
  "Подчёркивание — выделите область для подчёркивания": "Underline — drag a region to underline",
  "⏳ Захвачен фрагмент высокого качества...": "Capturing a high-quality fragment…",
  "☀️ Осветление — ведите кистью по тёмным местам": "Lighten — brush over dark areas",
  "✂️ Выделение — выделите фрагмент": "Select — drag to select a fragment",
  "✏️ Карандаш — рисуйте свободные линии": "Pencil — draw freehand lines",
  "🌙 Затемнение — ведите кистью по светлым местам": "Darken — brush over light areas",
  "💧 Пипетка — кликните для выбора цвета": "Eyedropper — click to pick a color",
  "💧 Сглаживание — размывает шум и зерно скана": "Smooth — blurs scan noise and grain",
  "📋 Вставка — кликните для вставки (или Ctrl+V)": "Paste — click to paste (or Ctrl+V)",
  "📌 Заметка — кликните для добавления заметки": "Note — click to add a sticky note",
  "📝 Текст — клик для вставки; клик по готовому тексту — редактирование, перетаскивание — перемещение":
    "Text — click to insert; click existing text to edit, drag to move",
  "Перемещение текста": "Move text",
  "🟢 Выделение — выделите область для подсветки": "Highlight — drag a region to highlight",
  "🧽 Ластик — ведите, чтобы стереть рисунок и текст": "Eraser — drag to erase drawings and text",
  "🧽 Ластик — стирает нарисованное пером и замазывает содержимое PDF (Ctrl+Z — отменить)":
    "Eraser — erases pen strokes and masks PDF content (Ctrl+Z to undo)",
  "Слои и отмена": "Layers and undo",

  // ── v2.1.5 (пдф.txt) ──
  "Ластик слоя": "Layer eraser",
  "Стёрто в слое фрагмента": "Erased in the fragment layer",
  "🧽 Ластик слоя — ведите внутри выбранного фрагмента, чтобы стереть в нём; вне фрагмента — стирается документ (Ctrl+Z — отменить)":
    "Layer eraser — drag inside the selected fragment to erase within it; outside it erases the document (Ctrl+Z to undo)",
  "Фрагмент стёрт с документа": "Fragment erased from the document",
  "Убрать белый фон": "Remove white background",
  "Белая бумага станет прозрачной": "White paper becomes transparent",
  "Импорт (JSON или PNG/JPEG)": "Import (JSON or PNG/JPEG)",
  "Шаблон подписи добавлен из изображения": "Signature template added from an image",
  "Не удалось импортировать изображение": "Could not import the image",
  "Файл не является изображением": "The file is not an image",

  // ── v2.1.8 (ROADMAP п. 3/5/6): Office-импорт, веб-страница в PDF, движки сжатия ──
  "Открыть Office-документ…": "Open Office document…",
  "Открыть Office-документ… (Word, Excel, PowerPoint → PDF)":
    "Open an Office document… (Word, Excel, PowerPoint → PDF)",
  "Открыть Office-документ (Word / Excel / PowerPoint / ODF → PDF)":
    "Open an Office document (Word / Excel / PowerPoint / ODF → PDF)",
  "Преобразование Office-документа…": "Converting an Office document…",
  "Конвертация выполняется внешним движком и может занять до 3 минут":
    "Conversion runs in an external engine and can take up to 3 minutes",
  "Не удалось преобразовать Office-документ": "Could not convert the Office document",
  "Проверьте, что установлен LibreOffice.": "Make sure LibreOffice is installed.",
  "Веб-страница в PDF…": "Web page to PDF…",
  "Веб-страница в PDF": "Web page to PDF",
  "Веб-страница в PDF (сохранение текста и макета)":
    "Web page to PDF (text and layout preserved)",
  "Страница будет преобразована в PDF с сохранением текста, изображений и макета":
    "The page will be converted to PDF preserving text, images and layout",
  "Преобразовать": "Convert",
  "Преобразование веб-страницы…": "Converting the web page…",
  "Не удалось преобразовать веб-страницу": "Could not convert the web page",
  "Проверьте адрес и подключение к интернету.": "Check the address and your internet connection.",
  "Сжатие усилено внешним движком": "Compression improved by an external engine",
  "Сжатие: движок {0}, {1} → {2}": "Compression: engine {0}, {1} → {2}",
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
