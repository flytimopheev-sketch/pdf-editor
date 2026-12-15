/**
 * Page render cache: stores ImageBitmap keyed by 'source:docVersion:page:zoom:rotation'.
 * docVersion must be bumped whenever the underlying document bytes change
 * (load, delete pages, crop, undo/redo of structural ops) to avoid stale bitmaps.
 *
 * LRU с байтовым бюджетом: одна страница A4 при zoom 3 ≈ 40 МБ (RGBA),
 * поэтому лимит «по числу записей» переполнял память на крупных зумах.
 * Оценка размера: width × height × 4. При обращении запись поднимается
 * в конец очереди (Map сохраняет порядок вставки), вытесняется самая старая.
 */

interface CacheEntry {
  bitmap: ImageBitmap;
  bytes: number;
}

const pageBitmapCache = new Map<string, CacheEntry>();
const MAX_CACHE_BYTES = 160 * 1024 * 1024; // ~150 МБ
const MIN_CACHE_ENTRIES = 4;               // не вымывать совсем маленькие кэши
let totalBytes = 0;

function bitmapBytes(bitmap: ImageBitmap): number {
  try {
    return Math.max(1, bitmap.width) * Math.max(1, bitmap.height) * 4;
  } catch {
    return 8 * 1024 * 1024; // разумный запас, если размеры недоступны
  }
}

/** Освободить битмап (close() возвращает память ImageBitmap) */
function closeBitmap(bitmap: ImageBitmap | undefined): void {
  try {
    bitmap?.close?.();
  } catch {
    // битмап мог быть уже закрыт — не критично
  }
}

export function pageCacheKey(
  source: string,
  docVersion: number,
  page: number,
  zoom: number,
  rotation: number
): string {
  return `${source}:${docVersion}:${page}:${zoom}:${rotation}`;
}

export function getCachedBitmap(key: string): ImageBitmap | null {
  const entry = pageBitmapCache.get(key);
  if (!entry) return null;
  // LRU: поднимаем запись в конец очереди
  pageBitmapCache.delete(key);
  pageBitmapCache.set(key, entry);
  return entry.bitmap;
}

export function setCachedBitmap(key: string, bitmap: ImageBitmap): void {
  // Замена существующей записи — освобождаем старый битмап
  const existing = pageBitmapCache.get(key);
  if (existing) {
    totalBytes -= existing.bytes;
    closeBitmap(existing.bitmap);
    pageBitmapCache.delete(key);
  }
  const entry: CacheEntry = { bitmap, bytes: bitmapBytes(bitmap) };
  totalBytes += entry.bytes;
  pageBitmapCache.set(key, entry);
  evictIfNeeded();
}

function evictIfNeeded(): void {
  while (totalBytes > MAX_CACHE_BYTES && pageBitmapCache.size > MIN_CACHE_ENTRIES) {
    const oldest = pageBitmapCache.entries().next();
    if (oldest.done) break;
    const [key, entry] = oldest.value;
    closeBitmap(entry.bitmap);
    pageBitmapCache.delete(key);
    totalBytes -= entry.bytes;
  }
}

/** Invalidate cache when source document changes */
export function invalidatePageCache(source?: string): void {
  if (source) {
    for (const key of Array.from(pageBitmapCache.keys())) {
      if (key.startsWith(source + ":")) {
        const entry = pageBitmapCache.get(key);
        if (entry) {
          closeBitmap(entry.bitmap);
          pageBitmapCache.delete(key);
          totalBytes -= entry.bytes;
        }
      }
    }
  } else {
    for (const entry of pageBitmapCache.values()) {
      closeBitmap(entry.bitmap);
    }
    pageBitmapCache.clear();
    totalBytes = 0;
  }
}

/** Диагностика: суммарный объём кэша в байтах */
export function pageCacheBytes(): number {
  return totalBytes;
}
