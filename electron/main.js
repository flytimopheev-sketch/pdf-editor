const { app, BrowserWindow, Menu, dialog } = require("electron");
const path = require("path");
const { spawn } = require("child_process");
const net = require("net");

let mainWindow = null;
let serverProcess = null;
let ocrProcess = null;
// Порты выбираются свободными при запуске (см. getFreePort) —
// приложение не конфликтует с другими сервисами и не занимает фиксированные порты.
let SERVER_PORT = 0;
let OCR_PORT = 0;
const APP_DIR = path.dirname(__dirname);

// Один экземпляр приложения: повторный запуск фокусирует существующее окно
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}

app.setName("Редактор PDF");

/** Случайный свободный порт на loopback-интерфейсе */
function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

/** OCR-сервис (распознавание сканов для поиска).
 *  Запускается через ELECTRON_RUN_AS_NODE — отдельный node/bun не нужен.
 *  Слушает только 127.0.0.1 — сервис недоступен из сети. */
function startOcrService() {
  return new Promise((resolve) => {
    const nodeExe = process.execPath;
    const ocrScript = path.join(APP_DIR, "app", "ocr-service.js");
    try {
      ocrProcess = spawn(nodeExe, [ocrScript], {
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: "1",
          OCR_PORT: String(OCR_PORT),
          OCR_LANG_DIR: path.join(APP_DIR, "app", "ocr-data"),
        },
        cwd: path.join(APP_DIR, "app"),
        stdio: "inherit",
      });
      ocrProcess.on("error", (err) =>
        console.error("[main] OCR-сервис не запустился:", err)
      );
    } catch (err) {
      console.error("[main] Ошибка запуска OCR-сервиса:", err);
    }
    resolve(); // поиск по текстовому слою работает и без OCR
  });
}

