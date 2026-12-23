/**
 * v2.1.5 (пдф.txt п.5): ластик слоя — стирание ВНУТРИ вставленного фрагмента
 * отдельно от документа.
 *
 * Штрихи «ластика слоя» хранятся в БИТМАПНЫХ координатах фрагмента
 * (пиксели изображения FragmentData), а стёртые пиксели становятся
 * прозрачными (composite "destination-out") — документ под фрагментом
 * не трогается вообще. Один код используется и для экрана
 * (canvas-viewer, с кэшем поверх), и для сохранения (page.tsx).
 */

import type { EraserStroke } from "./pdf-store";

/** Плечо интерполяции: густой след кисти без «бусин» на быстрых движениях */
function densifyPoints(
  points: Array<{ x: number; y: number }>,
  spacing: number,
): Array<{ x: number; y: number }> {
  if (points.length < 2) return [...points];
  const out: Array<{ x: number; y: number }> = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const dist = Math.hypot(b.x - a.x, b.y - a.y);
    const steps = Math.max(1, Math.ceil(dist / Math.max(spacing, 0.5)));
    for (let s = 1; s <= steps; s++) {
      out.push({ x: a.x + ((b.x - a.x) * s) / steps, y: a.y + ((b.y - a.y) * s) / steps });
    }
  }
  return out;
}

/**
 * Вернуть канвас с изображением фрагмента, из которого «стёрты» пиксели
 * под штрихами ластика слоя. Штрихи — в координатах битмапа
 * (0..bitmapW / 0..bitmapH), brushSize — в тех же пикселях битмапа
 * (конвертируется при жесте стирания: eraserSize × fragment.width / fp.width).
 */
export function applyFragmentEraserToImage(
  img: HTMLImageElement | HTMLCanvasElement,
  strokes: EraserStroke[],
  bitmapW: number,
  bitmapH: number,
): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmapW));
  canvas.height = Math.max(1, Math.round(bitmapH));
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

  for (const stroke of strokes) {
    if (stroke.rect) {
      // Прямоугольная заплатка в слое (на будущее — «Удалить выделенный
      // фрагмент» внутри слоя): прозрачный прямоугольник в битмапе.
      const r = stroke.rect;
      ctx.save();
      ctx.globalCompositeOperation = "destination-out";
      ctx.fillRect(r.x, r.y, r.width, r.height);
      ctx.restore();
      continue;
    }
    if (stroke.points.length === 0) continue;
    const radius = Math.max(0.5, stroke.brushSize / 2);
    const dense = densifyPoints(stroke.points, radius / 3);
    ctx.save();
    ctx.globalCompositeOperation = "destination-out";
    ctx.fillStyle = "#000000";
    for (const p of dense) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }
  return canvas;
}
