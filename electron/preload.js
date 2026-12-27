const { contextBridge, ipcRenderer, webUtils } = require("electron");

/**
 * Защищённый мост между рендерером и main-процессом.
 * Меню и открытие файлов идут через IPC — в рендерере нет доступа к Node.
 *
 * Новое (ROADMAP п. 13/18/19/20):
 *  - ocrImage: бинарный OCR через main-процесс (без HTTP-прокси и base64);
 *  - notifySaveState: состояние сохранения для «сохранить перед закрытием»;
 *  - getRecentFiles/openRecentFile: список недавних документов в UI;
 *  - getMemoryMetrics: метрики памяти для окна диагностики.
 */
contextBridge.exposeInMainWorld("electronAPI", {
  platform: process.platform,
  isElectron: true,

  /** Запросить запуск OCR-сервиса (ленивый старт по первому запросу) */
  ensureOcr: () => ipcRenderer.invoke("ensure-ocr"),

  /** Распознать страницу: бинарный JPEG (Uint8Array) → { words, text } */
  ocrImage: (bytes) => ipcRenderer.invoke("ocr-image", bytes),

  /** Сообщить main-процессу состояние сохранения (вместо executeJavaScript-опроса) */
  notifySaveState: (state) => ipcRenderer.send("renderer-save-state", state),

  /** Список недавних документов: [{ path, name, dir }] */
  getRecentFiles: () => ipcRenderer.invoke("get-recents"),

  /** Открыть документ из списка недавних */
  openRecentFile: (filePath) => ipcRenderer.invoke("open-recent", filePath),

  /** v2.1.0: записать документ в недавние (открытие через тулбар/drag-and-drop) */
  addRecent: (filePath) => ipcRenderer.invoke("add-recent", filePath),

  /** v2.1.0: «Поделиться» — путь последнего открытого файла (или null) */
  getLastFilePath: () => ipcRenderer.invoke("get-last-file"),

  /** v2.1.0: «Поделиться» — показать файл в папке */
  revealLastFile: (filePath) => ipcRenderer.invoke("reveal-file", filePath),

  /** v2.1.1 (правка 1): «Поделиться» — открыть почтовый клиент с вложением */
  sendByEmail: () => ipcRenderer.invoke("send-by-email"),

  /**
   * v2.1.1 (правка 1): путь файла на диске.
   * В Electron ≥ 32 свойство File.path удалено — получаем путь только через
   * webUtils.getPathForFile. Без этого «Показать в папке» и «Отправить по
   * почте» не знают, откуда открыт документ.
   */
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return null;
    }
  },

  /** v2.1.0: «Файл → Выход» (с диалогом несохранённых изменений в main) */
  quitApp: () => ipcRenderer.invoke("app-quit"),

  /** Метрики памяти Electron (app.getAppMetrics + process.memoryUsage) */
  getMemoryMetrics: () => ipcRenderer.invoke("get-memory-metrics"),

  /** Забрать PDF-файл, переданный при запуске (argv / xdg-open), если он есть */
  consumePendingFile: () => ipcRenderer.invoke("consume-pending-file"),

  /** Подписка на действия меню приложения («save», «append», …) */
  onMenuAction: (callback) => {
    const handler = (_event, action) => callback(action);
    ipcRenderer.on("menu-action", handler);
    return () => ipcRenderer.removeListener("menu-action", handler);
  },

  /** Подписка на открытие PDF-файла из main-процесса (диалог, argv, недавние) */
  onOpenPdfFile: (callback) => {
    const handler = (_event, fileName, data) => callback(fileName, data);
    ipcRenderer.on("open-pdf-file", handler);
    return () => ipcRenderer.removeListener("open-pdf-file", handler);
  },

  // ── Движки обработки (ROADMAP п. 3/5/6) ────────────────────────────

  /**
   * Статус внешних движков (qpdf, LibreOffice, MS Office, python-модули).
   * @param {boolean} [force] — true: выполнить проверки заново (сброс кэша)
   * @returns {Promise<{qpdf,soffice,msWord,msExcel,msPowerPoint,python,pythonPymupdf,pythonPikepdf,pythonRapidocr,platform}>}
   */
  enginesStatus: (force) => ipcRenderer.invoke("engines-status", !!force),

  /**
   * Открыть Office-документ (диалог) и конвертировать в PDF.
   * @returns {Promise<{ok:boolean, canceled?:boolean, filePath?:string, fileName?:string, bytes?:Uint8Array, error?:string}>}
   */
  importOfficeDoc: () => ipcRenderer.invoke("import-office-doc"),

  /**
   * Конвертировать веб-страницу в PDF (скрытое окно Chromium + printToPDF).
   * @param {string} url — адрес http/https
   * @returns {Promise<{ok:boolean, bytes?:Uint8Array, suggestedName?:string, sourceUrl?:string, error?:string}>}
   */
  webToPdf: (url) => ipcRenderer.invoke("web-to-pdf", url),

  /**
   * Оптимизировать PDF внешним движком (qpdf или PyMuPDF).
   * @param {Uint8Array} bytes — байты документа
   * @param {"standard"|"max"} [level] — уровень сжатия
   * @returns {Promise<{ok:boolean, bytes?:Uint8Array, engine?:string, before?:number, after?:number, reason?:string, error?:string}>}
   */
  optimizePdfBytes: (bytes, level) => ipcRenderer.invoke("optimize-pdf-bytes", bytes, level),

  /** Меню «Файл → Открыть Office-документ…» (Ctrl+Alt+O): рендерер сам зовёт importOfficeDoc */
  onMenuOfficeImport: (callback) => {
    const handler = () => callback();
    ipcRenderer.on("menu:office-import", handler);
    return () => ipcRenderer.removeListener("menu:office-import", handler);
  },

  /** Меню «Файл → Веб-страница в PDF…» (Ctrl+Shift+U): рендерер сам зовёт webToPdf */
  onMenuWebToPdf: (callback) => {
    const handler = () => callback();
    ipcRenderer.on("menu:web-to-pdf", handler);
    return () => ipcRenderer.removeListener("menu:web-to-pdf", handler);
  },
});
