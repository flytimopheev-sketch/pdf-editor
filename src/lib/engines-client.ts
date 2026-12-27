/**
 * Типизированный клиент «движков обработки» для рендерера (ROADMAP п. 3/5/6):
 *  - статус внешних движков (qpdf, LibreOffice, MS Office, python-модули);
 *  - импорт Office-документов (Word/Excel/PowerPoint/ODF/RTF/CSV → PDF);
 *  - конвертация веб-страниц в PDF (скрытое окно Chromium);
 *  - оптимизация PDF внешним движком (qpdf / PyMuPDF) с откатом на
 *    встроенный пресет сжатия, если движки недоступны.
 *
 * Чистый клиент без логики приложения: в браузерной (веб) сборке, где мост
 * electronAPI отсутствует, все функции возвращают { available: false } —
 * вызывающий код спокойно продолжает работу (как в ocr-client.ts).
 */

export type OptimizeLevel = "standard" | "max";

/** Статус внешних движков (ответ IPC-канала «engines-status») */
export interface EnginesStatus {
  /** true — мост Electron есть и статус реально получен */
  available: boolean;
  /** Путь к qpdf или null */
  qpdf: string | null;
  /** Путь к soffice (LibreOffice) или null */
  soffice: string | null;
  /** Windows: установленное Word/Excel/PowerPoint (проверка файлов) */
  msWord: boolean;
  msExcel: boolean;
  msPowerPoint: boolean;
  /** Рабочий интерпретатор python (venv/PATH/RAPIDOCR_PYTHON) или null */
  python: string | null;
  /** Модули python: fitz (PyMuPDF), pikepdf, rapidocr */
  pythonPymupdf: boolean;
  pythonPikepdf: boolean;
  pythonRapidocr: boolean;
  /** Платформа main-процесса ("win32" | "linux" | "darwin" | "web") */
  platform: string;
}

/** Результат импорта Office-документа (IPC «import-office-doc») */
export interface OfficeImportResult {
  available: boolean;
  ok?: boolean;
  /** Пользователь закрыл диалог выбора файла */
  canceled?: boolean;
  /** Исходный файл (полный путь) */
  filePath?: string;
  /** Имя результата: базовое имя источника с расширением .pdf */
  fileName?: string;
  /** Байты готового PDF */
  bytes?: Uint8Array;
  /** Читаемое описание ошибки (если ok === false и не canceled) */
  error?: string;
}

/** Результат конвертации веб-страницы (IPC «web-to-pdf») */
export interface WebToPdfResult {
  available: boolean;
  ok?: boolean;
  /** Байты готового PDF */
  bytes?: Uint8Array;
  /** Предлагаемое имя файла (из заголовка страницы, очищенное) */
  suggestedName?: string;
  /** Нормализованный адрес страницы (http/https) */
  sourceUrl?: string;
  /** Читаемое описание ошибки */
  error?: string;
}

/** Результат оптимизации PDF (IPC «optimize-pdf-bytes») */
export interface OptimizeResult {
  available: boolean;
  ok?: boolean;
  /** Оптимизированные байты (при ok === true) */
  bytes?: Uint8Array;
  /** Какой движок сработал */
  engine?: "qpdf" | "pymupdf";
  /** Размер до/после (байты) */
  before?: number;
  after?: number;
  /** Почему не получилось: движков нет вообще / движок упал */
  reason?: "no-engine" | "engine-failed";
  /** Детали ошибки движка */
  error?: string;
}

/** Сырые полезные нагрузки IPC (приходят из preload-моста) */
interface OfficeImportPayload {
  ok?: boolean;
  canceled?: boolean;
  filePath?: string;
  fileName?: string;
  bytes?: Uint8Array;
  error?: string;
}

interface WebToPdfPayload {
  ok?: boolean;
  bytes?: Uint8Array;
  suggestedName?: string;
  sourceUrl?: string;
  error?: string;
}

interface OptimizePayload {
  ok?: boolean;
  bytes?: Uint8Array;
  engine?: string;
  before?: number;
  after?: number;
  reason?: string;
  error?: string;
}

/** Подмножество preload-моста, нужное этому клиенту (стиль ocr-client.ts) */
interface ElectronApiLike {
  isElectron?: boolean;
  enginesStatus?: (force?: boolean) => Promise<Partial<EnginesStatus>>;
  importOfficeDoc?: () => Promise<OfficeImportPayload>;
  webToPdf?: (url: string) => Promise<WebToPdfPayload>;
  optimizePdfBytes?: (bytes: Uint8Array, level: OptimizeLevel) => Promise<OptimizePayload>;
  onMenuOfficeImport?: (cb: () => void) => () => void;
  onMenuWebToPdf?: (cb: () => void) => () => void;
}

