/**
 * Метрики текста (ROADMAP п. 27).
 *
 * Раньше ширина текстовой аннотации оценивалась как «0.55 × длина × размер» —
 * на кириллице и пропорциональных шрифтах оценка ошибалась в разы.
 * Здесь реальные метрики через canvas measureText + автоперенос по ширине
 * страницы. Один и тот же хелпер используется в трёх местах, чтобы
 * отображение в редакторе, сохранение в PNG и вшивание в PDF совпадали:
 *   - canvas-viewer.tsx (отрисовка аннотаций на оверлее),
 *   - page.tsx compositePageCanvas (сохранение),
 *   - page.tsx renderTextToPng (встраивание текста в PDF).
 */

/** Разбить текст аннотации на строки с автопереносом по maxWidth */
export function wrapAnnotationLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string[] {
  const out: string[] = [];

  const flush = (line: string) => {
    const trimmed = line.replace(/\s+$/, "");
    if (trimmed !== "" || out[out.length - 1] !== "") out.push(trimmed);
  };

  for (const rawLine of text.split("\n")) {
    if (!rawLine) {
      flush("");
      continue;
    }

    // Сохраняем пробельные промежутки между словами
    const chunks = rawLine.split(/(\s+)/).filter((c) => c !== "");
    let line = "";

    for (const chunk of chunks) {
      const candidate = line + chunk;
      if (ctx.measureText(candidate).width <= maxWidth || line === "") {
        line = candidate;
        // Жёсткий разрыв одного слова, которое целиком шире строки
        while (ctx.measureText(line).width > maxWidth && line.trim().length > 1) {
          let lo = 1;
          let hi = line.length - 1;
          let fit = 1;
          while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            if (ctx.measureText(line.slice(0, mid)).width <= maxWidth) {
              fit = mid;
              lo = mid + 1;
            } else {
              hi = mid - 1;
            }
          }
          flush(line.slice(0, fit));
          line = line.slice(fit).replace(/^\s+/, "");
        }
      } else {
        flush(line);
        line = chunk.replace(/^\s+/, "");
      }
    }
    flush(line);
  }

  return out.length > 0 ? out : [""];
}

/** Измерить многострочный текст: возвращает ширину и высоту блока */
export function measureAnnotationBlock(
  ctx: CanvasRenderingContext2D,
  text: string,
  fontCss: string,
  maxWidth: number,
): { width: number; height: number; lines: string[]; lineHeight: number } {
  ctx.save();
  ctx.font = fontCss;
  const lines = wrapAnnotationLines(ctx, text, maxWidth);
  let width = 0;
  for (const line of lines) {
    const w = ctx.measureText(line).width;
    if (w > width) width = w;
  }
  const fontSize = parseFloat(fontCss) || 14;
  const lineHeight = fontSize * 1.25;
  ctx.restore();
  return { width, height: lines.length * lineHeight, lines, lineHeight };
}
