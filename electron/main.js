const { app, BrowserWindow, Menu, dialog, ipcMain } = require("electron");
const path = require("path");
const fs = require("fs");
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
 *  Слушает только 127.0.0.1 — сервис недоступен из сети.
 *  Сам процесс лёгкий; tesseract-воркер создаётся по первому запросу
 *  и выгружается после простоя (см. node-server.cjs). */
function startOcrService() {
  return new Promise((resolve) => {
    if (ocrProcess) return resolve(); // уже запущен (ensure-ocr)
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
      ocrProcess.on("exit", () => {
        ocrProcess = null;
      });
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
  // Флаг closing защищает от повторного диалога/таймера, если close
  // срабатывает несколько раз до завершения обработки.
  let forceClose = false;
  let closing = false;
  let savePollTimer = null;

  mainWindow.on("close", (event) => {
    if (forceClose) return; // разрешённое закрытие
    event.preventDefault();
    if (closing) return;    // диалог сохранения уже идёт — игнорируем повтор
    closing = true;

    const askUnsaved = () =>
      mainWindow && !mainWindow.isDestroyed()
        ? mainWindow.webContents.executeJavaScript(
            `window.__pdfEditor ? window.__pdfEditor.hasUnsavedChanges() : false`,
            true
          )
        : Promise.resolve(false);

    askUnsaved()
      .then(async (unsaved) => {
        if (!unsaved) {
          forceClose = true;
          closing = false;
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
          closing = false;
          mainWindow.close();
        } else if (response === 0) {
          // Запускаем сохранение (диалог «Сохранить как» внутри приложения).
          // Как только документ сохранён (hasUnsavedChanges() === false) — закрываем окно.
          mainWindow.webContents.executeJavaScript(
            `window.dispatchEvent(new CustomEvent('pdf-save'))`,
            true
          );
          let tries = 0;
          savePollTimer = setInterval(() => {
            tries++;
            if (!mainWindow || mainWindow.isDestroyed()) {
              if (savePollTimer) clearInterval(savePollTimer);
              savePollTimer = null;
              return;
            }
            mainWindow.webContents
              .executeJavaScript(
                `window.__pdfEditor ? window.__pdfEditor.hasUnsavedChanges() : false`,
                true
              )
              .then((stillUnsaved) => {
                if (!stillUnsaved) {
                  if (savePollTimer) clearInterval(savePollTimer);
                  savePollTimer = null;
                  forceClose = true;
                  closing = false;
                  mainWindow.close();
                } else if (tries > 600) {
                  if (savePollTimer) clearInterval(savePollTimer);
                  savePollTimer = null;
                  closing = false; // ~5 минут — не закрываем, пользователь думает
                }
              })
              .catch(() => {
                if (savePollTimer) clearInterval(savePollTimer);
                savePollTimer = null;
                closing = false;
              });
          }, 500);
        } else {
          // Отмена — снова разрешаем закрытие (следующий close начнёт заново)
          closing = false;
        }
      })
      .catch(() => {
        // Рендерер недоступен — закрываем без вопросов
        forceClose = true;
        closing = false;
        try {
          mainWindow.close();
        } catch {}
      });
  });

  mainWindow.on("closed", () => {
    if (savePollTimer) {
      clearInterval(savePollTimer);
      savePollTimer = null;
    }
    mainWindow = null;
  });
}

// ── Открытие PDF-файлов: диалог, argv (двойной клик по файлу) и недавние ──

let pendingOpenPath = null;

function openPdfFromPath(filePath) {
  pendingOpenPath = null; // файл забран — таймер открытия больше не нужен
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return;
    const data = fs.readFileSync(filePath);
    app.addRecentDocument(filePath); // GTK «Недавние документы»
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
      mainWindow.focus();
      mainWindow.webContents.send(
        "open-pdf-file",
        path.basename(filePath),
        new Uint8Array(data)
      );
    } else {
      pendingOpenPath = filePath; // окно ещё не готово — отдаст consume-pending-file
    }
  } catch (err) {
    dialog.showErrorBox(
      "Редактор PDF",
      `Не удалось открыть файл:\n${filePath}\n\n${err.message}`
    );
  }
}

async function openPdfViaDialog() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
    title: "Открыть PDF",
    filters: [{ name: "PDF-документы", extensions: ["pdf"] }],
    properties: ["openFile"],
  });
  if (canceled || !filePaths[0]) return;
  openPdfFromPath(filePaths[0]);
}

/** PDF-файл в аргументах запуска (associация .pdf: Exec ... %f) */
function argvPdfPath(argv) {
  for (let i = argv.length - 1; i >= 0; i--) {
    const a = argv[i];
    if (a && typeof a === "string" && a.toLowerCase().endsWith(".pdf") && !a.startsWith("-")) {
      try {
        if (fs.existsSync(a)) return a;
      } catch {}
    }
  }
  return null;
}

// Меню приложения → рендерер через IPC (без executeJavaScript-хаков)
ipcMain.handle("ensure-ocr", async () => {
  await startOcrService();
  return true;
});

// Рендерер забирает файл, переданный при запуске (раньше загрузки обработчика)
ipcMain.handle("consume-pending-file", () => {
  const p = pendingOpenPath;
  pendingOpenPath = null;
  if (!p || !fs.existsSync(p)) return null;
  try {
    const data = fs.readFileSync(p);
    app.addRecentDocument(p);
    return { name: path.basename(p), data: new Uint8Array(data) };
  } catch {
    return null;
  }
});

function createMenu() {
  const send = (action) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("menu-action", action);
    }
  };
  const template = [
    {
      label: "Файл",
      submenu: [
        {
          label: "Открыть PDF…",
          accelerator: "CmdOrCtrl+O",
          click: () => openPdfViaDialog(),
        },
        {
          label: "Добавить PDF (склеить)",
          accelerator: "CmdOrCtrl+Shift+O",
          click: () => send("append"),
        },
        { type: "separator" },
        {
          label: "Сохранить",
          accelerator: "CmdOrCtrl+S",
          click: () => send("save"),
        },
        {
          label: "Закрыть документ",
          accelerator: "CmdOrCtrl+W",
          click: () => send("close-document"),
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
          click: () => send("about"),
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
    // Открытие файла из аргументов запуска (двойной клик по .pdf, xdg-open).
    // Рендерер может смонтироваться дольше — оставляем путь как pending:
    // страница сама заберёт его через consume-pending-file после старта.
    const argPath = argvPdfPath(process.argv);
    if (argPath) {
      pendingOpenPath = argPath;
      setTimeout(() => {
        if (pendingOpenPath) {
          const p = pendingOpenPath;
          openPdfFromPath(p);
        }
      }, 1500);
    }
  } catch (err) {
    console.error("Failed to start:", err);
    app.quit();
  }
});

// Повторный запуск приложения → фокус на существующее окно + открытие файла
app.on("second-instance", (_event, argv) => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
  const argPath = argvPdfPath(argv);
  if (argPath) openPdfFromPath(argPath);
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
