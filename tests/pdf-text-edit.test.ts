/// <reference types="bun-types" />
/**
 * Юнит-тесты движка НАТИВНОГО редактирования текста (п.1/п.2 ROADMAP):
 * извлечение текстовых объектов, замена/перемещение/удаление исходного
 * текста с пересборкой content stream, fallback для некодируемых символов.
 *
 * Запуск: bun test tests/pdf-text-edit.test.ts
 */
import { describe, it, expect } from "bun:test";
import {
  PDFDocument,
  PDFName,
  PDFDict,
  StandardFonts,
  rgb,
  PDFOperator,
  PDFOperatorNames,
  PDFArray,
  PDFHexString,
  PDFNumber,
  pushGraphicsState,
  popGraphicsState,
  translate,
  scale,
  beginText,
  endText,
  setFontAndSize,
  setTextMatrix,
  showText,
  setFillingColor,
} from "pdf-lib";
import {
  extractNativeTextObjects,
  applyNativeTextEdits,
  viewerPointToPdf,
  pdfRectToViewerRect,
  viewerDeltaToPdf,
} from "@/lib/pdf-text-edit";
import type { NativeTextEdit } from "@/lib/pdf-text-edit";

/** Простой документ со стандартным шрифтом (Helvetica, WinAnsi) */
async function simplePdf(): Promise<{ bytes: Uint8Array; doc: PDFDocument }> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText("Hello 123", {
    x: 72,
    y: 700,
    size: 24,
    font,
    color: rgb(0.1, 0.2, 0.3),
  });
  const bytes = new Uint8Array(await doc.save());
  return { bytes, doc };
}

/** ASCII-строка → hex-строка PDF для простого (WinAnsi) шрифта */
function asciiHex(text: string): PDFHexString {
  const codes: string[] = [];
  for (let i = 0; i < text.length; i++) {
    codes.push(text.charCodeAt(i).toString(16).padStart(2, "0"));
  }
  return PDFHexString.of(codes.join("").toUpperCase());
}

/** Извлечь первый текстовый объект страницы */
async function firstObject(bytes: Uint8Array): Promise<Awaited<ReturnType<typeof extractNativeTextObjects>>[number]> {
  const objects = await extractNativeTextObjects(bytes, 1);
  expect(objects.length).toBeGreaterThan(0);
  return objects[0];
}

