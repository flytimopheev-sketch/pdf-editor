/// <reference types="bun-types" />
/**
 * Юнит-тесты сохранения PDF: /Rotate-метаданные и пользовательские повороты,
 * текстовые аннотации (ROADMAP п. 4).
 *
 * Запуск: bun test tests/pdf-utils.test.ts
 */
import { describe, it, expect } from "bun:test";
import { PDFDocument, degrees } from "pdf-lib";
import { exportPdf } from "@/lib/pdf-utils";
import type { TextAnnotation } from "@/lib/pdf-store";

/** Двухстраничный тестовый PDF; page1Rotation имитирует /Rotate метаданные скана */
async function twoPagePdf(page1Rotation = 0): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const p1 = doc.addPage([595, 842]);
  doc.addPage([595, 842]);
  if (page1Rotation !== 0) p1.setRotation(degrees(page1Rotation));
  return new Uint8Array(await doc.save());
}

describe("exportPdf: /Rotate и сохранение", () => {
  it("пользовательский поворот складывается с /Rotate-метаданными страницы", async () => {
    const src = await twoPagePdf(90); // скан с /Rotate 90
    const out = await exportPdf(src, { 1: 90 }, [], [], new Set());
    const reloaded = await PDFDocument.load(out);

    expect(reloaded.getPageCount()).toBe(2);
    // 90 (метаданные) + 90 (пользовательский) = 180
    expect(reloaded.getPage(0).getRotation().angle).toBe(180);
    // вторая страница не затронута
    expect(reloaded.getPage(1).getRotation().angle).toBe(0);
  });

  it("полный оборот (90 + 270 = 360) не ломает документ", async () => {
    const src = await twoPagePdf(90);
    const out = await exportPdf(src, { 1: 270 }, [], [], new Set());
    const reloaded = await PDFDocument.load(out);
    expect(reloaded.getPage(0).getRotation().angle % 360).toBe(0);
    expect(reloaded.getPageCount()).toBe(2);
  });

  it("сохранение без поворотов оставляет байты валидным PDF", async () => {
    const src = await twoPagePdf(0);
    const out = await exportPdf(src, {}, [], [], new Set());
    const reloaded = await PDFDocument.load(out);
    expect(reloaded.getPageCount()).toBe(2);
    expect(reloaded.getPage(0).getSize().width).toBeCloseTo(595);
    expect(reloaded.getPage(0).getSize().height).toBeCloseTo(842);
  });

  it("текстовая аннотация попадает в сохранённый файл", async () => {
    const src = await twoPagePdf(0);
    const annotation: TextAnnotation = {
      id: "a1", source: "primary", pageIndex: 1,
      x: 50, y: 400, text: "Test 123", font: "Times New Roman",
      fontSize: 14, color: "#000000",
    };
    // Контентные потоки pdf-lib сжимает (Flate), поэтому сравниваем размер
    // и валидность результата: аннотация добавляет контентный поток.
    const without = await exportPdf(src, {}, [], [], new Set());
    const withAnn = await exportPdf(src, {}, [annotation], [], new Set());
    const reloaded = await PDFDocument.load(withAnn);
    expect(reloaded.getPageCount()).toBe(2);
    expect(withAnn.length).toBeGreaterThan(without.length);
  });
});
