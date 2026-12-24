/**
 * v2.1.5 (пдф.txt п.1): рендер страницы pdf.js на канвас с ЛЮБЫМ углом поворота.
 *
 * Проблема: pdf.js 4.9.155 в page.getViewport({ rotation }) бросает
 * «Error: PageViewport: Invalid rotation, must be a multiple of 90 degrees»
 * для произвольных углов (например, «тонкий поворот» ±1° из меню «⋯»).
 * Раньше все четыре точки рендера (экран, захват фрагмента высокого
 * разрешения, миниатюры, сохранение) падали в catch, страница оставалась
 * неповернутой, хотя бейдж «1°» появлялся.
 *
 * Решение: рендерим базу под ближайшее КРАТНОЕ 90° (валидно для pdf.js),
 * затем доворачиваем канвас-трансформацией на остаток угла.
 * При остатке ровно 0 — короткий путь: drawImage(base, 0, 0) без
 * трансформаций, попиксельно идентично прежнему прямому рендеру.
 */

export interface PageRenderDims {
  width: number;
  height: number;
}

/** Нормализовать угол: [0, 360) + разбиение на кратно-90 базу и остаток −45..+45 */
function splitRotation(rotation: number): { q90: number; remainder: number } {
  const rotNorm = ((rotation % 360) + 360) % 360;
  const steps = Math.round(rotNorm / 90);
  const q90 = ((steps * 90) % 360 + 360) % 360; // всегда кратен 90 → валиден для pdf.js
  const remainder = rotNorm - steps * 90; // −45..+45
  return { q90, remainder };
}

/** Ближайшее кратное 90° значение угла (валидно для pdf.js getViewport).
 *  v2.1.7: нужно для приведения страницы с «тонким» поворотом (±1°)
 *  обратно к исходному размеру при сохранении. */
export function nearestRotation90(rotation: number): number {
  const rotNorm = ((rotation % 360) + 360) % 360;
  return ((Math.round(rotNorm / 90) * 90) % 360 + 360) % 360;
}

/** Итоговые размеры канваса для (page, scale, rotation) БЕЗ рендера —
 *  нужно, чтобы проверить битмап-кэш до дорогой отрисовки страницы. */
export function getPageRenderDims(
  page: any, // PDFPageProxy
  scale: number,
  rotation: number,
): PageRenderDims {
  const { q90, remainder } = splitRotation(rotation);
  const bv = page.getViewport({ scale, rotation: q90 });
  if (remainder === 0) return { width: bv.width, height: bv.height };
  const r = (remainder * Math.PI) / 180;
  return {
    width: Math.ceil(Math.abs(bv.width * Math.cos(r)) + Math.abs(bv.height * Math.sin(r))),
    height: Math.ceil(Math.abs(bv.width * Math.sin(r)) + Math.abs(bv.height * Math.cos(r))),
  };
}

/**
 * Отрисовать страницу на канвас (новый или переданный target) с произвольным
 * углом поворота в градусах (нормализуется в [0, 360)).
 *
 * Алгоритм:
 *  1) база — viewport под ближайшее кратное 90° (q90), рендер во временный канвас;
 *  2) остаток (−45..+45) — канвас-поворот: translate(w/2, h/2) → rotate →
 *     drawImage базы по центру; итоговые размеры — описанный прямоугольник.
 */
export async function renderPageToCanvas(
  page: any, // PDFPageProxy
  scale: number,
  rotation: number,
  target?: HTMLCanvasElement,
): Promise<HTMLCanvasElement> {
  const { q90, remainder } = splitRotation(rotation);

  const bv = page.getViewport({ scale, rotation: q90 });
  const base = document.createElement("canvas");
  base.width = bv.width;
  base.height = bv.height;
  const bctx = base.getContext("2d");
  if (!bctx) throw new Error("PageRender: 2d context unavailable");
  bctx.fillStyle = "#ffffff";
  bctx.fillRect(0, 0, base.width, base.height);
  await page.render({ canvasContext: bctx, viewport: bv }).promise;

  const out = target ?? document.createElement("canvas");
  const octx = out.getContext("2d");
  if (!octx) throw new Error("PageRender: 2d context unavailable");

  if (remainder === 0) {
    // Короткий путь: размер и содержимое идентичны прежнему прямому рендеру
    // (canvas.width = viewport.width усекает дробь так же, как раньше).
    out.width = bv.width;
    out.height = bv.height;
    octx.fillStyle = "#ffffff";
    octx.fillRect(0, 0, out.width, out.height);
    octx.drawImage(base, 0, 0);
    return out;
  }

  const r = (remainder * Math.PI) / 180;
  const w = Math.ceil(Math.abs(bv.width * Math.cos(r)) + Math.abs(bv.height * Math.sin(r)));
  const h = Math.ceil(Math.abs(bv.width * Math.sin(r)) + Math.abs(bv.height * Math.cos(r)));
  out.width = w;
  out.height = h;
  octx.fillStyle = "#ffffff";
  octx.fillRect(0, 0, w, h);
  octx.save();
  octx.translate(w / 2, h / 2);
  octx.rotate(r);
  octx.drawImage(base, -bv.width / 2, -bv.height / 2);
  octx.restore();
  return out;
}
