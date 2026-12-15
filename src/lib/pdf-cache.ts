/**
 * Page render cache: stores ImageBitmap keyed by 'source:docVersion:page:zoom:rotation'.
 * docVersion must be bumped whenever the underlying document bytes change
 * (load, delete pages, crop, undo/redo of structural ops) to avoid stale bitmaps.
 */

const pageBitmapCache = new Map<string, ImageBitmap>();
const MAX_CACHE_SIZE = 10;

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
  return pageBitmapCache.get(key) || null;
}

export function setCachedBitmap(key: string, bitmap: ImageBitmap): void {
  if (pageBitmapCache.size >= MAX_CACHE_SIZE) {
    // Evict oldest entry (first key) и освобождаем её битмап
    const firstKey = pageBitmapCache.keys().next().value;
    if (firstKey) {
      closeBitmap(pageBitmapCache.get(firstKey));
      pageBitmapCache.delete(firstKey);
    }
  }
  pageBitmapCache.set(key, bitmap);
}

/** Invalidate cache when source document changes */
export function invalidatePageCache(source?: string): void {
  if (source) {
    for (const key of pageBitmapCache.keys()) {
      if (key.startsWith(source + ":")) {
        closeBitmap(pageBitmapCache.get(key));
        pageBitmapCache.delete(key);
      }
    }
  } else {
    for (const bitmap of pageBitmapCache.values()) {
      closeBitmap(bitmap);
    }
    pageBitmapCache.clear();
  }
}