describe("нативный текст: извлечение (п.1)", () => {
  it("текст, позиция, кегль и цвет совпадают с нарисованными drawText", async () => {
    const { bytes } = await simplePdf();
    const objects = await extractNativeTextObjects(bytes, 1);
    expect(objects.length).toBe(1);
    const obj = objects[0];
    expect(obj.text).toBe("Hello 123");
    expect(obj.x).toBeCloseTo(72, 0);
    expect(obj.y).toBeCloseTo(700, 0);
    expect(obj.size).toBeCloseTo(24, 0);
    expect(obj.width).toBeGreaterThan(50);
    expect(obj.baseFontName).toBe("Helvetica");
    expect(obj.isCid).toBe(false);
    expect(obj.colorRGB.r).toBeCloseTo(0.1, 1);
    expect(obj.colorRGB.g).toBeCloseTo(0.2, 1);
    expect(obj.colorRGB.b).toBeCloseTo(0.3, 1);
  });

  it("несуществующая страница и мусорные байты не роняют движок", async () => {
    const { bytes } = await simplePdf();
    expect(await extractNativeTextObjects(bytes, 99)).toEqual([]);
    expect(await extractNativeTextObjects(new Uint8Array([1, 2, 3]), 1)).toEqual([]);
  });

  it("реальный сценарий: cm-трансформации, TJ-массив с кернингом и несколько блоков BT/ET", async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([595, 842]);
    const font = await doc.embedFont(StandardFonts.Helvetica);
    page.drawText("regular", { x: 50, y: 750, size: 14, font });
    // Реальное имя ресурса шрифта (pdf-lib рандомизирует суффикс) —
    // операторы ниже должны ссылаться на существующий ресурс
    const fontRes = page
      .node.Resources()!
      .lookupMaybe(PDFName.of("Font"), PDFDict)!
      .keys()[0]
      .asString()
      .replace(/^\//, "");

    // TJ с кернингом внутри cm-трансформации (масштаб 1.5)
    const kerned = PDFArray.withContext(doc.context);
    kerned.push(asciiHex("Kerned"));
    kerned.push(PDFNumber.of(-120));
    kerned.push(asciiHex("TJ"));
    page.pushOperators(
      pushGraphicsState(),
      translate(60, 600),
      scale(1.5, 1.5),
      beginText(),
      setFontAndSize(fontRes, 12),
      setFillingColor(rgb(0, 0.5, 1)),
      setTextMatrix(1, 0, 0, 1, 0, 0),
      PDFOperator.of(PDFOperatorNames.ShowTextAdjusted, [kerned]),
      endText(),
      popGraphicsState(),
    );
    // Td-позиционирование двух строк через T*/TL
    page.pushOperators(
      beginText(),
      setFontAndSize(fontRes, 10),
      setFillingColor(rgb(0, 0, 0)),
      setTextMatrix(1, 0, 0, 1, 40, 500),
      showText(asciiHex("Line")),
      PDFOperator.of(PDFOperatorNames.NextLine),
      PDFOperator.of(PDFOperatorNames.MoveText, [PDFNumber.of(0), PDFNumber.of(-14)]),
      showText(asciiHex("Two")),
      endText(),
    );

    const bytes = new Uint8Array(await doc.save());
    const objects = await extractNativeTextObjects(bytes, 1);
    expect(objects.length).toBe(4);
    const byText = new Map(objects.map((o) => [o.text, o]));

    // TJ-объект: строки склеены, позиция умножена на cm 1.5, цвет не потерян
    const tj = byText.get("KernedTJ");
    expect(tj).toBeDefined();
    expect(tj!.x).toBeCloseTo(60, 0);
    expect(tj!.y).toBeCloseTo(600, 0);
    expect(tj!.size).toBeCloseTo(12 * 1.5, 0);
    expect(tj!.colorRGB.b).toBeCloseTo(1, 1);

    // Вторая строка через Td относительно первой
    const line2 = byText.get("Two");
    expect(line2).toBeDefined();
    expect(line2!.y).toBeCloseTo(500 - 14, 0);
    expect(line2!.x).toBeCloseTo(40, 0);
  });
});

