/**
 * Режимы цвета страницы (запрос пользователя v2.1.0):
 *  - «Оттенки серого» — цветное изображение → grayscale;
 *  - «Чёрно-белый режим» — бинаризация по порогу яркости.
 *
 * Просмотр: CSS-фильтр на канве (мгновенно, приближённо для ч/б).
 * Сохранение: точная попиксельная обработка (см. applyColorModeToPageCanvas).
 * Функции чистые — покрыты юнит-тестами (tests/color-mode.test.ts).
 */

export type ColorMode = "gray" | "bw";

/** Порог бинаризации ч/б: яркость ≥ 128 → белый, < 128 → чёрный */
export const BW_THRESHOLD = 128;

/** Классическая яркость по BT.601: 0.299R + 0.587G + 0.114B */
export function luminance(r: number, g: number, b: number): number {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

/**
 * Бинаризация RGBA-пикселей «на месте» (ImageData.data).
 * Возвращает количество изменённых пикселей.
 */
export function binarizePixels(data: Uint8ClampedArray | Uint8Array): number {
  let changed = 0;
  for (let i = 0; i + 3 < data.length; i += 4) {
    // Округление до целого убирает FP-шум на границе порога (128.000000000001 и т.п.)
    const lum = Math.round(luminance(data[i], data[i + 1], data[i + 2]));
    const target = lum >= BW_THRESHOLD ? 255 : 0;
    if (data[i] !== target || data[i + 1] !== target || data[i + 2] !== target) changed++;
    data[i] = target;
    data[i + 1] = target;
    data[i + 2] = target;
    // альфа не трогаем
  }
  return changed;
}

/** Перевод RGBA-пикселей в оттенки серого «на месте» */
export function grayscalePixels(data: Uint8ClampedArray | Uint8Array): number {
  let changed = 0;
  for (let i = 0; i + 3 < data.length; i += 4) {
    const g = Math.round(luminance(data[i], data[i + 1], data[i + 2]));
    if (data[i] !== g || data[i + 1] !== g || data[i + 2] !== g) changed++;
    data[i] = g;
    data[i + 1] = g;
    data[i + 2] = g;
  }
  return changed;
}

/** CSS-фильтр для предпросмотра (канва страницы) */
export function colorModeCssFilter(mode: ColorMode | undefined | null): string {
  if (mode === "gray") return "grayscale(1)";
  if (mode === "bw") return `grayscale(1) contrast(${BW_THRESHOLD / 16})`;
  return "";
}

/** Есть ли смысл в обработке (режим задан) */
export function hasColorMode(
  mode: ColorMode | undefined | null,
): mode is ColorMode {
  return mode === "gray" || mode === "bw";
}

/**
 * Точная обработка канвы страницы при сохранении.
 * Вызывается ПОСЛЕ отрисовки страницы и ДО наложения слоёв-аннотаций —
 * чтобы подписи/перо, добавленные пользователем, сохранили свои цвета.
 */
export function applyColorModeToPageCanvas(
  canvas: HTMLCanvasElement,
  mode: ColorMode,
): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  if (mode === "bw") {
    binarizePixels(image.data);
  } else {
    grayscalePixels(image.data);
  }
  ctx.putImageData(image, 0, 0);
}
