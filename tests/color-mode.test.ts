/**
 * Тесты режимов цвета страницы (v2.1.0): оттенки серого / чёрно-белое.
 */
import { describe, it, expect } from "bun:test";
import { luminance, binarizePixels, grayscalePixels, colorModeCssFilter, hasColorMode, BW_THRESHOLD } from "../src/lib/color-mode";

describe("color-mode: luminance", () => {
  it("белый → 255, чёрный → 0", () => {
    expect(luminance(255, 255, 255)).toBeCloseTo(255);
    expect(luminance(0, 0, 0)).toBeCloseTo(0);
  });

  it("красный по BT.601 = 76", () => {
    // 0.299*255 = 76.245
    expect(luminance(255, 0, 0)).toBeCloseTo(76.245);
  });

  it("серый 128 → 128", () => {
    expect(luminance(128, 128, 128)).toBeCloseTo(128);
  });
});

describe("color-mode: binarizePixels (ч/б, порог 128)", () => {
  it("пиксель ярче порога → белый", () => {
    const data = new Uint8ClampedArray([200, 180, 190, 255]);
    binarizePixels(data);
    expect(data[0]).toBe(255);
    expect(data[1]).toBe(255);
    expect(data[2]).toBe(255);
    expect(data[3]).toBe(255); // альфа не тронута
  });

  it("пиксель темнее порога → чёрный", () => {
    const data = new Uint8ClampedArray([100, 90, 110, 255]);
    binarizePixels(data);
    expect(data[0]).toBe(0);
    expect(data[1]).toBe(0);
    expect(data[2]).toBe(0);
  });

  it("граница порога: яркость 128 → белый, 127 → чёрный", () => {
    const a = new Uint8ClampedArray([128, 128, 128, 255]);
    binarizePixels(a);
    expect(a[0]).toBe(255);
    const b = new Uint8ClampedArray([127, 127, 127, 255]);
    binarizePixels(b);
    expect(b[0]).toBe(0);
  });

  it("цветной пиксель яркостью ровно на пороге → белый (например жёлтый)", () => {
    // жёлтый: 0.299*255 + 0.587*255 = 225.9 ≥ 128
    const data = new Uint8ClampedArray([255, 255, 0, 255]);
    binarizePixels(data);
    expect(data[0]).toBe(255);
    expect(data[1]).toBe(255);
    expect(data[2]).toBe(255);
  });

  it("возвращает количество изменённых пикселей", () => {
    const data = new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255]);
    const changed = binarizePixels(data);
    expect(changed).toBe(0); // уже ч/б
  });
});

describe("color-mode: grayscalePixels (оттенки серого)", () => {
  it("красный → серый 76", () => {
    const data = new Uint8ClampedArray([255, 0, 0, 255]);
    grayscalePixels(data);
    expect(data[0]).toBe(76);
    expect(data[1]).toBe(76);
    expect(data[2]).toBe(76);
  });

  it("серый пиксель не меняется", () => {
    const data = new Uint8ClampedArray([128, 128, 128, 255]);
    const changed = grayscalePixels(data);
    expect(changed).toBe(0);
    expect(data[0]).toBe(128);
  });
});

describe("color-mode: служебные функции", () => {
  it("CSS-фильтр: gray → grayscale(1)", () => {
    expect(colorModeCssFilter("gray")).toBe("grayscale(1)");
  });

  it("CSS-фильтр: bw → grayscale + контраст", () => {
    const f = colorModeCssFilter("bw");
    expect(f).toContain("grayscale(1)");
    expect(f).toContain("contrast(");
  });

  it("CSS-фильтр: без режима → пустая строка", () => {
    expect(colorModeCssFilter(null)).toBe("");
    expect(colorModeCssFilter(undefined)).toBe("");
  });

  it("hasColorMode верен только для gray/bw", () => {
    expect(hasColorMode("gray")).toBe(true);
    expect(hasColorMode("bw")).toBe(true);
    expect(hasColorMode(null)).toBe(false);
    expect(hasColorMode(undefined)).toBe(false);
  });

  it("порог = 128", () => {
    expect(BW_THRESHOLD).toBe(128);
  });
});