describe("нативный текст: замена / перемещение / удаление (п.1)", () => {
  it("замена: новый текст появляется, старый исчезает, шрифт тот же", async () => {
    const { bytes } = await simplePdf();
    const obj = await firstObject(bytes);
    const edit: NativeTextEdit = {
      id: "e1", page: 1, opIndex: obj.opIndex, kind: "replace",
      newText: "Hi PDF 456", dx: 0, dy: 0,
      baseFontName: obj.baseFontName, originalText: obj.text,
      originalSize: obj.size, originalColor: obj.colorRGB,
    };
    const res = await applyNativeTextEdits(bytes, [edit]);
    expect(res.fallback.length).toBe(0);

    const reloaded = await PDFDocument.load(res.bytes);
    expect(reloaded.getPageCount()).toBe(1);

    const after = await extractNativeTextObjects(res.bytes, 1);
    const texts = after.map((o) => o.text);
    expect(texts).toContain("Hi PDF 456");
    expect(texts).not.toContain("Hello 123");
    const replaced = after.find((o) => o.text === "Hi PDF 456")!;
    expect(replaced.baseFontName).toBe("Helvetica");
    expect(replaced.size).toBeCloseTo(24, 0);
    expect(replaced.colorRGB.r).toBeCloseTo(0.1, 1);
  });

  it("замена с новым кеглем и цветом: шрифт остаётся оригинальным (п.2)", async () => {
    const { bytes } = await simplePdf();
    const obj = await firstObject(bytes);
    const edit: NativeTextEdit = {
      id: "e1", page: 1, opIndex: obj.opIndex, kind: "replace",
      newText: "Resized", size: 36,
      colorRGB: { r: 1, g: 0, b: 0 },
      dx: 0, dy: 0,
      baseFontName: obj.baseFontName, originalText: obj.text,
      originalSize: obj.size, originalColor: obj.colorRGB,
    };
    const res = await applyNativeTextEdits(bytes, [edit]);
    expect(res.fallback.length).toBe(0);
    const after = await extractNativeTextObjects(res.bytes, 1);
    const replaced = after.find((o) => o.text === "Resized")!;
    expect(replaced).toBeDefined();
    expect(replaced.size).toBeCloseTo(36, 0);
    expect(replaced.colorRGB.r).toBeCloseTo(1, 1);
    expect(replaced.baseFontName).toBe("Helvetica");
  });

  it("перемещение: координаты смещаются на dx/dy", async () => {
    const { bytes } = await simplePdf();
    const obj = await firstObject(bytes);
    const edit: NativeTextEdit = {
      id: "e1", page: 1, opIndex: obj.opIndex, kind: "move",
      dx: 10, dy: 5,
      baseFontName: obj.baseFontName, originalText: obj.text,
      originalSize: obj.size, originalColor: obj.colorRGB,
    };
    const res = await applyNativeTextEdits(bytes, [edit]);
    expect(res.fallback.length).toBe(0);
    const after = await extractNativeTextObjects(res.bytes, 1);
    const moved = after.find((o) => o.text === "Hello 123")!;
    expect(moved).toBeDefined();
    expect(moved.x).toBeCloseTo(82, 0);
    expect(moved.y).toBeCloseTo(705, 0);
  });

  it("удаление: текст исчезает из потока", async () => {
    const { bytes } = await simplePdf();
    const obj = await firstObject(bytes);
    const edit: NativeTextEdit = {
      id: "e1", page: 1, opIndex: obj.opIndex, kind: "delete",
      dx: 0, dy: 0,
      baseFontName: obj.baseFontName, originalText: obj.text,
      originalSize: obj.size, originalColor: obj.colorRGB,
    };
    const res = await applyNativeTextEdits(bytes, [edit]);
    expect(res.fallback.length).toBe(0);
    const after = await extractNativeTextObjects(res.bytes, 1);
    expect(after.find((o) => o.text === "Hello 123")).toBeUndefined();
    // Документ остаётся валидным
    const reloaded = await PDFDocument.load(res.bytes);
    expect(reloaded.getPageCount()).toBe(1);
  });

  it("несколько правок на одной странице применяются за один проход", async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([595, 842]);
    const font = await doc.embedFont(StandardFonts.Helvetica);
    page.drawText("Alpha", { x: 50, y: 700, size: 20, font });
    page.drawText("Beta", { x: 50, y: 650, size: 20, font });
    page.drawText("Gamma", { x: 50, y: 600, size: 20, font });
    const bytes = new Uint8Array(await doc.save());

    const objects = await extractNativeTextObjects(bytes, 1);
    expect(objects.length).toBe(3);
    const byText = new Map(objects.map((o) => [o.text, o]));
    const mk = (o: typeof objects[number], e: Partial<NativeTextEdit>): NativeTextEdit => ({
      id: `e-${o.text}`, page: 1, opIndex: o.opIndex, kind: "replace",
      dx: 0, dy: 0, baseFontName: o.baseFontName, originalText: o.text,
      originalSize: o.size, originalColor: o.colorRGB, ...e,
    });
    const res = await applyNativeTextEdits(bytes, [
      mk(byText.get("Alpha")!, { kind: "replace", newText: "Alpha2" }),
      mk(byText.get("Beta")!, { kind: "move", dx: 15, dy: 3 }),
      mk(byText.get("Gamma")!, { kind: "delete" }),
    ]);
    expect(res.fallback.length).toBe(0);
    const after = await extractNativeTextObjects(res.bytes, 1);
    const texts = after.map((o) => o.text).sort();
    expect(texts).toEqual(["Alpha2", "Beta"]);
    const beta = after.find((o) => o.text === "Beta")!;
    expect(beta.x).toBeCloseTo(65, 0);
    expect(beta.y).toBeCloseTo(653, 0);
  });
});

