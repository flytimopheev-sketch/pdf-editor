/**
 * v2.1.4 (FIX 1): общий сэмплер цвета фона страницы под штрихом ластика.
 * Один алгоритм для экрана (canvas-viewer) и для сохранения (page.tsx) —
 * раньше это были две копии, и цвет заплатки в файле отличался от превью.
 *
 * Почему мода + фильтр по яркости: в плотном тексте кольцо сэмплов попадает
 * в анти-алиасные пиксели букв, «мода» загрязняется и заплатка становится
 * серой. 95-й перцентиль яркости самих сэмплов отделяет «бумагу» от букв:
 * вокруг штриха почти всегда фон, поэтому L95 ≈ яркость бумаги, а всё
 * темнее L95-40 — буквы и их ореолы. Перцентиль относительный, поэтому
 * на тёмных страницах фильтр сохраняет доминирующую «бумагу» этой страницы.
 */

interface RawSample {
  r: number;
  g: number;
  b: number;
}

/** Мода квантованных (шаг 16) цветов с усреднением внутри ведра —
 *  квантование склеивает близкие оттенки, шум скана не дробит статистику. */
function modeColor(samples: RawSample[]): string {
  const Q = 16;
  const freq = new Map<number, { n: number; r: number; g: number; b: number }>();
  for (const s of samples) {
    const q = ((s.r / Q) | 0) * 10000 + ((s.g / Q) | 0) * 100 + ((s.b / Q) | 0);
    const cur = freq.get(q);
    if (cur) {
      cur.n++; cur.r += s.r; cur.g += s.g; cur.b += s.b;
    } else {
      freq.set(q, { n: 1, r: s.r, g: s.g, b: s.b });
    }
  }
  let best: { n: number; r: number; g: number; b: number } | null = null;
  for (const v of freq.values()) {
    if (!best || v.n > best.n) best = v;
  }
  if (!best) return "rgb(255, 255, 255)";
  return `rgb(${Math.round(best.r / best.n)}, ${Math.round(best.g / best.n)}, ${Math.round(best.b / best.n)})`;
}

/**
 * Точки по периметру прямоугольника (координаты документа) — для сэмплирования
 * фона вокруг ПРЯМОУГОЛЬНОЙ заплатки ластика («Удалить выделенный фрагмент»,
 * v2.1.5 п.2). Сэмплер смещается наружу от каждой точки на 1.35×radius,
 * поэтому периметр даёт цвет бумаги сразу за границей прямоугольника.
 */
export function rectPerimeterPoints(rect: {
  x: number;
  y: number;
  width: number;
  height: number;
}): Array<{ x: number; y: number }> {
  const pts: Array<{ x: number; y: number }> = [];
  const perSide = 4; // по 5 точек на сторону — достаточно для моды цвета
  const { x, y, width: w, height: h } = rect;
  for (let i = 0; i <= perSide; i++) {
    const tt = i / perSide;
    pts.push({ x: x + w * tt, y }); // верхняя грань
    pts.push({ x: x + w * tt, y: y + h }); // нижняя грань
    pts.push({ x, y: y + h * tt }); // левая грань
    pts.push({ x: x + w, y: y + h * tt }); // правая грань
  }
  return pts;
}

export function sampleEraserBackgroundColor(
  ctx: CanvasRenderingContext2D,
  canvasWidth: number,
  canvasHeight: number,
  samplePointsPx: Array<{ x: number; y: number }>, // уже в пикселях канваса
  radiusPx: number,
): string {
  const fallback = "rgb(255, 255, 255)";
  if (samplePointsPx.length === 0) return fallback;
  try {
    const off = Math.max(2, radiusPx * 1.35);
    const step = Math.max(1, Math.floor(samplePointsPx.length / 10));
    const offsets: Array<[number, number]> = [
      [off, 0], [-off, 0], [0, off], [0, -off],
      [off, off], [-off, -off], [off, -off], [-off, off],
    ];
    // 1-й проход: сырые сэмплы. Один getImageData на точку кольца — патч 3×3
    // гасит пиксельный шум скана; производительность не критична (страница
    // обрабатывается один раз за штрих при сохранении, у экрана есть кэш).
    const raw: RawSample[] = [];
    for (let i = 0; i < samplePointsPx.length; i += step) {
      const cx = samplePointsPx[i].x;
      const cy = samplePointsPx[i].y;
      for (const [ox, oy] of offsets) {
        const x = Math.round(cx + ox);
        const y = Math.round(cy + oy);
        if (x < 0 || y < 0 || x >= canvasWidth || y >= canvasHeight) continue;
        const px = Math.max(0, x - 1);
        const py = Math.max(0, y - 1);
        const pw = Math.min(3, canvasWidth - px);
        const ph = Math.min(3, canvasHeight - py);
        const patch = ctx.getImageData(px, py, pw, ph).data;
        for (let k = 0; k < pw * ph; k++) {
          if (patch[k * 4 + 3] < 32) continue; // прозрачные пиксели не учитываем
          raw.push({ r: patch[k * 4], g: patch[k * 4 + 1], b: patch[k * 4 + 2] });
        }
      }
    }
    if (raw.length === 0) return fallback;

    // 2-й проход: фильтр «бумаги» по яркости (см. пояснение в шапке файла).
    const lum = new Float64Array(raw.length);
    for (let i = 0; i < raw.length; i++) {
      lum[i] = 0.2126 * raw[i].r + 0.7152 * raw[i].g + 0.0722 * raw[i].b;
    }
    const sorted = Float64Array.from(lum).sort();
    const L95 = sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)];
    const kept: RawSample[] = [];
    for (let i = 0; i < raw.length; i++) {
      if (lum[i] >= L95 - 40) kept.push(raw[i]);
    }
    if (kept.length >= 8) return modeColor(kept);
    // Фильтр отсёк почти всё (пёстрая страница) — старое поведение: мода
    // по всем сырым сэмплам.
    return modeColor(raw);
  } catch {
    return fallback;
  }
}
