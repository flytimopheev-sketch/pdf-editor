/**
 * Недавние документы (запрос пользователя v2.1.0, п.4/6):
 *  - Electron: полный путь в userData/recents.json через IPC (add-recent /
 *    get-recents / open-recent) — записывается КАЖДОЕ открытие, включая
 *    кнопку тулбара и drag-and-drop (у File в Electron есть свойство path);
 *  - Веб: localStorage-список имён (путь недоступен — повторное открытие
 *    по клику показывает подсказку).
 *
 * Чистая логика списка — в mergeRecent, покрыта тестами.
 */

export interface RecentItem {
  /** Полный путь (только Electron) */
  path?: string;
  /** Имя файла */
  name: string;
  /** Каталог (только Electron) */
  dir?: string;
  /** Время открытия (мс) */
  time: number;
}

const WEB_KEY = "pdf-editor-recents-v1";
export const MAX_RECENTS = 10;

interface ElectronAPI {
  isElectron?: boolean;
  addRecent?: (path: string) => void;
  getRecentFiles?: () => Promise<Array<{ path: string; name: string; dir: string }>>;
  openRecentFile?: (path: string) => Promise<boolean>;
}

function electronAPI(): ElectronAPI | null {
  if (typeof window === "undefined") return null;
  return (window as unknown as { electronAPI?: ElectronAPI }).electronAPI ?? null;
}

export function isElectron(): boolean {
  return !!electronAPI()?.isElectron;
}

/**
 * Чистая логика: добавить документ в список недавних.
 * Ключ дедупликации — path (Electron) или name (веб). Самый свежий — первым.
 */
export function mergeRecent(
  list: RecentItem[],
  item: { path?: string; name: string },
  cap: number = MAX_RECENTS,
): RecentItem[] {
  const key = item.path || item.name;
  const rest = list.filter((r) => (r.path || r.name) !== key);
  return [{ ...item, time: Date.now() }, ...rest].slice(0, cap);
}

function readWebList(): RecentItem[] {
  try {
    const raw = localStorage.getItem(WEB_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter(
          (r) => r && typeof r.name === "string" && typeof r.time === "number",
        )
      : [];
  } catch {
    return [];
  }
}

function writeWebList(list: RecentItem[]): void {
  try {
    localStorage.setItem(WEB_KEY, JSON.stringify(list.slice(0, MAX_RECENTS)));
  } catch {
    // localStorage может быть недоступен — не критично
  }
}

/** Записать документ в недавние. filePath есть только в Electron (File.path). */
export function recordRecent(name: string, filePath?: string | null): void {
  const api = electronAPI();
  if (api?.isElectron) {
    if (filePath) {
      try {
        api.addRecent?.(filePath);
      } catch {
        // IPC может быть недоступен в старой сборке — не критично
      }
    }
    return; // путь в main-процессе знает main (открытие через диалог/argv тоже пишется там)
  }
  // Веб: только имя
  writeWebList(mergeRecent(readWebList(), { name }));
}

/** Получить список недавних (отсортирован: свежие первыми) */
export async function getRecents(): Promise<RecentItem[]> {
  const api = electronAPI();
  if (api?.isElectron) {
    try {
      const list = (await api.getRecentFiles?.()) || [];
      return list.map((r) => ({ ...r, time: 0 }));
    } catch {
      return [];
    }
  }
  return readWebList().sort((a, b) => b.time - a.time);
}

/**
 * Открыть документ из списка недавних.
 * Возвращает false, если открыть нельзя (веб — нет пути, файл удалён).
 */
export async function openRecent(item: RecentItem): Promise<boolean> {
  const api = electronAPI();
  if (api?.isElectron && item.path) {
    try {
      return (await api.openRecentFile?.(item.path)) ?? false;
    } catch {
      return false;
    }
  }
  return false;
}