describe("нативный текст: fallback (п.2 — сохранение гарнитуры)", () => {
  it("кириллица в WinAnsi-шрифте уходит в fallback unencodable без порчи документа", async () => {
    const { bytes } = await simplePdf();
    const obj = await firstObject(bytes);
    const edit: NativeTextEdit = {
      id: "e1", page: 1, opIndex: obj.opIndex, kind: "replace",
      newText: "Привет мир", dx: 0, dy: 0,
      baseFontName: obj.baseFontName, originalText: obj.text,
      originalSize: obj.size, originalColor: obj.colorRGB,
    };
    const res = await applyNativeTextEdits(bytes, [edit]);
    expect(res.fallback.length).toBe(1);
    expect(res.fallback[0].reason).toBe("unencodable");
    // fallback несёт ЗАПРОШЕННЫЙ текст — его рисует оверлей поверх заплатки;
    // origX/origY — исходная позиция нетронутого текста в потоке
    expect(res.fallback[0].obj.text).toBe("Привет мир");
    expect(res.fallback[0].obj.origX).toBeCloseTo(obj.x, 0);
    expect(res.fallback[0].obj.origY).toBeCloseTo(obj.y, 0);
    // Исходный текст не тронут — его закроет визуальный слой на сохранении
    const after = await extractNativeTextObjects(res.bytes, 1);
    expect(after.map((o) => o.text)).toContain("Hello 123");
  });

  it("запрошенная смена гарнитуры уходит в fallback family-changed", async () => {
    const { bytes } = await simplePdf();
    const obj = await firstObject(bytes);
    const edit: NativeTextEdit = {
      id: "e1", page: 1, opIndex: obj.opIndex, kind: "replace",
      newText: "Changed family", fontResourceName: "OtherFont",
      dx: 0, dy: 0,
      baseFontName: obj.baseFontName, originalText: obj.text,
      originalSize: obj.size, originalColor: obj.colorRGB,
    };
    const res = await applyNativeTextEdits(bytes, [edit]);
    expect(res.fallback.length).toBe(1);
    expect(res.fallback[0].reason).toBe("family-changed");
    const after = await extractNativeTextObjects(res.bytes, 1);
    expect(after.map((o) => o.text)).toContain("Hello 123");
  });

  it("fallback несёт запрошенные кегль/цвет/смещение и исходную позицию", async () => {
    const { bytes } = await simplePdf();
    const obj = await firstObject(bytes);
    const edit: NativeTextEdit = {
      id: "e1", page: 1, opIndex: obj.opIndex, kind: "replace",
      newText: "Привет", size: 30, colorRGB: { r: 1, g: 0, b: 0 },
      dx: 15, dy: 7,
      baseFontName: obj.baseFontName, originalText: obj.text,
      originalSize: obj.size, originalColor: obj.colorRGB,
    };
    const res = await applyNativeTextEdits(bytes, [edit]);
    expect(res.fallback.length).toBe(1);
    const fb = res.fallback[0];
    // Оверлей рисуется в ЗАПРОШЕННОЙ позиции (с учётом dx/dy) с новым кеглем/цветом
    expect(fb.obj.text).toBe("Привет");
    expect(fb.obj.x).toBeCloseTo(obj.x + 15, 0);
    expect(fb.obj.y).toBeCloseTo(obj.y + 7, 0);
    expect(fb.obj.size).toBeCloseTo(30, 0);
    expect(fb.obj.colorRGB.r).toBeCloseTo(1, 1);
    // Заплатка закрывает ИСХОДНОЕ место нетронутого текста
    expect(fb.obj.origX).toBeCloseTo(obj.x, 0);
    expect(fb.obj.origY).toBeCloseTo(obj.y, 0);
  });

  it("правки без изменений возвращают исходные байты как есть", async () => {
    const { bytes } = await simplePdf();
    const res = await applyNativeTextEdits(bytes, []);
    expect(res.bytes).toBe(bytes);
  });
});