/** Достать мост Electron (null — обычный браузер без electronAPI) */
function getApi(): ElectronApiLike | null {
  const api = (window as unknown as { electronAPI?: ElectronApiLike }).electronAPI;
  return api && api.isElectron ? api : null;
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Заглушка статуса для веб-режима (моста нет) */
const WEB_ENGINES_STATUS: EnginesStatus = {
  available: false,
  qpdf: null,
  soffice: null,
  msWord: false,
  msExcel: false,
  msPowerPoint: false,
  python: null,
  pythonPymupdf: false,
  pythonPikepdf: false,
  pythonRapidocr: false,
  platform: "web",
};

/** Быстрая проверка: доступен ли слой движков (есть Electron-мост) */
export function enginesBridgeAvailable(): boolean {
  const api = getApi();
  return !!(api && api.enginesStatus);
}

/**
 * Статус внешних движков.
 * @param force true — принудительно перепроверить (сброс кэша в main-процессе)
 */
export async function getEnginesStatus(force = false): Promise<EnginesStatus> {
  const api = getApi();
  if (!api?.enginesStatus) return WEB_ENGINES_STATUS;
  try {
    const raw = await api.enginesStatus(force);
    return {
      available: true,
      qpdf: raw?.qpdf ?? null,
      soffice: raw?.soffice ?? null,
      msWord: !!raw?.msWord,
      msExcel: !!raw?.msExcel,
      msPowerPoint: !!raw?.msPowerPoint,
      python: raw?.python ?? null,
      pythonPymupdf: !!raw?.pythonPymupdf,
      pythonPikepdf: !!raw?.pythonPikepdf,
      pythonRapidocr: !!raw?.pythonRapidocr,
      platform: raw?.platform ?? "unknown",
    };
  } catch {
    // Мост есть, но статус получить не удалось — считаем движки недоступными
    return { ...WEB_ENGINES_STATUS, platform: "unknown" };
  }
}

/** Открыть Office-документ через диалог и получить PDF-байты */
export async function importOfficeDocument(): Promise<OfficeImportResult> {
  const api = getApi();
  if (!api?.importOfficeDoc) return { available: false };
  try {
    const r = await api.importOfficeDoc();
    return {
      available: true,
      ok: !!r?.ok,
      canceled: !!r?.canceled,
      filePath: r?.filePath,
      fileName: r?.fileName,
      bytes: r?.bytes instanceof Uint8Array ? r.bytes : undefined,
      error: r?.error,
    };
  } catch (e) {
    return { available: true, ok: false, error: errorMessage(e) };
  }
}

/** Конвертировать веб-страницу в PDF */
export async function webPageToPdf(url: string): Promise<WebToPdfResult> {
  const api = getApi();
  if (!api?.webToPdf) return { available: false };
  try {
    const r = await api.webToPdf(url);
    return {
      available: true,
      ok: !!r?.ok,
      bytes: r?.bytes instanceof Uint8Array ? r.bytes : undefined,
      suggestedName: r?.suggestedName,
      sourceUrl: r?.sourceUrl,
      error: r?.error,
    };
  } catch (e) {
    return { available: true, ok: false, error: errorMessage(e) };
  }
}

/**
 * Оптимизировать PDF внешним движком. Веб-режим и «no-engine» — сигнал
 * вызывающему коду тихо применить встроенный пресет сжатия (pdf-lib).
 */
export async function optimizePdfBytes(
  bytes: Uint8Array,
  level: OptimizeLevel = "standard",
): Promise<OptimizeResult> {
  const api = getApi();
  if (!api?.optimizePdfBytes) return { available: false, reason: "no-engine" };
  try {
    const r = await api.optimizePdfBytes(bytes, level);
    const engine = r?.engine === "qpdf" || r?.engine === "pymupdf" ? r.engine : undefined;
    return {
      available: true,
      ok: !!r?.ok,
      bytes: r?.bytes instanceof Uint8Array ? r.bytes : undefined,
      engine,
      before: r?.before,
      after: r?.after,
      reason: r?.reason === "no-engine" || r?.reason === "engine-failed" ? r.reason : undefined,
      error: r?.error,
    };
  } catch (e) {
    return { available: true, ok: false, reason: "engine-failed", error: errorMessage(e) };
  }
}

/** Подписка на меню «Файл → Открыть Office-документ…»; возвращает отписку */
export function onMenuOfficeImport(cb: () => void): () => void {
  const api = getApi();
  if (!api?.onMenuOfficeImport) return () => {};
  return api.onMenuOfficeImport(cb);
}

/** Подписка на меню «Файл → Веб-страница в PDF…»; возвращает отписку */
export function onMenuWebToPdf(cb: () => void): () => void {
  const api = getApi();
  if (!api?.onMenuWebToPdf) return () => {};
  return api.onMenuWebToPdf(cb);
}