function runServer() {
  return new Promise((resolve, reject) => {
    // Electron в режиме Node (ELECTRON_RUN_AS_NODE) — отдельный node не нужен
    const nodeExe = process.execPath;
    const serverScript = path.join(APP_DIR, "app", "server.js");

    serverProcess = spawn(nodeExe, [serverScript], {
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: "1",
        NODE_ENV: "production",
        NODE_PATH: path.join(APP_DIR, "app", "node_modules"),
        PORT: String(SERVER_PORT),
        // Только loopback: редактор и его API недоступны из локальной сети
        HOSTNAME: "127.0.0.1",
      },
      cwd: path.join(APP_DIR, "app"),
      stdio: "pipe",
    });

    serverProcess.on("error", (err) => {
      console.error("Failed to start server:", err);
      reject(err);
    });

    // Wait for server to be ready
    let attempts = 0;
    const maxAttempts = 30;
    const checkInterval = setInterval(() => {
      attempts++;
      const http = require("http");
      http
        .get(`http://127.0.0.1:${SERVER_PORT}/`, (res) => {
          clearInterval(checkInterval);
          resolve();
        })
        .on("error", () => {
          if (attempts >= maxAttempts) {
            clearInterval(checkInterval);
            reject(new Error("Server did not start in time"));
          }
        });
    }, 500);
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    title: "Редактор PDF",
    icon: path.join(APP_DIR, "app", "public", "app-icon-square.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.loadURL(`http://127.0.0.1:${SERVER_PORT}`);
  mainWindow.setMenuBarVisibility(false);

  // Запрет новых окон и переходов на внешние адреса
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith(`http://127.0.0.1:${SERVER_PORT}`)) {
      event.preventDefault();
    }
  });

  // ── «Сохранить перед закрытием»: при выходе с несохранёнными изменениями
  // спрашиваем пользователя. Рендерер отдаёт состояние через window.__pdfEditor.
  let forceClose = false;
  mainWindow.on("close", (event) => {
    if (forceClose) return;
    event.preventDefault();

    mainWindow.webContents
      .executeJavaScript(
        `window.__pdfEditor ? window.__pdfEditor.hasUnsavedChanges() : false`,
        true
      )
      .then(async (unsaved) => {
        if (!unsaved) {
          forceClose = true;
          mainWindow.close();
          return;
        }
        const { response } = await dialog.showMessageBox(mainWindow, {
          type: "warning",
          title: "Редактор PDF",
          message: "Сохранить изменения перед закрытием?",
          detail: "В документе есть несохранённые изменения.",
          buttons: ["Сохранить и выйти", "Выйти без сохранения", "Отмена"],
          defaultId: 0,
          cancelId: 2,
          noLink: true,
        });
        if (response === 1) {
          forceClose = true;
          mainWindow.close();
        } else if (response === 0) {
          // Запускаем сохранение (диалог «Сохранить как» внутри приложения).
          // Как только документ сохранён (hasUnsavedChanges() === false) — закрываем окно.
          mainWindow.webContents.executeJavaScript(
            `window.dispatchEvent(new CustomEvent('pdf-save'))`,
            true
          );
          let tries = 0;
          const timer = setInterval(() => {
            tries++;
            mainWindow.webContents
              .executeJavaScript(
                `window.__pdfEditor ? window.__pdfEditor.hasUnsavedChanges() : false`,
                true
              )
              .then((stillUnsaved) => {
                if (!stillUnsaved) {
                  clearInterval(timer);
                  forceClose = true;
                  mainWindow.close();
                } else if (tries > 600) {
                  clearInterval(timer); // ~5 минут — не закрываем, пользователь думает
                }
              })
              .catch(() => clearInterval(timer));
          }, 500);
        }
        // response === 2 (Отмена) — остаёмся открытыми
      })
      .catch(() => {
        // Рендерер недоступен — закрываем без вопросов
        forceClose = true;
        try {
          mainWindow.close();
        } catch {}
      });
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

function createMenu() {
  const template = [
    {
      label: "Файл",
      submenu: [
        {
          label: "Открыть PDF",
          accelerator: "CmdOrCtrl+O",
          click: () => {
            if (mainWindow) {
              mainWindow.webContents.executeJavaScript(
                `document.querySelectorAll('input[type=file]')[0]?.click()`,
                true
              );
            }
          },
        },
        {
          label: "Добавить PDF (склеить)",
          accelerator: "CmdOrCtrl+Shift+O",
          click: () => {
            if (mainWindow) {
              mainWindow.webContents.executeJavaScript(
                `window.dispatchEvent(new CustomEvent('pdf-append'))`,
                true
              );
            }
          },
        },
        { type: "separator" },
        {
          label: "Сохранить",
          accelerator: "CmdOrCtrl+S",
          click: () => {
            if (mainWindow) {
              mainWindow.webContents.executeJavaScript(
                `window.dispatchEvent(new CustomEvent('pdf-save'))`,
                true
              );
            }
          },
        },
        {
          label: "Закрыть документ",
          accelerator: "CmdOrCtrl+W",
          click: () => {
            if (mainWindow) {
              mainWindow.webContents.executeJavaScript(
                `window.dispatchEvent(new CustomEvent('pdf-close-document'))`,
                true
              );
            }
          },
        },
        { type: "separator" },
        { role: "quit", label: "Выход" },
      ],
    },
    {
      label: "Правка",
      submenu: [
        { role: "undo", label: "Отменить" },
        { role: "redo", label: "Повторить" },
        { type: "separator" },
        { role: "cut", label: "Вырезать" },
        { role: "copy", label: "Копировать" },
        { role: "paste", label: "Вставить" },
        { role: "selectAll", label: "Выделить всё" },
      ],
    },
    {
      label: "Вид",
      submenu: [
        { role: "reload", label: "Обновить" },
        { role: "resetZoom", label: "Сбросить масштаб" },
        { role: "zoomIn", label: "Увеличить" },
        { role: "zoomOut", label: "Уменьшить" },
        { type: "separator" },
        { role: "togglefullscreen", label: "Полный экран" },
      ],
    },
    {
      label: "Справка",
      submenu: [
        {
          label: "О программе",
          click: () => {
            if (mainWindow) {
              mainWindow.webContents.executeJavaScript(
                `document.querySelector('button[aria-label="О программе"]')?.click()`,
                true
              );
            }
          },
        },
      ],
    },
  ];
  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
}

app.whenReady().then(async () => {
  if (!gotSingleInstanceLock) return;
  try {
    SERVER_PORT = await getFreePort();
    OCR_PORT = await getFreePort();
    console.log("[main] Порты: сервер", SERVER_PORT, "· OCR", OCR_PORT);
    await startOcrService();
    await runServer();
    createMenu();
    createWindow();
  } catch (err) {
    console.error("Failed to start:", err);
    app.quit();
  }
});

// Повторный запуск приложения → фокус на существующее окно
app.on("second-instance", () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    // Kill the server process
    if (serverProcess) {
      serverProcess.kill();
      serverProcess = null;
    }
    if (ocrProcess) {
      ocrProcess.kill();
      ocrProcess = null;
    }
    app.quit();
  }
});

app.on("before-quit", () => {
  if (serverProcess) {
    serverProcess.kill();
    serverProcess = null;
  }
  if (ocrProcess) {
    ocrProcess.kill();
    ocrProcess = null;
  }
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0 && gotSingleInstanceLock) {
    createWindow();
  }
});
