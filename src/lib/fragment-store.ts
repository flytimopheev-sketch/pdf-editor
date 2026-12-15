/**
 * Хранилище фрагментов и шаблонов подписей (ROADMAP п. 14).
 *
 * Было: изображения фрагментов — base64-строки (dataURL) в памяти и в
 * localStorage (шаблоны подписей). Base64 — это +37 % к размеру, минимум
 * две копии (строка + бинарник при вставке) и переполнение localStorage
 * на крупных подписях.
 *
 * Стало: изображения живут как Blob + objectURL (реестр blobRegistry),
 * шаблоны подписей — в IndexedDB (блобы хранятся как есть, без base64).
 * objectURL подставляется в FragmentData.imageData — Image/canvas работают
 * с ним так же, как с dataURL.
 */

export interface StoredSignatureTemplate {
  id: string;
  name: string;
  createdAt: number;
  blob: Blob;
  /** геометрия и метаданные фрагмента (imageData не сохраняется) */
  meta: {
    x: number;
    y: number;
    width: number;
    height: number;
    sourceFileName: string;
    sourcePageIndex: number;
    sourcePageWidth: number;
    sourcePageHeight: number;
  };
}

const DB_NAME = "pdf-editor";
const DB_VERSION = 1;
const STORE = "signature-templates";

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    if (typeof indexedDB === "undefined") {
      resolve(null);
      return;
    }
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) {
          db.createObjectStore(STORE, { keyPath: "id" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

/** Все шаблоны из IndexedDB (пусто, если IDB недоступен) */
export async function idbGetAllTemplates(): Promise<StoredSignatureTemplate[]> {
  const db = await openDb();
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE, "readonly");
      const req = tx.objectStore(STORE).getAll();
      req.onsuccess = () => resolve((req.result as StoredSignatureTemplate[]) || []);
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

/** Сохранить/обновить шаблон */
export async function idbPutTemplate(t: StoredSignatureTemplate): Promise<void> {
  const db = await openDb();
  if (!db) return;
  try {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(t);
  } catch {
    // переполнение квоты и т.п. — шаблон остаётся только в сессии
  }
}

/** Удалить шаблон */
export async function idbDeleteTemplate(id: string): Promise<void> {
  const db = await openDb();
  if (!db) return;
  try {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).delete(id);
  } catch {
    // ignore
  }
}

// ── Реестр блобов: objectURL → Blob ───────────────────────────────────

const blobRegistry = new Map<string, Blob>();
const MAX_REGISTRY = 200;

/**
 * Создать objectURL для Blob и зарегистрировать его.
 * Реестр нужен для обратных преобразований (экспорт шаблонов в JSON)
 * и для освобождения памяти в closeDocument.
 */
export function registerBlobUrl(blob: Blob): string {
  const url = URL.createObjectURL(blob);
  blobRegistry.set(url, blob);
  // Реестр ограничен: самые старые URL, ещё живые в памяти, не отзываем
  // (их могут держать undo-слои) — просто не даём карте расти бесконечно.
  if (blobRegistry.size > MAX_REGISTRY) {
    const first = blobRegistry.keys().next();
    if (!first.done) blobRegistry.delete(first.value);
  }
  return url;
}

export function getRegisteredBlob(url: string): Blob | undefined {
  return blobRegistry.get(url);
}

/** Blob → dataURL (для экспорта шаблонов подписей в JSON) */
export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error("Не удалось прочитать Blob"));
    reader.readAsDataURL(blob);
  });
}

/** dataURL → Blob (для импорта шаблонов подписей из JSON) */
export function dataUrlToBlob(dataUrl: string): Blob {
  const base64 = dataUrl.split(",")[1] || "";
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: "image/png" });
}

/** Миграция старого localStorage-хранилища шаблонов (base64 JSON) → IndexedDB */
export async function migrateLegacySignatureTemplates(): Promise<void> {
  if (typeof window === "undefined") return;
  const LS_KEY = "pdf-signature-templates";
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(LS_KEY);
  } catch {
    return;
  }
  if (!raw) return;
  try {
    const parsed = JSON.parse(raw) as Array<{
      id: string;
      name: string;
      createdAt: number;
      fragment: { imageData: string } & StoredSignatureTemplate["meta"];
    }>;
    if (!Array.isArray(parsed)) return;
    let migrated = 0;
    for (const item of parsed) {
      const dataUrl = item?.fragment?.imageData;
      if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:image/")) continue;
      try {
        const blob = dataUrlToBlob(dataUrl);
        const { imageData: _img, ...meta } = item.fragment;
        await idbPutTemplate({
          id: item.id,
          name: item.name,
          createdAt: item.createdAt,
          blob,
          meta,
        });
        migrated++;
      } catch {
        // пропускаем повреждённые записи
      }
    }
    if (migrated > 0) {
      localStorage.removeItem(LS_KEY);
      console.log(`[fragment-store] мигрировано шаблонов подписей в IndexedDB: ${migrated}`);
    }
  } catch {
    // повреждённый JSON — чистим ключ
    try {
      localStorage.removeItem(LS_KEY);
    } catch {}
  }
}
