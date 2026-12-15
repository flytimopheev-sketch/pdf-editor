const { contextBridge, ipcRenderer } = require("electron");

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
});
