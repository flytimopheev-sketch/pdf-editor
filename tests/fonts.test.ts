/**
 * v2.1.1 (пдф.txt п.3): тесты шрифтов.
 * 1. Каждый шрифт из FONT_GROUPS имеет маппинг на стандартный шрифт PDF
 *    (getFontFamily) — иначе при сохранении текст «упадёт» в Helvetica
 *    неожиданно для пользователя.
 * 2. FONT_LIST (плоский список) согласован с FONT_GROUPS и без дублей —
 *    SelectItem в тулбаре требует уникальных value.
 */
import { describe, it, expect } from "bun:test";
import { getFontFamily } from "../src/lib/pdf-utils";
import { FONT_GROUPS, FONT_LIST } from "../src/lib/pdf-store";

describe("шрифты v2.1.1", () => {
  it("каждый шрифт из групп имеет маппинг в getFontFamily", () => {
    for (const group of FONT_GROUPS) {
      for (const font of group.items) {
        const mapped = getFontFamily(font);
        expect(typeof mapped).toBe("string");
        expect(mapped.length).toBeGreaterThan(0);
      }
    }
  });

  it("ключевые шрифты маппятся на ожидаемые стандартные шрифты PDF", () => {
    expect(String(getFontFamily("Times New Roman"))).toBe("Times-Roman");
    expect(String(getFontFamily("Arial"))).toBe("Helvetica");
    expect(String(getFontFamily("Liberation Serif"))).toBe("Times-Roman");
    expect(String(getFontFamily("DejaVu Sans"))).toBe("Helvetica");
    expect(String(getFontFamily("PT Mono"))).toBe("Courier");
    expect(String(getFontFamily("Consolas"))).toBe("Courier");
  });

  it("FONT_LIST согласован с FONT_GROUPS и без дублей", () => {
    const fromGroups = FONT_GROUPS.flatMap((g) => g.items);
    expect(FONT_LIST.length).toBe(fromGroups.length);
    expect(new Set(FONT_LIST).size).toBe(FONT_LIST.length);
    for (const f of fromGroups) expect(FONT_LIST).toContain(f);
  });

  it("в списке есть шрифты Windows и Linux/РЕД ОС", () => {
    for (const f of ["Segoe UI", "Calibri", "Tahoma", "Liberation Sans", "DejaVu Serif", "PT Sans", "Noto Sans"]) {
      expect(FONT_LIST).toContain(f);
    }
  });
});
