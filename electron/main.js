const { app, BrowserWindow, Menu, dialog, ipcMain, protocol } = require("electron");
const path = require("path");
const fs = require("fs");
const { spawn } = require("child_process");
const net_ = require("net");

let mainWindow = null;
let serverProcess = null;
let ocrProcess = null;
// Порты выбираются свободными при запуске (см. getFreePort) —
// приложение не конфликтует с другими сервисами и не занимает фиксированные порты.
let SERVER_PORT = 0;
let OCR_PORT = 0;
const APP_DIR = path.dirname(__dirname);

// ── Статический экспорт (ROADMAP п. 19) ─────────────────────────────
// Рендерер грузится из app/ (index.html + _next) через собственный
// протокол app:// — Node-сервер больше не нужен (минус процесс, минус порт).
const STATIC_DIR = path.join(APP_DIR, "app");
const INDEX_HTML = path.join(STATIC_DIR, "index.html");
const isStaticExport = () => fs.existsSync(INDEX_HTML);

// Один экземпляр приложения: повторный запуск фокусирует существующее окно
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}

app.setName("Редактор PDF");

// app:// — стандартный протокол (можно делать fetch из рендерера)
protocol.registerSchemesAsPrivileged([
  { scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

const MIME_MAP = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".wasm": "application/wasm",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".map": "application/json",
};

/** Обработка app://<host><path> → файл из app/ */
function handleAppProtocol(request) {
  try {
    const u = new URL(request.url);
    let pathname = decodeURIComponent(u.pathname);
    if (pathname === "/" || pathname === "") pathname = "/index.html";
    const filePath = path.normalize(path.join(STATIC_DIR, pathname));
    // Защита от выхода за пределы каталога приложения
    if (!filePath.startsWith(STATIC_DIR)) {
      return new Response("Forbidden", { status: 403 });
    }
    const data = fs.readFileSync(filePath);
    return new Response(data, {
      headers: {
        "Content-Type": MIME_MAP[path.extname(filePath).toLowerCase()] || "application/octet-stream",
        "Cache-Control": "no-cache",
      },
    });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}

/** Случайный свободный порт на loopback-интерфейсе */
function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net_.createServer();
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

/** Fallback: Node-сервер standalone-сборки. Используется, только если
 *  статический экспорт отсутствует (нестандартная сборка пакета). */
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
    // v2.1.2 (пдф.txt п.2): иконка окна — текущий логотип (logo-new2,
    // прозрачные углы). Прежний app-icon-square.png был «матовым» вариантом
    // и у части окружений выглядел как старый значок в панели задач.
    icon: path.join(APP_DIR, "app", "logo-new2.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  const allowedOrigin = isStaticExport()
    ? "app://local"
    : `http://127.0.0.1:${SERVER_PORT}`;
  mainWindow.loadURL(
    isStaticExport() ? "app://local/index.html" : `http://127.0.0.1:${SERVER_PORT}`
  );
  mainWindow.setMenuBarVisibility(false);

  // Запрет новых окон и переходов на внешние адреса
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith(allowedOrigin)) {
      event.preventDefault();
    }
  });

  // ── «Сохранить перед закрытием»: при выходе с несохранёнными изменениями
  // спрашиваем пользователя. Состояние рендерер присылает через IPC
  // (renderer-save-state) — опроса executeJavaScript больше нет (п. 19).
  // Если состояние ещё не приходило — используем резервный опрос.
  let forceClose = false;
  let closing = false;
  let savePollTimer = null;

  const askUnsavedFallback = () =>
    mainWindow && !mainWindow.isDestroyed()
      ? mainWindow.webContents.executeJavaScript(
          `window.__pdfEditor ? window.__pdfEditor.hasUnsavedChanges() : false`,
          true
        )
      : Promise.resolve(false);

  mainWindow.on("close", (event) => {
    if (forceClose) return; // разрешённое закрытие
    event.preventDefault();
    if (closing) return;    // диалог сохранения уже идёт — игнорируем повтор
    closing = true;

    const askUnsaved = () =>
      rendererState.known
        ? Promise.resolve(rendererState.hasUnsavedChanges && rendererState.hasDocument)
        : askUnsavedFallback();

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
          // Как только рендерер пришлёт hasUnsavedChanges: false — закрываем окно.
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
            const stillUnsaved = rendererState.known
              ? rendererState.hasUnsavedChanges && rendererState.hasDocument
              : null;
            if (stillUnsaved === false) {
              if (savePollTimer) clearInterval(savePollTimer);
              savePollTimer = null;
              forceClose = true;
              closing = false;
              mainWindow.close();
            } else if (stillUnsaved === null && tries > 600) {
              if (savePollTimer) clearInterval(savePollTimer);
              savePollTimer = null;
              closing = false; // ~5 минут — не закрываем, пользователь думает
            } else if (rendererState.known && tries > 600) {
              if (savePollTimer) clearInterval(savePollTimer);
              savePollTimer = null;
              closing = false;
            }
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
// Последний открытый/сохранённый файл (для «Поделиться»: путь, показать в папке)
let lastOpenedPath = null;

// ── Недавние документы (ROADMAP п. 20) ──────────────────────────────
// Список хранится в userData/recents.json, показывается в меню
// «Файл → Открыть недавние» и в шапке приложения (popover «Недавние»).
const MAX_RECENTS = 10;

function recentsFilePath() {
  try {
    return path.join(app.getPath("userData"), "recents.json");
  } catch {
    return null;
  }
}

function loadRecents() {
  const file = recentsFilePath();
  if (!file) return [];
  try {
    const raw = fs.readFileSync(file, "utf8");
    const list = JSON.parse(raw);
    return Array.isArray(list) ? list.filter((p) => typeof p === "string") : [];
  } catch {
    return [];
  }
}

function saveRecents(list) {
  const file = recentsFilePath();
  if (!file) return;
  try {
    fs.writeFileSync(file, JSON.stringify(list.slice(0, MAX_RECENTS), null, 2), "utf8");
  } catch {
    // ignore
  }
}

function pushRecent(filePath) {
  const list = loadRecents().filter((p) => p !== filePath);
  list.unshift(filePath);
  saveRecents(list);
  createMenu(); // пересобираем меню с новым списком
}

function openPdfFromPath(filePath) {
  pendingOpenPath = null; // файл забран — таймер открытия больше не нужен
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return;
    const data = fs.readFileSync(filePath);
    app.addRecentDocument(filePath); // GTK «Недавние документы»
    pushRecent(filePath);
    lastOpenedPath = filePath;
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

// ── IPC: OCR, недавние, память, состояние сохранения ────────────────

// Меню приложения → рендерер через IPC (без executeJavaScript-хаков)
ipcMain.handle("ensure-ocr", async () => {
  await startOcrService();
  return true;
});

/**
 * OCR через IPC (п. 13/19): рендерер шлёт бинарный JPEG (Uint8Array),
 * main делает HTTP-запрос в OCR-сервис на 127.0.0.1 и возвращает JSON.
 * Никаких промежуточных base64-копий.
 */
ipcMain.handle("ocr-image", async (_event, bytes) => {
  await startOcrService();
  const body = Buffer.from(bytes);
  const res = await fetch(`http://127.0.0.1:${OCR_PORT}/ocr`, {
    method: "POST",
    headers: { "Content-Type": "image/jpeg" },
    body,
    signal: AbortSignal.timeout(280_000),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error((data && data.error) || `OCR HTTP ${res.status}`);
  }
  return data;
});

// Список недавних документов для UI
ipcMain.handle("get-recents", () => {
  return loadRecents().map((p) => ({
    path: p,
    name: path.basename(p),
    dir: path.dirname(p),
  }));
});

// v2.1.0: записать документ в недавние из РЕНДЕРЕРА (открытие через кнопку
// тулбара / drag-and-drop — раньше эти пути не записывались, и кнопка
// «Недавние» оставалась пустой — запрос пользователя v2.1.0 п.4)
ipcMain.handle("add-recent", (_event, filePath) => {
  if (typeof filePath !== "string" || !filePath) return false;
  try {
    if (!fs.existsSync(filePath)) return false;
    pushRecent(filePath);
    lastOpenedPath = filePath;
    return true;
  } catch {
    return false;
  }
});

// v2.1.0: «Поделиться» — путь последнего файла
ipcMain.handle("get-last-file", () => lastOpenedPath);

// v2.1.0: «Поделиться» — показать файл в папке (файловый менеджер)
ipcMain.handle("reveal-file", (_event, filePath) => {
  const p = typeof filePath === "string" && filePath ? filePath : lastOpenedPath;
  if (p && fs.existsSync(p)) {
    const { shell } = require("electron");
    shell.showItemInFolder(p);
    return true;
  }
  return false;
});

// v2.1.1 (правка 1): «Отправить по почте» — открыть почтовый клиент с вложением.
// На РЕД ОС используем xdg-email (он открывает выбранный в системе почтовый
// клиент и умеет вкладывать файл); если xdg-email недоступен/не удался —
// откат на shell.openExternal(mailto) — откроет почтовый клиент по умолчанию.
ipcMain.handle("send-by-email", async (_event, filePath) => {
  const { shell } = require("electron");
  const p = typeof filePath === "string" && filePath ? filePath : lastOpenedPath;
  const subject = p ? path.basename(p) : "Редактор PDF";

  const openMailto = () =>
    shell
      .openExternal(`mailto:?subject=${encodeURIComponent(subject)}`)
      .then(() => true)
      .catch(() => false);

  if (p && fs.existsSync(p)) {
    const ok = await new Promise((resolve) => {
      let settled = false;
      const done = (v) => {
        if (!settled) {
          settled = true;
          resolve(v);
        }
      };
      // xdg-email может ждать закрытия почтового клиента — не блокируем UI дольше 8 с
      const timer = setTimeout(() => done(true), 8000);
      try {
        const child = spawn(
          "xdg-email",
          ["--attach", p, "--subject", subject],
          { detached: true, stdio: "ignore" }
        );
        child.on("error", () => {
          clearTimeout(timer);
          done(null); // команды нет → fallback на mailto
        });
        child.on("exit", (code) => {
          clearTimeout(timer);
          done(code === 0 ? true : null);
        });
      } catch {
        clearTimeout(timer);
        done(null);
      }
    });
    if (ok === true) return true;
  }

  return openMailto();
});

// v2.1.0: «Файл → Выход» (окно само спросит про несохранённые изменения —
// обработчик close в createWindow остаётся в силе)
ipcMain.handle("app-quit", () => {
  app.quit();
  return true;
});

// Открыть документ из списка недавних (файл читает main — sandbox рендерера)
ipcMain.handle("open-recent", (_event, filePath) => {
  if (typeof filePath === "string" && fs.existsSync(filePath)) {
    openPdfFromPath(filePath);
    return true;
  }
  return false;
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

// ── Состояние сохранения (п. 19): вместо опроса executeJavaScript ──
let rendererState = { known: false, hasDocument: false, hasUnsavedChanges: false };

ipcMain.on("renderer-save-state", (_event, state) => {
  if (state && typeof state === "object") {
    rendererState = {
      known: true,
      hasDocument: !!state.hasDocument,
      hasUnsavedChanges: !!state.hasUnsavedChanges,
    };
  }
});

// ── Метрики памяти (п. 18): окно диагностики в рендерере ────────────
ipcMain.handle("get-memory-metrics", () => {
  let metrics = [];
  try {
    metrics = app.getAppMetrics();
  } catch {}
  return {
    metrics,
    process: {
      rss: process.memoryUsage().rss,
      heapUsed: process.memoryUsage().heapUsed,
      heapTotal: process.memoryUsage().heapTotal,
      external: process.memoryUsage().external,
      arrayBuffers: process.memoryUsage().arrayBuffers,
      uptime: Math.round(process.uptime()),
      versions: { electron: process.versions.electron, node: process.versions.node },
    },
  };
});

function createMenu() {
  const send = (action) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("menu-action", action);
    }
  };
  // Недавние документы в меню (п. 20)
  const recents = loadRecents();
  const recentItems = recents.length
    ? recents.map((p) => ({
        label: path.basename(p),
        toolTip: p,
        click: () => openPdfFromPath(p),
      }))
    : [{ label: "Нет недавних документов", enabled: false }];
  // v2.1.0: структура согласована со встроенной строкой меню приложения
  const template = [
    {
      label: "Файл",
      submenu: [
        {
          label: "Открыть…",
          accelerator: "CmdOrCtrl+O",
          click: () => openPdfViaDialog(),
        },
        {
          label: "Добавить PDF (склеить)",
          accelerator: "CmdOrCtrl+Shift+O",
          click: () => send("append"),
        },
        {
          label: "Открыть недавние",
          submenu: recentItems,
        },
        { type: "separator" },
        {
          label: "Сохранить как…",
          accelerator: "CmdOrCtrl+S",
          click: () => send("save"),
        },
        {
          label: "Печать",
          accelerator: "CmdOrCtrl+P",
          click: () => send("print"),
        },
        { type: "separator" },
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
      label: "Инструменты",
      submenu: [
        {
          label: "Настройки панели инструментов",
          click: () => send("settings"),
        },
      ],
    },
    {
      label: "Настройка",
      submenu: [
        {
          label: "Настройки…",
          click: () => send("settings"),
        },
        { type: "separator" },
        { role: "resetZoom", label: "Сбросить масштаб окна" },
        { role: "zoomIn", label: "Увеличить окно" },
        { role: "zoomOut", label: "Уменьшить окно" },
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
        {
          label: "Инструкция как пользоваться",
          click: () => send("help"),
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
    OCR_PORT = await getFreePort();
    console.log("[main] Режим:", isStaticExport() ? "статический экспорт (app://)" : "standalone-сервер", "· OCR порт", OCR_PORT);
    await startOcrService();

    if (isStaticExport()) {
      // П.19: статический экспорт — без Node-сервера
      protocol.handle("app", handleAppProtocol);
    } else {
      SERVER_PORT = await getFreePort();
      await runServer();
    }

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