describe("нативный текст: координатные хелперы (вьюпорт ↔ PDF)", () => {
  // Соответствие поворотов проверено по исходникам pdf.js (PageViewport):
  // rot 0: vx=px, vy=ph-py; rot 90: vx=py, vy=px;
  // rot 180: vx=pw-px, vy=py; rot 270: vx=ph-py, vy=pw-px.
  const pw = 595, ph = 842;

  it("известные угловые точки соответствуют viewport pdf.js", () => {
    // PDF-низ-лево (0,0) при повороте 90° (по часовой) → верх-лево вьюпорта
    expect(viewerPointToPdf(0, 0, 90, pw, ph)).toEqual({ x: 0, y: 0 });
    // PDF-верх-лево (0, ph) при 90° → верх-право вьюпорта
    expect(viewerPointToPdf(ph, 0, 90, pw, ph)).toEqual({ x: 0, y: ph });
    // PDF-верх-лево (0, ph) при 180° → низ-право вьюпорта
    expect(viewerPointToPdf(pw, ph, 180, pw, ph)).toEqual({ x: 0, y: ph });
    // PDF-низ-лево (0,0) при 270° → низ-право вьюпорта (ширина=ph, высота=pw)
    expect(viewerPointToPdf(ph, pw, 270, pw, ph)).toEqual({ x: 0, y: 0 });
    // без поворота: клик в doc-координатах (x, y сверху) → PDF
    expect(viewerPointToPdf(100, 142, 0, pw, ph)).toEqual({ x: 100, y: 700 });
  });

  it("viewerPointToPdf и pdfRectToViewerRect взаимно обратны для всех углов", () => {
    for (const rot of [0, 90, 180, 270]) {
      const pdf = viewerPointToPdf(123.5, 77.25, rot, pw, ph);
      const rect = pdfRectToViewerRect(pdf.x, pdf.y, 0, 0, rot, pw, ph);
      expect(rect.x).toBeCloseTo(123.5, 5);
      expect(rect.y).toBeCloseTo(77.25, 5);
    }
  });

  it("прямоугольник при 90°/270° меняет ширину и высоту местами", () => {
    const r90 = pdfRectToViewerRect(10, 20, 30, 40, 90, pw, ph);
    expect(r90.w).toBeCloseTo(40, 5);
    expect(r90.h).toBeCloseTo(30, 5);
    const r270 = pdfRectToViewerRect(10, 20, 30, 40, 270, pw, ph);
    expect(r270.w).toBeCloseTo(40, 5);
    expect(r270.h).toBeCloseTo(30, 5);
  });

  it("viewerDeltaToPdf переводит дельту мыши в дельту PDF (y-вверх)", () => {
    // без поворота: вправо = +x, вниз = -y
    expect(viewerDeltaToPdf(5, 3, 0)).toEqual({ dx: 5, dy: -3 });
    // 90°: вправо во вьюпорте = +y в PDF
    expect(viewerDeltaToPdf(5, 3, 90)).toEqual({ dx: 3, dy: 5 });
    // 180°: вправо = -x, вниз = +y
    expect(viewerDeltaToPdf(5, 3, 180)).toEqual({ dx: -5, dy: 3 });
    // 270°
    expect(viewerDeltaToPdf(5, 3, 270)).toEqual({ dx: -3, dy: -5 });
  });
});
