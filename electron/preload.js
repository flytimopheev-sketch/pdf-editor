const { contextBridge, ipcRenderer } = require("electron");

/**
 * Защищённый мост между рендерером и main-процессом.
 * Меню и открытие файлов идут через IPC — в рендерере нет доступа к Node,
 * а main.js больше не использует executeJavaScript-хаки.
 */
contextBridge.exposeInMainWorld("electronAPI", {
  platform: process.platform,
  isElectron: true,

  /** Запросить запуск OCR-сервиса (ленивый старт по первому запросу) */
  ensureOcr: () => ipcRenderer.invoke("ensure-ocr"),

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
