/**
 * Нативное (истинное) редактирование текста PDF — п.1/п.2 ROADMAP.
 *
 * п.1 «Нативное редактирование текста»: чтение текста, шрифта, размера,
 * цвета, матрицы и границ текстовых объектов из контентных потоков PDF;
 * замена, перемещение и удаление ИСХОДНОГО текста с пересборкой
 * content stream. Это настоящая правка PDF (не растеризация, не оверлей):
 * на сохранении переписываются байты контентного потока страницы.
 *
 * п.2 «Сохранение гарнитуры»: по умолчанию переписанный текст использует
 * ТОТ ЖЕ ресурс шрифта (/F1, /F2…) и тот же встроенный шрифт — программа
 * шрифта в файле не трогается вовсе (меняются только показываемые глифы).
 * Размер и цвет кодируются прямо в переписанном операторе (Tf / rg).
 * Если новый текст нельзя закодировать картой исходного шрифта (или
 * пользователь сменил гарнитуру) — правка возвращается в fallback:
 * визуально закрывается заплаткой цвета фона + оверлей-текст
 * (см. интеграцию в page.tsx / buildPdfBlob).
 *
 * Всё браузерно-безопасно (pdf-lib + pako, без DOM) и максимально
 * отказоустойчиво: неподдерживаемые конструкции пропускаются молча,
 * функции никогда не бросают исключений наружу.
 */

import {
  PDFDocument,
  PDFRawStream,
  PDFDict,
  PDFName,
  PDFNumber,
  PDFArray,
  PDFNull,
  decodePDFRawStream,
} from "pdf-lib";
import { inflate, deflate } from "pako";

// ── Публичные типы ───────────────────────────────────────────────────────

/** Цвет текста (RGB, компоненты 0..1) */
export interface NativeTextColor {
  r: number;
  g: number;
  b: number;
}

/** Текстовый объект, найденный в контентном потоке страницы */
export interface NativeTextObject {
  /** Стабильный id: "p{страница}o{индекс-оператора}" */
  id: string;
  /** Номер страницы (1-based) */
  page: number;
  /** Unicode-текст объекта (best-effort декодирование) */
  text: string;
  /** Базовая линия (начало текста) в координатах страницы PDF, y-вверх */
  x: number;
  y: number;
  /** Приблизительная ширина в единицах страницы (сумма ширин глифов) */
  width: number;
  /** Приблизительная высота (≈ кегль) */
  height: number;
  /** Эффективный кегль (размер Tf × масштаб текстовой матрицы × CTM) */
  size: number;
  /** Имя ресурса шрифта в /Resources /Font (например "F1") */
  fontResourceName: string;
  /** /BaseFont без subset-префикса ("ABCDEF+") */
  baseFontName: string;
  /** Составной (CID/Type0) ли шрифт */
  isCid: boolean;
  colorRGB: NativeTextColor;
  /** Индекс показывающего оператора (Tj/TJ/'/") в списке токенов потока —
   *  используется на сохранении для точного адреса переписывания */
  opIndex: number;
}

/** Правка одного текстового объекта (накапливается в pdf-store) */
export interface NativeTextEdit {
  id: string;
  page: number;
  /** opIndex из NativeTextObject — адрес оператора в потоке */
  opIndex: number;
  kind: "replace" | "move" | "delete";
  /** Новый текст (для replace) */
  newText?: string;
  /** Новый кегль в единицах страницы (абсолютный) */
  size?: number;
  /** Новый цвет */
  colorRGB?: NativeTextColor;
  /** Накопленное смещение в единицах страницы (y-вверх) */
  dx: number;
  dy: number;
  /** Запрошенное имя ресурса шрифта; если отличается от исходного —
   *  правка уходит в fallback (встраивание чужой гарнитуры без fontkit
   *  невозможно — оригинальный текст закрывается оверлеем) */
  fontResourceName?: string;
  /** Снимок исходного объекта для превью/отладки */
  baseFontName: string;
  originalText: string;
  originalSize: number;
  originalColor: NativeTextColor;
}

/** Причина визуального fallback'а правки */
export type NativeFallbackReason = "unencodable" | "family-changed";

/** Правка, которую движок не смог применить нативно (см. п.2 ROADMAP) */
export interface NativeFallback {
  id: string;
  /** Номер страницы (1-based) — для синтеза заплатки/оверлея при сохранении */
  page: number;
  reason: NativeFallbackReason;
  /** Геометрия/текст исходного объекта — для заплатки и оверлей-текста.
   *  text — ЗАПРОШЕННЫЙ новый текст (для replace) или исходный;
   *  x/y — ЗАПРОШЕННАЯ позиция базовой линии (с учётом dx/dy) — там
   *  рисуется оверлей-текст; origX/origY — исходная позиция (там,
   *  где остался нетронутый текст в потоке — её закрывает заплатка). */
  obj: {
    text: string;
    x: number;
    y: number;
    origX: number;
    origY: number;
    width: number;
    height: number;
    size: number;
    colorRGB: NativeTextColor;
    baseFontName: string;
  };
}

// ── Геометрия: координаты PDF (y-вверх) ↔ вьюпорт (y-вниз, поворот) ──────

/**
 * Точка вьюпорта (координаты документа с началом в левом-верхнем углу,
 * при повороте страницы rot) → координаты страницы PDF (y-вверх).
 * pw/ph — размеры страницы MediaBox (без учёта /Rotate).
 *
 * Соответствие проверено по исходникам pdf.js (PageViewport.getViewport):
 *   rot 0:   vx = px,        vy = ph - py
 *   rot 90:  vx = py,        vy = px
 *   rot 180: vx = pw - px,   vy = py
 *   rot 270: vx = ph - py,   vy = pw - px
 * Ниже — обратные преобразования.
 */
export function viewerPointToPdf(
  vx: number,
  vy: number,
  rot: number,
  pw: number,
  ph: number,
): { x: number; y: number } {
  switch (((rot % 360) + 360) % 360) {
    case 90: return { x: vy, y: vx };
    case 180: return { x: pw - vx, y: vy };
    case 270: return { x: pw - vy, y: ph - vx };
    default: return { x: vx, y: ph - vy };
  }
}

/**
 * Прямоугольник из координат PDF (y-вверх) → прямоугольник вьюпорта
 * (y-вниз, при повороте страницы rot). Углы преобразуются по точкам,
 * результат нормализуется (при 90°/270° ширина и высота меняются местами).
 * Соответствие углов — то же, что в viewerPointToPdf (проверено по pdf.js);
 * функция обратна viewerPointToPdf.
 */
export function pdfRectToViewerRect(
  x: number,
  y: number,
  w: number,
  h: number,
  rot: number,
  pw: number,
  ph: number,
): { x: number; y: number; w: number; h: number } {
  const corners: Array<[number, number]> = [
    [x, y], [x + w, y], [x, y + h], [x + w, y + h],
  ];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const r = ((rot % 360) + 360) % 360;
  for (const [px, py] of corners) {
    let vx: number, vy: number;
    switch (r) {
      case 90: vx = py; vy = px; break;
      case 180: vx = pw - px; vy = py; break;
      case 270: vx = ph - py; vy = pw - px; break;
      default: vx = px; vy = ph - py; break;
    }
    if (vx < minX) minX = vx;
    if (vx > maxX) maxX = vx;
    if (vy < minY) minY = vy;
    if (vy > maxY) maxY = vy;
  }
  if (!Number.isFinite(minX)) return { x, y, w, h };
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/**
 * Дельта движения во вьюпорте (y-вниз) → дельта в координатах PDF (y-вверх)
 * при повороте страницы rot. Используется при перетаскивании текстового
 * объекта мышью и стрелками клавиатуры.
 */
export function viewerDeltaToPdf(
  dvx: number,
  dvy: number,
  rot: number,
): { dx: number; dy: number } {
  switch (((rot % 360) + 360) % 360) {
    case 90: return { dx: dvy, dy: dvx };
    case 180: return { dx: -dvx, dy: dvy };
    case 270: return { dx: -dvy, dy: -dvx };
    default: return { dx: dvx, dy: -dvy };
  }
}

// ── Кодировочные таблицы (байт → Unicode) ────────────────────────────────

/**
 * WinAnsiEncoding (PDF): диапазон 0x80–0x9F — как CP1252, 0xA0–0xFF —
 * Latin-1. Это основная кодировка стандартных шрифтов PDF и pdf-lib.
 */
const WINANSI_HIGH: (number | undefined)[] = buildWinAnsiHigh();

function buildWinAnsiHigh(): (number | undefined)[] {
  const t = new Array<number | undefined>(128).fill(undefined);
  const set = (b: number, u: number) => { t[b - 0x80] = u; };
  set(0x80, 0x20AC); // €
  set(0x82, 0x201A); // ‚
  set(0x83, 0x0192); // ƒ
  set(0x84, 0x201E); // „
  set(0x85, 0x2026); // …
  set(0x86, 0x2020); // †
  set(0x87, 0x2021); // ‡
  set(0x88, 0x02C6); // ˆ
  set(0x89, 0x2030); // ‰
  set(0x8A, 0x0160); // Š
  set(0x8B, 0x2039); // ‹
  set(0x8C, 0x0152); // Œ
  set(0x8E, 0x017D); // Ž
  set(0x91, 0x2018); // '
  set(0x92, 0x2019); // '
  set(0x93, 0x201C); // "
  set(0x94, 0x201D); // "
  set(0x95, 0x2022); // •
  set(0x96, 0x2013); // –
  set(0x97, 0x2014); // —
  set(0x98, 0x02DC); // ˜
  set(0x99, 0x2122); // ™
  set(0x9A, 0x0161); // š
  set(0x9B, 0x203A); // ›
  set(0x9C, 0x0153); // œ
  set(0x9E, 0x017E); // ž
  set(0x9F, 0x0178); // Ÿ
  for (let b = 0xA0; b <= 0xFF; b++) set(b, b); // Latin-1
  return t;
}

/**
 * MacRomanEncoding (PDF) — таблица спецификации (0x80–0xFF).
 */
const MACROMAN_HIGH: (number | undefined)[] = buildMacRomanHigh();

function buildMacRomanHigh(): (number | undefined)[] {
  const t = new Array<number | undefined>(128).fill(undefined);
  const seq: Array<[number, number]> = [
    [0x80, 0x00C4], [0x81, 0x00C5], [0x82, 0x00C7], [0x83, 0x00C9],
    [0x84, 0x00D1], [0x85, 0x00D6], [0x86, 0x00DC], [0x87, 0x00E1],
    [0x88, 0x00E0], [0x89, 0x00E2], [0x8A, 0x00E4], [0x8B, 0x00E3],
    [0x8C, 0x00E5], [0x8D, 0x00E7], [0x8E, 0x00E9], [0x8F, 0x00E8],
    [0x90, 0x00EA], [0x91, 0x00EB], [0x92, 0x00ED], [0x93, 0x00EC],
    [0x94, 0x00EE], [0x95, 0x00EF], [0x96, 0x00F1], [0x97, 0x00F3],
    [0x98, 0x00F2], [0x99, 0x00F4], [0x9A, 0x00F6], [0x9B, 0x00F5],
    [0x9C, 0x00FA], [0x9D, 0x00F9], [0x9E, 0x00FB], [0x9F, 0x00FC],
    [0xA0, 0x2020], [0xA1, 0x00B0], [0xA2, 0x00A2], [0xA3, 0x00A3],
    [0xA4, 0x00A7], [0xA5, 0x2022], [0xA6, 0x00B6], [0xA7, 0x00DF],
    [0xA8, 0x00AE], [0xA9, 0x00A9], [0xAA, 0x2122], [0xAB, 0x00B4],
    [0xAC, 0x00A8], [0xAD, 0x2260], [0xAE, 0x00C6], [0xAF, 0x00D8],
    [0xB0, 0x221E], [0xB1, 0x00B1], [0xB2, 0x2264], [0xB3, 0x2265],
    [0xB4, 0x00A5], [0xB5, 0x00B5], [0xB6, 0x2202], [0xB7, 0x2211],
    [0xB8, 0x220F], [0xB9, 0x03C0], [0xBA, 0x222B], [0xBB, 0x00AA],
    [0xBC, 0x00BA], [0xBD, 0x03A9], [0xBE, 0x00E6], [0xBF, 0x00F8],
    [0xC0, 0x00BF], [0xC1, 0x00A1], [0xC2, 0x00AC], [0xC3, 0x221A],
    [0xC4, 0x0192], [0xC5, 0x2248], [0xC6, 0x2206], [0xC7, 0x00AB],
    [0xC8, 0x00BB], [0xC9, 0x2026], [0xCA, 0x00A0], [0xCB, 0x00C0],
    [0xCC, 0x00C3], [0xCD, 0x00D5], [0xCE, 0x0152], [0xCF, 0x0153],
    [0xD0, 0x2013], [0xD1, 0x2014], [0xD2, 0x201C], [0xD3, 0x201D],
    [0xD4, 0x2018], [0xD5, 0x2019], [0xD6, 0x00F7], [0xD7, 0x25CA],
    [0xD8, 0x00FF], [0xD9, 0x0178], [0xDA, 0x2044], [0xDB, 0x20AC],
    [0xDC, 0x2039], [0xDD, 0x203A], [0xDE, 0xFB01], [0xDF, 0xFB02],
    [0xE0, 0x2021], [0xE1, 0x00B7], [0xE2, 0x201A], [0xE3, 0x201E],
    [0xE4, 0x2030], [0xE5, 0x00C2], [0xE6, 0x00CA], [0xE7, 0x00C1],
    [0xE8, 0x00CB], [0xE9, 0x00C8], [0xEA, 0x00CD], [0xEB, 0x00CE],
    [0xEC, 0x00CF], [0xED, 0x00D3], [0xEE, 0x00D4], [0xF0, 0x00D2],
    [0xF1, 0x00DA], [0xF2, 0x00DB], [0xF3, 0x00D9], [0xF4, 0x00EF],
    [0xF5, 0x02C6], [0xF6, 0x02DC], [0xF7, 0x00AF], [0xF8, 0x02D8],
    [0xF9, 0x02D9], [0xFA, 0x02DA], [0xFB, 0x00B8], [0xFC, 0x02DD],
    [0xFD, 0x02DB], [0xFE, 0x02C7], [0xFF, 0x00AF],
  ];
  for (const [b, u] of seq) t[b - 0x80] = u;
  return t;
}

/**
 * StandardEncoding (PDF) — имена глифов высоких байтов (best-effort,
 * спецификация D.4). ASCII декодируется напрямую.
 */
const STANDARD_HIGH_NAMES: string[] = buildStandardHighNames();

function buildStandardHighNames(): string[] {
  const names = new Array<string>(128).fill("");
  const set = (b: number, name: string) => { names[b - 0x80] = name; };
  set(0x80, "bullet"); set(0x81, "endash"); set(0x82, "emdash");
  set(0x83, "fi"); set(0x84, "fl"); set(0x85, "Lslash"); set(0x86, "OE");
  set(0x87, "Scaron"); set(0x88, "Ydieresis"); set(0x89, "Zcaron");
  set(0x8A, "quotedblleft"); set(0x8B, "ellipsis");
  set(0x8C, "quotedblbase"); set(0x8D, "quoteleft");
  set(0x8E, "quoteright"); set(0x8F, "quotesinglbase");
  set(0x91, "guillemotleft");
  set(0x92, "guilsinglleft"); set(0x93, "guilsinglright");
  set(0x94, "fraction"); set(0x95, "Euro");
  set(0xA1, "grave"); set(0xA2, "acute"); set(0xA3, "circumflex");
  set(0xA4, "tilde"); set(0xA5, "macron"); set(0xA6, "breve");
  set(0xA7, "dotaccent"); set(0xA8, "dieresis"); set(0xAB, "ring");
  set(0xAC, "cedilla"); set(0xAD, "hungarumlaut"); set(0xAE, "ogonek");
  set(0xAF, "caron"); set(0xB6, "radical"); set(0xB8, "bullet");
  set(0xBB, "horizontalbar"); set(0xBF, "Fhook"); set(0xC4, "florin");
  return names;
}

/**
 * Компактная карта имён глифов → Unicode (для /Differences и
 * StandardEncoding). Имена вида uniXXXX/uXXXX вычисляются автоматически.
 */
const GLYPH_NAME_TO_UNICODE: Record<string, number> = buildGlyphMap();

function buildGlyphMap(): Record<string, number> {
  const m: Record<string, number> = {};
  const add = (name: string, u: number) => { m[name] = u; };
  add("space", 0x20); add("exclam", 0x21); add("quotedbl", 0x22);
  add("numbersign", 0x23); add("dollar", 0x24); add("percent", 0x25);
  add("ampersand", 0x26); add("quotesingle", 0x27);
  add("parenleft", 0x28); add("parenright", 0x29); add("asterisk", 0x2A);
  add("plus", 0x2B); add("comma", 0x2C); add("hyphen", 0x2D);
  add("period", 0x2E); add("slash", 0x2F);
  const digits = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
  digits.forEach((d, i) => add(d, 0x30 + i));
  add("colon", 0x3A); add("semicolon", 0x3B); add("less", 0x3C);
  add("equal", 0x3D); add("greater", 0x3E); add("question", 0x3F);
  add("at", 0x40);
  for (let i = 0; i < 26; i++) {
    add(String.fromCharCode(0x41 + i), 0x41 + i); // A..Z
    add(String.fromCharCode(0x61 + i), 0x61 + i); // a..z
  }
  add("bracketleft", 0x5B); add("backslash", 0x5C);
  add("bracketright", 0x5D); add("asciicircum", 0x5E);
  add("underscore", 0x5F); add("grave", 0x60); add("bar", 0x7C);
  add("braceleft", 0x7B); add("braceright", 0x7D); add("asciitilde", 0x7E);
  add("exclamdown", 0xA1); add("cent", 0xA2); add("sterling", 0xA3);
  add("currency", 0xA4); add("yen", 0xA5); add("brokenbar", 0xA6);
  add("section", 0xA7); add("dieresis", 0xA8); add("copyright", 0xA9);
  add("ordfeminine", 0xAA); add("guillemotleft", 0xAB); add("logicalnot", 0xAC);
  add("registered", 0xAE); add("macron", 0xAF); add("degree", 0xB0);
  add("plusminus", 0xB1); add("acute", 0xB4); add("mu", 0xB5);
  add("paragraph", 0xB6); add("periodcentered", 0xB7);
  add("cedilla", 0xB8); add("ordmasculine", 0xBA);
  add("guillemotright", 0xBB); add("onequarter", 0xBC);
  add("onehalf", 0xBD); add("threequarters", 0xBE);
  add("questiondown", 0xBF); add("Agrave", 0xC0); add("Aacute", 0xC1);
  add("Acircumflex", 0xC2); add("Atilde", 0xC3); add("Adieresis", 0xC4);
  add("Aring", 0xC5); add("AE", 0xC6); add("Ccedilla", 0xC7);
  add("Egrave", 0xC8); add("Eacute", 0xC9); add("Ecircumflex", 0xCA);
  add("Edieresis", 0xCB); add("Igrave", 0xCC); add("Iacute", 0xCD);
  add("Icircumflex", 0xCE); add("Idieresis", 0xCF); add("Eth", 0xD0);
  add("Ntilde", 0xD1); add("Ograve", 0xD2); add("Oacute", 0xD3);
  add("Ocircumflex", 0xD4); add("Otilde", 0xD5); add("Odieresis", 0xD6);
  add("multiply", 0xD7); add("Oslash", 0xD8); add("Ugrave", 0xD9);
  add("Uacute", 0xDA); add("Ucircumflex", 0xDB); add("Udieresis", 0xDC);
  add("Yacute", 0xDD); add("Thorn", 0xDE); add("germandbls", 0xDF);
  add("agrave", 0xE0); add("aacute", 0xE1); add("acircumflex", 0xE2);
  add("atilde", 0xE3); add("adieresis", 0xE4); add("aring", 0xE5);
  add("ae", 0xE6); add("ccedilla", 0xE7); add("egrave", 0xE8);
  add("eacute", 0xE9); add("ecircumflex", 0xEA); add("edieresis", 0xEB);
  add("igrave", 0xEC); add("iacute", 0xED); add("icircumflex", 0xEE);
  add("idieresis", 0xEF); add("eth", 0xF0); add("ntilde", 0xF1);
  add("ograve", 0xF2); add("oacute", 0xF3); add("ocircumflex", 0xF4);
  add("otilde", 0xF5); add("odieresis", 0xF6); add("divide", 0xF7);
  add("oslash", 0xF8); add("ugrave", 0xF9); add("uacute", 0xFA);
  add("ucircumflex", 0xFB); add("udieresis", 0xFC); add("yacute", 0xFD);
  add("thorn", 0xFE); add("ydieresis", 0xFF);
  // Типографика
  add("quoteleft", 0x2018); add("quoteright", 0x2019);
  add("quotedblleft", 0x201C); add("quotedblright", 0x201D);
  add("quotesinglbase", 0x201A); add("quotedblbase", 0x201E);
  add("guilsinglleft", 0x2039); add("guilsinglright", 0x203A);
  add("endash", 0x2013); add("emdash", 0x2014); add("bullet", 0x2022);
  add("ellipsis", 0x2026); add("dagger", 0x2020); add("daggerdbl", 0x2021);
  add("perthousand", 0x2030); add("fi", 0xFB01); add("fl", 0xFB02);
  add("Lslash", 0x0141); add("lslash", 0x0142); add("OE", 0x0152);
  add("oe", 0x0153); add("Scaron", 0x0160); add("scaron", 0x0161);
  add("Ydieresis", 0x0178); add("Zcaron", 0x017D); add("zcaron", 0x017E);
  add("Euro", 0x20AC); add("trademark", 0x2122); add("minus", 0x2212);
  add("fraction", 0x2044); add("florin", 0x0192); add("circumflex", 0x02C6);
  add("caron", 0x02C7); add("breve", 0x02D8); add("dotaccent", 0x02D9);
  add("ring", 0x02DA); add("ogonek", 0x02DB); add("tilde", 0x02DC);
  add("hungarumlaut", 0x02DD); add("horizontalbar", 0x2015);
  add("dotlessi", 0x0131); add("radical", 0x221A); add("Fhook", 0x0192);
  add("quoteReversed", 0x201B);
  return m;
}

/** Имя глифа → Unicode (с поддержкой uniXXXX / uXXXX) */
function glyphNameToUnicode(name: string): number | undefined {
  if (!name) return undefined;
  const direct = GLYPH_NAME_TO_UNICODE[name];
  if (direct !== undefined) return direct;
  const uni = /^uni([0-9A-Fa-f]{4,6})$/.exec(name);
  if (uni) {
    const cp = parseInt(uni[1], 16);
    if (cp >= 0 && cp <= 0x10FFFF) return cp;
  }
  const u = /^u([0-9A-Fa-f]{4,6})$/.exec(name);
  if (u) {
    const cp = parseInt(u[1], 16);
    if (cp >= 0 && cp <= 0x10FFFF) return cp;
  }
  return undefined;
}

/**
 * Обратное кодирование: Unicode → байт для встроенных кодировок
 * (WinAnsi / MacRoman). Возвращает undefined, если символ непредставим.
 */
function encodeSimpleChar(ch: string, encodingName: string): number | undefined {
  if (ch.length !== 1) return undefined;
  const code = ch.charCodeAt(0);
  if (code === 0x0A) return 0x0A;
  if (code === 0x0D) return 0x0D;
  if (code === 0x09) return 0x09;
  if (code < 0x80) return code;
  if (encodingName === "MacRomanEncoding") {
    for (let b = 0x80; b <= 0xFF; b++) {
      if (MACROMAN_HIGH[b - 0x80] === code) return b;
    }
    return undefined;
  }
  // WinAnsi (и Latin-1 диапазон StandardEncoding)
  if (code >= 0xA0 && code <= 0xFF) return code;
  if (encodingName === "WinAnsiEncoding") {
    // Спец-диапазон 0x80–0x9F — обратный проход по таблице
    for (let b = 0x80; b <= 0x9F; b++) {
      if (WINANSI_HIGH[b - 0x80] === code) return b;
    }
    // Дубли через имена глифов (AGL-синонимы позиций WinAnsi)
    const aliases: Record<string, number> = {
      "•": 0x95, "…": 0x85, "—": 0x97, "–": 0x96,
      "’": 0x92, "“": 0x93, "„": 0x84, "‚": 0x82,
      "š": 0x9A, "Š": 0x8A, "œ": 0x9C, "Œ": 0x8C,
      "ž": 0x9E, "Ž": 0x8E, "Ÿ": 0x9F, "™": 0x99,
      "ƒ": 0x83, "ˆ": 0x88, "˜": 0x98, "€": 0x80,
      "‹": 0x8B, "›": 0x9B, "†": 0x86, "‡": 0x87,
      "‘": 0x91, "”": 0x94,
    };
    return aliases[ch];
  }
  return undefined;
}

// ── Низкоуровневые утилиты pdf-lib (изолированные узкие приведения) ──────

/** Имя PDFName без ведущего слэша ("F1") */
function nameValue(name: PDFName): string {
  return name.asString().replace(/^\//, "");
}

/** Безопасно получить имя из словаря */
function dictName(dict: PDFDict, key: string): string | undefined {
  const v = dict.get(PDFName.of(key));
  return v instanceof PDFName ? nameValue(v) : undefined;
}

/** Безопасно получить число из словаря */
function dictNumber(dict: PDFDict, key: string): number | undefined {
  const v = dict.get(PDFName.of(key));
  return v instanceof PDFNumber ? v.asNumber() : undefined;
}

/** Разворачивает поток: FlateDecode через pako, прочие фильтры — pdf-lib */
function decodeStreamBytes(stream: PDFRawStream): Uint8Array | null {
  try {
    // ВАЖНО: PDFNull экспортируется из pdf-lib как экземпляр-синглтон,
    // а не класс — instanceof по нему бросает TypeError
    const filter = stream.dict.get(PDFName.of("Filter"));
    if (filter === undefined) {
      return stream.contents;
    }
    let isFlate = false;
    if (filter instanceof PDFName) {
      isFlate = nameValue(filter) === "FlateDecode";
    } else if (filter instanceof PDFArray) {
      const first = filter.lookupMaybe(0, PDFName);
      isFlate = !!first && nameValue(first) === "FlateDecode";
    }
    if (isFlate) {
      // Основной путь: zlib-поток → pako.inflate
      try {
        return new Uint8Array(inflate(stream.contents));
      } catch {
        try {
          // Повреждённый zlib-заголовок — пробуем raw deflate
          return new Uint8Array(inflate(stream.contents, { raw: true }));
        } catch {
          return null;
        }
      }
    }
    // Прочие фильтры (LZW, ASCII85, ASCIIHex, RunLength) — декодер pdf-lib
    const decoded = decodePDFRawStream(stream).decode();
    return new Uint8Array(decoded);
  } catch {
    return null;
  }
}

// ── Токенизатор контентного потока ────────────────────────────────────────

interface StringToken {
  t: "str";
  bytes: Uint8Array;
  start: number;
  end: number;
}
interface NumToken {
  t: "num";
  v: number;
  start: number;
  end: number;
}
interface NameToken {
  t: "name";
  v: string;
  start: number;
  end: number;
}
interface ArrayToken {
  t: "arr";
  /** Элементы TJ: числа (кернинг) и строки */
  items: Array<{ num?: number; str?: Uint8Array }>;
  start: number;
  end: number;
}
interface OpToken {
  t: "op";
  v: string;
  start: number;
  end: number;
}
interface SkipToken {
  t: "skip";
  start: number;
  end: number;
}
type Tok = StringToken | NumToken | NameToken | ArrayToken | OpToken | SkipToken;

const WS_SET = new Set([0x00, 0x09, 0x0A, 0x0C, 0x0D, 0x20]);
const DELIM_SET = new Set([0x28, 0x29, 0x3C, 0x3E, 0x5B, 0x5D, 0x7B, 0x7D, 0x2F, 0x25]);

function isWs(b: number): boolean { return WS_SET.has(b); }
function isDelim(b: number): boolean { return DELIM_SET.has(b); }

/** Разбор литеральной строки (...) с обработкой экранирований */
function parseLiteralString(content: Uint8Array, openIdx: number): { bytes: Uint8Array; end: number } | null {
  const out: number[] = [];
  let i = openIdx + 1;
  let depth = 1;
  const n = content.length;
  while (i < n) {
    const b = content[i];
    if (b === 0x5C) { // backslash
      const next = i + 1 < n ? content[i + 1] : -1;
      if (next === 0x6E) { out.push(0x0A); i += 2; }          // \n
      else if (next === 0x72) { out.push(0x0D); i += 2; }     // \r
      else if (next === 0x74) { out.push(0x09); i += 2; }     // \t
      else if (next === 0x62) { out.push(0x08); i += 2; }     // \b
      else if (next === 0x66) { out.push(0x0C); i += 2; }     // \f
      else if (next === 0x28) { out.push(0x28); i += 2; }
      else if (next === 0x29) { out.push(0x29); i += 2; }
      else if (next === 0x5C) { out.push(0x5C); i += 2; }
      else if (next >= 0x30 && next <= 0x37) {                // \ddd (octal)
        let val = 0;
        let digits = 0;
        let j = i + 1;
        while (j < n && digits < 3 && content[j] >= 0x30 && content[j] <= 0x37) {
          val = val * 8 + (content[j] - 0x30);
          j++; digits++;
        }
        out.push(val & 0xFF);
        i = j;
      } else if (next === 0x0D) {                              // \r\n или \r
        if (i + 2 < n && content[i + 2] === 0x0A) i += 3; else i += 2;
      } else if (next === 0x0A) { i += 2; }
      else if (next === -1) { i++; }
      else { out.push(next & 0xFF); i += 2; }
      continue;
    }
    if (b === 0x28) { depth++; out.push(b); i++; continue; }
    if (b === 0x29) {
      depth--;
      if (depth === 0) return { bytes: new Uint8Array(out), end: i };
      out.push(b); i++; continue;
    }
    if (b === 0x0D) { // CR / CRLF → LF (по спецификации)
      if (i + 1 < n && content[i + 1] === 0x0A) { out.push(0x0A); i += 2; }
      else { out.push(0x0A); i++; }
      continue;
    }
    if (b === 0x0A) { out.push(0x0A); i++; continue; }
    out.push(b); i++;
  }
  return null; // незакрытая строка — поток повреждён
}

/** Разбор hex-строки <...> */
function parseHexString(content: Uint8Array, openIdx: number): { bytes: Uint8Array; end: number } | null {
  let i = openIdx + 1;
  const digits: number[] = [];
  let hi = -1;
  const n = content.length;
  while (i < n) {
    const b = content[i];
    if (b === 0x3E) { // '>'
      if (hi >= 0) digits.push(hi); // нечётное количество — младший полубайт 0
      const bytes = new Uint8Array(digits.length);
      for (let k = 0; k < digits.length; k++) bytes[k] = digits[k];
      return { bytes, end: i };
    }
    let v = -1;
    if (b >= 0x30 && b <= 0x39) v = b - 0x30;
    else if (b >= 0x41 && b <= 0x46) v = b - 0x41 + 10;
    else if (b >= 0x61 && b <= 0x66) v = b - 0x61 + 10;
    if (v >= 0) {
      if (hi < 0) hi = v;
      else { digits.push((hi << 4) | v); hi = -1; }
    }
    i++;
  }
  return null;
}

/** Пропуск словаря << … >> (учитывая вложенные строки) */
function skipDict(content: Uint8Array, openIdx: number): number | null {
  let i = openIdx + 2;
  let depth = 1;
  const n = content.length;
  while (i < n) {
    const b = content[i];
    if (b === 0x3C) {
      if (i + 1 < n && content[i + 1] === 0x3C) { depth++; i += 2; continue; }
      const hex = parseHexString(content, i);
      if (!hex) return null;
      i = hex.end + 1;
      continue;
    }
    if (b === 0x3E) {
      if (i + 1 < n && content[i + 1] === 0x3E) {
        depth--;
        if (depth === 0) return i + 1;
        i += 2;
        continue;
      }
      i++; continue;
    }
    if (b === 0x28) {
      const lit = parseLiteralString(content, i);
      if (!lit) return null;
      i = lit.end + 1;
      continue;
    }
    i++;
  }
  return null;
}

/** Разбор массива [ … ] для TJ (числа и строки) */
function parseArray(content: Uint8Array, openIdx: number): { token: ArrayToken; end: number } | null {
  const items: Array<{ num?: number; str?: Uint8Array }> = [];
  let i = openIdx + 1;
  const n = content.length;
  while (i < n) {
    const b = content[i];
    if (isWs(b)) { i++; continue; }
    if (b === 0x5D) { // ']'
      return { token: { t: "arr", items, start: openIdx, end: i }, end: i };
    }
    if (b === 0x28) {
      const lit = parseLiteralString(content, i);
      if (!lit) return null;
      items.push({ str: lit.bytes });
      i = lit.end + 1;
      continue;
    }
    if (b === 0x3C && content[i + 1] !== 0x3C) {
      const hex = parseHexString(content, i);
      if (!hex) return null;
      items.push({ str: hex.bytes });
      i = hex.end + 1;
      continue;
    }
    if (b === 0x3C) {
      const dictEnd = skipDict(content, i);
      if (dictEnd === null) return null;
      i = dictEnd + 1;
      continue;
    }
    if (b === 0x5B) { // вложенный массив — пропускаем
      const nested = parseArray(content, i);
      if (!nested) return null;
      i = nested.end + 1;
      continue;
    }
    // число или имя внутри массива
    let j = i;
    while (j < n && !isWs(content[j]) && !isDelim(content[j])) j++;
    if (j === i) { i++; continue; }
    const text = latin1(content, i, j);
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(text)) {
      items.push({ num: parseFloat(text) });
    }
    i = j;
  }
  return null;
}

/**
 * Поиск конца inline-изображения (BI … ID <данные> EI).
 * Возвращает индекс символа 'E' последовательности "EI" или null.
 */
function findInlineImageEnd(content: Uint8Array, idEndIdx: number): number | null {
  let i = idEndIdx + 1;
  // Данные начинаются после одного пробельного символа за ID
  if (i < content.length && isWs(content[i])) i++;
  const n = content.length;
  while (i < n) {
    if (
      content[i] === 0x45 && content[i + 1] === 0x49 && // "EI"
      i > idEndIdx + 1 &&
      isWs(content[i - 1])
    ) {
      const after = i + 2 < n ? content[i + 2] : 0x20;
      if (isWs(after) || isDelim(after)) return i;
    }
    i++;
  }
  return null;
}

function latin1(content: Uint8Array, from: number, to: number): string {
  let s = "";
  for (let i = from; i < to; i++) s += String.fromCharCode(content[i]);
  return s;
}

/**
 * Токенизация декодированного контента страницы. При повреждении потока
 * возвращает то, что успела разобрать.
 */
function tokenizeContent(content: Uint8Array): Tok[] {
  const tokens: Tok[] = [];
  const n = content.length;
  let i = 0;
  try {
    while (i < n) {
      const b = content[i];
      if (isWs(b)) { i++; continue; }
      if (b === 0x25) { // комментарий — до конца строки
        while (i < n && content[i] !== 0x0A && content[i] !== 0x0D) i++;
        continue;
      }
      if (b === 0x28) { // '('
        const lit = parseLiteralString(content, i);
        if (!lit) break;
        tokens.push({ t: "str", bytes: lit.bytes, start: i, end: lit.end });
        i = lit.end + 1;
        continue;
      }
      if (b === 0x3C) { // '<' или '<<'
        if (content[i + 1] === 0x3C) {
          const dictEnd = skipDict(content, i);
          if (dictEnd === null) break;
          tokens.push({ t: "skip", start: i, end: dictEnd });
          i = dictEnd + 1;
          continue;
        }
        const hex = parseHexString(content, i);
        if (!hex) break;
        tokens.push({ t: "str", bytes: hex.bytes, start: i, end: hex.end });
        i = hex.end + 1;
        continue;
      }
      if (b === 0x5B) { // '[' — массив TJ
        const arr = parseArray(content, i);
        if (!arr) break;
        tokens.push(arr.token);
        i = arr.end + 1;
        continue;
      }
      if (b === 0x2F) { // '/' — имя
        let j = i + 1;
        while (j < n && !isWs(content[j]) && !isDelim(content[j])) j++;
        tokens.push({ t: "name", v: decodePdfName(latin1(content, i + 1, j)), start: i, end: j - 1 });
        i = j;
        continue;
      }
      // Число?
      const isNumStart =
        (b >= 0x30 && b <= 0x39) || b === 0x2D || b === 0x2B || b === 0x2E;
      if (isNumStart) {
        let j = i;
        while (j < n && !isWs(content[j]) && !isDelim(content[j])) j++;
        const text = latin1(content, i, j);
        const num = Number(text);
        if (!Number.isNaN(num)) {
          tokens.push({ t: "num", v: num, start: i, end: j - 1 });
        } else {
          tokens.push({ t: "op", v: text, start: i, end: j - 1 });
        }
        i = j;
        continue;
      }
      // Оператор
      let j = i;
      while (j < n && !isWs(content[j]) && !isDelim(content[j])) j++;
      if (j === i) { i++; continue; }
      const opName = latin1(content, i, j);
      tokens.push({ t: "op", v: opName, start: i, end: j - 1 });
      i = j;
      // Inline-изображение: BI … ID <данные> EI — пропускаем данные
      if (opName === "ID") {
        const idTok = tokens[tokens.length - 1];
        const eIdx = findInlineImageEnd(content, idTok.end);
        if (eIdx === null) break;
        i = eIdx + 2;
      }
    }
  } catch {
    // повреждённый поток — отдаём то, что успели
  }
  return tokens;
}

/** Декодирование имён с #XX-эскейпами */
function decodePdfName(raw: string): string {
  return raw.replace(/#([0-9A-Fa-f]{2})/g, (_, h) =>
    String.fromCharCode(parseInt(h, 16)),
  );
}

// ── Информация о шрифте ──────────────────────────────────────────────────

type SimpleEncodingName = "WinAnsiEncoding" | "StandardEncoding" | "MacRomanEncoding" | "Custom";

interface FontInfo {
  resource: string;
  baseFont: string;
  isCid: boolean;
  /** Длина кода в байтах (1 для простых, 2 для CID по умолчанию) */
  codeLength: number;
  /** Код → Unicode (ToUnicode; у простых — из кодировки при разборе) */
  toUnicode: Map<number, string>;
  /** Кодировка простого шрифта (для обратного кодирования) */
  simpleEncoding: SimpleEncodingName;
  /** /Differences: код → имя глифа */
  differences: Map<number, string>;
  /** Ширины глифов (единицы /1000 кегля) */
  widths: Map<number, number>;
  /** Ширина по умолчанию (CID /DW, простые — 500) */
  defaultWidth: number;
  /** Unicode → код (обратная карта для повторного кодирования) */
  reverse: Map<string, number>;
}

function utf16beFromBytes(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    const unit = (bytes[i] << 8) | bytes[i + 1];
    out += String.fromCharCode(unit);
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.length % 2 === 0 ? hex : hex + "0";
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    const v = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
    out[i] = Number.isNaN(v) ? 0 : v;
  }
  return out;
}

/** Прибавить число к big-endian hex-значению фиксированной длины */
function addHex(bytes: Uint8Array, delta: number): Uint8Array {
  const out = Uint8Array.from(bytes);
  let carry = delta;
  for (let i = out.length - 1; i >= 0 && carry > 0; i--) {
    const sum = out[i] + (carry & 0xFF);
    out[i] = sum & 0xFF;
    carry = (carry >>> 8) + (sum > 0xFF ? 1 : 0);
  }
  return out;
}

/**
 * Разбор CMap /ToUnicode: bfchar/bfrange/begincodespacerange.
 * Best-effort: битые секции пропускаются.
 */
function parseToUnicodeCMap(text: string): Map<number, string> {
  const map = new Map<number, string>();
  try {
    const hexTokens = (src: string): Array<{ value: string }> => {
      const out: Array<{ value: string }> = [];
      const re = /<([0-9A-Fa-f]*)>/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(src)) !== null) out.push({ value: m[1] });
      return out;
    };
    // beginbfchar <src> <dst> … endbfchar
    const bfcharRe = /beginbfchar([\s\S]*?)endbfchar/g;
    let bm: RegExpExecArray | null;
    while ((bm = bfcharRe.exec(text)) !== null) {
      const toks = hexTokens(bm[1]);
      for (let i = 0; i + 1 < toks.length; i += 2) {
        const src = parseInt(toks[i].value, 16);
        if (Number.isNaN(src)) continue;
        map.set(src, utf16beFromBytes(hexToBytes(toks[i + 1].value)));
      }
    }
    // beginbfrange <lo> <hi> <dstStart> | <lo> <hi> [<d1> <d2> …] endbfrange
    const tripleRe =
      /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(<([0-9A-Fa-f]+)>|\[([^\]]*)\])/g;
    const bfrangeRe = /beginbfrange([\s\S]*?)endbfrange/g;
    let rm: RegExpExecArray | null;
    while ((rm = bfrangeRe.exec(text)) !== null) {
      const body = rm[1];
      let tm: RegExpExecArray | null;
      while ((tm = tripleRe.exec(body)) !== null) {
        const lo = parseInt(tm[1], 16);
        const hi = parseInt(tm[2], 16);
        if (Number.isNaN(lo) || Number.isNaN(hi) || hi < lo || hi - lo > 65535) continue;
        if (tm[4] !== undefined) {
          // <dstStart>: lo..hi → dstStart + (code - lo)
          const dstStartBytes = hexToBytes(tm[4]);
          for (let c = lo; c <= hi; c++) {
            map.set(c, utf16beFromBytes(addHex(dstStartBytes, c - lo)));
          }
        } else if (tm[5] !== undefined) {
          // [d1 d2 …]: последовательные коды → элементы массива
          const items = hexTokens(tm[5]);
          for (let k = 0; k < items.length && lo + k <= hi; k++) {
            map.set(lo + k, utf16beFromBytes(hexToBytes(items[k].value)));
          }
        }
      }
    }
  } catch {
    // Битая CMap — отдаём что есть
  }
  return map;
}

/**
 * Разбор словаря шрифта из /Resources /Font.
 * Определяет CID/простой тип, кодировку, ширины и карту ToUnicode.
 */
function parseFontInfo(resource: string, fontDict: PDFDict, context: PDFDocument["context"]): FontInfo {
  const info: FontInfo = {
    resource,
    baseFont: resource,
    isCid: false,
    codeLength: 1,
    toUnicode: new Map(),
    simpleEncoding: "WinAnsiEncoding",
    differences: new Map(),
    widths: new Map(),
    defaultWidth: 500,
    reverse: new Map(),
  };
  try {
    const baseFontRaw = dictName(fontDict, "BaseFont");
    info.baseFont = baseFontRaw ? stripSubsetPrefix(baseFontRaw) : resource;
    const subtype = dictName(fontDict, "Subtype") || "";

    // /ToUnicode — приоритетная карта (точнее встроенных кодировок)
    const toUnicodeObj = fontDict.get(PDFName.of("ToUnicode"));
    let toUnicode: Map<number, string> | null = null;
    if (toUnicodeObj) {
      // lookupMaybe в pdf-lib не типизирован для PDFRawStream —
      // резолвим вручную через lookup + instanceof
      const looked = context.lookup(toUnicodeObj);
      const stream = looked instanceof PDFRawStream ? looked : null;
      if (stream) {
        const bytes = decodeStreamBytes(stream);
        if (bytes) toUnicode = parseToUnicodeCMap(latin1(bytes, 0, bytes.length));
      }
    }

    if (subtype === "Type0") {
      info.isCid = true;
      info.codeLength = 2;
      info.defaultWidth = 1000;
      const encName = dictName(fontDict, "Encoding");
      if (encName === undefined) {
        // Encoding — поток CMap: вытащить длину кода из codespace
        const encObj = fontDict.get(PDFName.of("Encoding"));
        const encLooked = encObj ? context.lookup(encObj) : null;
        const encStream = encLooked instanceof PDFRawStream ? encLooked : null;
        if (encStream) {
          const bytes = decodeStreamBytes(encStream);
          if (bytes) {
            const m = /begincodespacerange\s*<([0-9A-Fa-f]+)>/.exec(latin1(bytes, 0, bytes.length));
            if (m) info.codeLength = Math.max(1, Math.min(4, Math.floor(m[1].length / 2)));
          }
        }
      }
      // Ширины: /W в дочернем CIDFont
      const descArr = fontDict.lookupMaybe(PDFName.of("DescendantFonts"), PDFArray);
      if (descArr && descArr.size() > 0) {
        const desc = descArr.lookupMaybe(0, PDFDict);
        if (desc) {
          const dw = dictNumber(desc, "DW");
          if (dw !== undefined) info.defaultWidth = dw;
          const wArr = desc.lookupMaybe(PDFName.of("W"), PDFArray);
          if (wArr) parseCidWidths(wArr, info.widths);
        }
      }
      if (toUnicode) info.toUnicode = toUnicode;
    } else {
      // Простой шрифт (Type1 / TrueType / Type3 / MMType1)
      const encObj = fontDict.get(PDFName.of("Encoding"));
      if (encObj instanceof PDFName) {
        const enc = nameValue(encObj);
        info.simpleEncoding =
          enc === "StandardEncoding" || enc === "MacRomanEncoding"
            ? (enc as SimpleEncodingName)
            : "WinAnsiEncoding";
      } else if (encObj) {
        const encDict = context.lookupMaybe(encObj, PDFDict);
        if (encDict) {
          const base = dictName(encDict, "BaseEncoding");
          info.simpleEncoding =
            base === "StandardEncoding" || base === "MacRomanEncoding"
              ? (base as SimpleEncodingName)
              : "Custom";
          const diffs = encDict.lookupMaybe(PDFName.of("Differences"), PDFArray);
          if (diffs) parseDifferences(diffs, info.differences);
          if (info.differences.size === 0) info.simpleEncoding = "WinAnsiEncoding";
        }
      }
      // Ширины: /Widths + /FirstChar
      const widthsArr = fontDict.lookupMaybe(PDFName.of("Widths"), PDFArray);
      const firstChar = dictNumber(fontDict, "FirstChar");
      if (widthsArr && firstChar !== undefined) {
        for (let i = 0; i < widthsArr.size(); i++) {
          const w = widthsArr.lookupMaybe(i, PDFNumber);
          if (w) info.widths.set(firstChar + i, w.asNumber());
        }
      }
      // ToUnicode у простых шрифтов тоже встречается — он точнее таблиц
      if (toUnicode) info.toUnicode = toUnicode;
    }
    buildReverseMap(info);
  } catch {
    // Битый шрифт — работаем с тем, что успели собрать
  }
  return info;
}

/** Разбор /Differences: [24 /a /b 30 /c …] */
function parseDifferences(diffs: PDFArray, into: Map<number, string>): void {
  let code = 0;
  for (let i = 0; i < diffs.size(); i++) {
    const el = diffs.get(i);
    if (el instanceof PDFNumber) {
      code = el.asNumber();
    } else if (el instanceof PDFName) {
      into.set(code, nameValue(el));
      code++;
    }
  }
}

/** Разбор CID-массива /W: [c [w…] c1 c2 w …] */
function parseCidWidths(wArr: PDFArray, into: Map<number, number>): void {
  let i = 0;
  while (i < wArr.size()) {
    const c = wArr.lookupMaybe(i, PDFNumber);
    if (!c) break;
    const code = c.asNumber();
    const nextRaw = wArr.get(i + 1);
    if (nextRaw instanceof PDFArray) {
      for (let k = 0; k < nextRaw.size(); k++) {
        const w = nextRaw.lookupMaybe(k, PDFNumber);
        if (w) into.set(code + k, w.asNumber());
      }
      i += 2;
    } else {
      const c2 = wArr.lookupMaybe(i + 1, PDFNumber);
      const w = wArr.lookupMaybe(i + 2, PDFNumber);
      if (c2 && w) {
        const end = Math.min(c2.asNumber(), code + 65535);
        for (let cc = code; cc <= end; cc++) into.set(cc, w.asNumber());
        i += 3;
      } else {
        i += 1;
      }
    }
  }
}

/** Убрать subset-префикс "ABCDEF+" из /BaseFont */
function stripSubsetPrefix(name: string): string {
  return name.replace(/^[A-Z]{6}\+/, "");
}

/** Обратная карта Unicode → код (для повторного кодирования текста) */
function buildReverseMap(info: FontInfo): void {
  if (info.isCid) {
    for (const [code, str] of info.toUnicode) {
      if (str.length === 1 && !info.reverse.has(str)) info.reverse.set(str, code);
    }
    return;
  }
  if (info.toUnicode.size > 0) {
    for (const [code, str] of info.toUnicode) {
      if (str.length === 1 && !info.reverse.has(str)) info.reverse.set(str, code);
    }
    return;
  }
  // Простой шрифт без ToUnicode: прогоняем все 256 байтов через декодер
  const probe = new Uint8Array(256);
  for (let b = 0; b < 256; b++) probe[b] = b;
  const decoded = decodeSimpleBytes(probe, info);
  for (let b = 0; b < 256; b++) {
    const ch = decoded.text[b];
    if (ch && ch.length === 1 && !info.reverse.has(ch)) info.reverse.set(ch, b);
  }
}

interface DecodedRun {
  /** Текст по глифам (пропущенные глифы — пустая строка) */
  text: string[];
  /** Исходный код каждого глифа */
  codeIndex: number[];
  /** Ширина каждого глифа в единицах /1000 */
  widths: number[];
}

/** Декодирование байтов строки простым шрифтом (1 байт = 1 код) */
function decodeSimpleBytes(bytes: Uint8Array, font: FontInfo): DecodedRun {
  const text: string[] = [];
  const codeIndex: number[] = [];
  const widths: number[] = [];
  for (let i = 0; i < bytes.length; i++) {
    const code = bytes[i];
    let ch = "";
    if (font.toUnicode.size > 0) {
      ch = font.toUnicode.get(code) ?? "";
    } else {
      const diffName = font.differences.get(code);
      if (diffName !== undefined) {
        const u = glyphNameToUnicode(diffName);
        ch = u !== undefined ? String.fromCharCode(u) : "";
      } else if (code < 0x80) {
        ch = String.fromCharCode(code);
      } else if (font.simpleEncoding === "StandardEncoding") {
        const u = glyphNameToUnicode(STANDARD_HIGH_NAMES[code - 0x80] || "");
        ch = u !== undefined ? String.fromCharCode(u) : "";
      } else if (font.simpleEncoding === "MacRomanEncoding") {
        const u = MACROMAN_HIGH[code - 0x80];
        ch = u !== undefined ? String.fromCharCode(u) : "";
      } else if (font.simpleEncoding === "Custom") {
        ch = "";
      } else {
        const u = WINANSI_HIGH[code - 0x80];
        ch = u !== undefined ? String.fromCharCode(u) : "";
      }
    }
    text.push(ch);
    codeIndex.push(code);
    widths.push(font.widths.get(code) ?? (font.widths.size === 0 ? 500 : 0));
  }
  return { text, codeIndex, widths };
}

/** Декодирование байтов строки CID-шрифтом (2 байта = 1 код по умолчанию) */
function decodeCidBytes(bytes: Uint8Array, font: FontInfo): DecodedRun {
  const text: string[] = [];
  const codeIndex: number[] = [];
  const widths: number[] = [];
  const step = Math.max(1, font.codeLength);
  for (let i = 0; i + step <= bytes.length; i += step) {
    let code = 0;
    for (let k = 0; k < step; k++) code = (code << 8) | bytes[i + k];
    text.push(font.toUnicode.get(code) ?? "");
    codeIndex.push(code);
    widths.push(font.widths.get(code) ?? font.defaultWidth);
  }
  return { text, codeIndex, widths };
}

/**
 * Повторное кодирование unicode-строки байтами шрифта.
 * Возвращает null, если хотя бы один символ не кодируется картой шрифта
 * (см. п.2 ROADMAP — тогда правка уходит в fallback).
 */
function encodeStringForFont(text: string, font: FontInfo): Uint8Array | null {
  const out: number[] = [];
  // Быстрый путь: обратная карта из ToUnicode/прогона декодера
  const canUseReverse =
    !font.isCid && font.differences.size === 0 && font.reverse.size > 0;
  for (const ch of text) {
    if (ch === "\n" || ch === "\r") continue; // переносы внутри объекта не кодируем
    let code: number | undefined;
    if (canUseReverse) {
      code = font.reverse.get(ch);
    } else if (font.isCid) {
      code = font.reverse.get(ch);
    } else {
      // Шрифт с /Differences: ищем код по имени глифа
      code = undefined;
      for (const [c, name] of font.differences) {
        const u = glyphNameToUnicode(name);
        if (u === ch.charCodeAt(0)) { code = c; break; }
      }
      if (code === undefined) code = encodeSimpleChar(ch, font.simpleEncoding);
    }
    if (code === undefined || code < 0) return null;
    if (font.isCid) {
      const step = Math.max(1, font.codeLength);
      for (let k = step - 1; k >= 0; k--) out.push((code >> (8 * k)) & 0xFF);
    } else {
      out.push(code & 0xFF);
    }
  }
  return new Uint8Array(out);
}

// ── Матрицы (a b c d e f) ─────────────────────────────────────────────────

function mulMatrix(m1: number[], m2: number[]): number[] {
  return [
    m1[0] * m2[0] + m1[1] * m2[2],
    m1[0] * m2[1] + m1[1] * m2[3],
    m1[2] * m2[0] + m1[3] * m2[2],
    m1[2] * m2[1] + m1[3] * m2[3],
    m1[4] * m2[0] + m1[5] * m2[2] + m2[4],
    m1[4] * m2[1] + m1[5] * m2[3] + m2[5],
  ];
}

function matrixScale(m: number[]): number {
  const det = Math.abs(m[0] * m[3] - m[1] * m[2]);
  return det > 1e-12 ? Math.sqrt(det) : 1;
}

/** Матрица «простая»: только перенос и/или масштаб (без поворота/наклона) */
function isSimpleMatrix(m: number[]): boolean {
  const scale = Math.max(Math.abs(m[0]), Math.abs(m[3]), 1e-6);
  return Math.abs(m[1]) <= scale * 0.01 && Math.abs(m[2]) <= scale * 0.01;
}

// ── Разбор страницы: контент + шрифты + интерпретация ────────────────────

interface InternalTextObject extends NativeTextObject {
  /** Простая ли текстовая матрица (переписываемая) */
  matrixSimple: boolean;
  /** Индекс первого токена-операнда показывающего оператора */
  operandStart: number;
  /** Горизонтальный масштаб Tz (%) */
  hScale: number;
}

interface PageParse {
  tokens: Tok[];
  content: Uint8Array;
  textObjects: InternalTextObject[];
}

const SHOW_OPS = new Set(["Tj", "TJ", "'", '"']);

/**
 * Разобрать страницу: декодировать контентные потоки, токенизировать,
 * интерпретировать текстовые операторы и собрать объекты.
 * Возвращает null, если страница нечитаема.
 */
function parsePage(doc: PDFDocument, pageNum: number): PageParse | null {
  try {
    const page = doc.getPage(pageNum - 1);
    const node = page.node;
    const context = doc.context;

    // /Contents — одиночный поток или массив потоков (склеиваем по порядку)
    const contentsRaw = node.Contents();
    const streams: PDFRawStream[] = [];
    if (contentsRaw instanceof PDFRawStream) {
      streams.push(contentsRaw);
    } else if (contentsRaw instanceof PDFArray) {
      for (let i = 0; i < contentsRaw.size(); i++) {
        const el = contentsRaw.lookupMaybe(i, PDFRawStream);
        if (el) streams.push(el);
      }
    }
    if (streams.length === 0) return null;

    const parts: Uint8Array[] = [];
    for (const st of streams) {
      const bytes = decodeStreamBytes(st);
      if (bytes) parts.push(bytes);
    }
    if (parts.length === 0) return null;
    const total = parts.reduce((acc, p) => acc + p.length, 0);
    const content = new Uint8Array(total);
    let off = 0;
    for (const p of parts) { content.set(p, off); off += p.length; }

    // /Resources /Font — словарь ресурсов шрифтов (учитывая наследование)
    const fonts = new Map<string, PDFDict>();
    try {
      const resources = node.Resources();
      if (resources) {
        const fontDicts = resources.lookupMaybe(PDFName.of("Font"), PDFDict);
        if (fontDicts) {
          for (const [key, value] of fontDicts.entries()) {
            const fd = context.lookupMaybe(value, PDFDict);
            if (fd) fonts.set(nameValue(key), fd);
          }
        }
      }
    } catch {
      // Нет ресурсов — текст не декодируем, но поток читаем
    }

    const fontInfos = new Map<string, FontInfo>();
    const getFont = (resName: string): FontInfo | null => {
      const cached = fontInfos.get(resName);
      if (cached) return cached;
      const dict = fonts.get(resName);
      if (!dict) return null;
      const info = parseFontInfo(resName, dict, context);
      fontInfos.set(resName, info);
      return info;
    };

    const tokens = tokenizeContent(content);
    const textObjects = interpretContent(tokens, getFont, pageNum);
    return { tokens, content, textObjects };
  } catch (err) {
    return null;
  }
}

/** Состояние интерпретации (стек q/Q сохраняет и текстовое состояние) */
interface GState {
  ctm: number[];
  fontSize: number;
  charSpacing: number;
  wordSpacing: number;
  hScale: number;
  leading: number;
  fontRes: string | null;
  color: NativeTextColor;
  colorEverSet: boolean;
}

/**
 * Интерпретация практического подмножества текстовых операторов
 * (BT/ET, Tf, Tm, Td/TD/T*, TL, Tj/TJ/'/", rg/g/k/RG/G/K, q/Q, cm).
 * Все прочие операторы пропускаются безопасно.
 */
function interpretContent(tokens: Tok[], getFont: (res: string) => FontInfo | null, page: number): InternalTextObject[] {
  const objects: InternalTextObject[] = [];
  const identity = [1, 0, 0, 1, 0, 0];
  let gs: GState = {
    ctm: [...identity],
    fontSize: 0,
    charSpacing: 0,
    wordSpacing: 0,
    hScale: 100,
    leading: 0,
    fontRes: null,
    color: { r: 0, g: 0, b: 0 },
    colorEverSet: false,
  };
  const gStack: GState[] = [];
  let tm: number[] = [...identity];
  let tlm: number[] = [...identity];
  let inText = false;

  const showObject = (tokIdx: number, opToken: OpToken, lineAdvance: boolean): void => {
    try {
      if (!gs.fontRes) return;
      const font = getFont(gs.fontRes);
      if (!font) return;

      // Строки оператора: Tj/'/" — строка-операнд; TJ — элементы массива
      const opStart = firstOperandIndex(tokens, tokIdx);
      const operands = tokens.slice(opStart, tokIdx);
      const strings: Uint8Array[] = [];
      let kerningAdjust = 0;
      if (opToken.v === "TJ") {
        const arrTok = operands.find((t): t is ArrayToken => t.t === "arr");
        if (!arrTok) return;
        for (const it of arrTok.items) {
          if (it.str) strings.push(it.str);
          else if (typeof it.num === "number") {
            kerningAdjust -= (it.num / 1000) * gs.fontSize * (gs.hScale / 100);
          }
        }
      } else {
        const strTok = operands.find((t): t is StringToken => t.t === "str");
        if (!strTok) return;
        strings.push(strTok.bytes);
        if (opToken.v === '"') {
          // " aw ac string: сначала Tw/Tc, затем T* и показ
          const nums = operands.filter((t): t is NumToken => t.t === "num");
          if (nums.length >= 2) {
            gs.wordSpacing = nums[0].v;
            gs.charSpacing = nums[1].v;
          }
        }
      }
      if (strings.length === 0) return;

      if (lineAdvance) {
        // ' и ": перевод строки (T*) перед показом
        tlm = mulMatrix([1, 0, 0, 1, 0, -gs.leading], tlm);
        tm = [...tlm];
      }

      // Декодирование и суммарная ширина (текстовые единицы)
      let text = "";
      let advance = 0;
      for (const bytes of strings) {
        const run = font.isCid ? decodeCidBytes(bytes, font) : decodeSimpleBytes(bytes, font);
        for (let i = 0; i < run.text.length; i++) {
          text += run.text[i];
          let tx = (run.widths[i] / 1000) * gs.fontSize;
          if (!font.isCid && run.codeIndex[i] === 32) tx += gs.wordSpacing;
          tx += gs.charSpacing;
          advance += tx * (gs.hScale / 100);
        }
      }
      advance += kerningAdjust;
      if (text.length === 0) return;

      // Позиция в координатах страницы: (Tm × CTM) × (0,0)
      const combined = mulMatrix(tm, gs.ctm);
      const size = gs.fontSize * matrixScale(combined);
      objects.push({
        id: `p${page}o${tokIdx}`,
        page,
        text,
        x: combined[4],
        y: combined[5],
        width: Math.abs(advance) * matrixScale(combined),
        height: size,
        size,
        fontResourceName: gs.fontRes,
        baseFontName: font.baseFont,
        isCid: font.isCid,
        colorRGB: { ...gs.color },
        opIndex: tokIdx,
        matrixSimple: isSimpleMatrix(tm) && isSimpleMatrix(gs.ctm),
        operandStart: opStart,
        hScale: gs.hScale,
      });

      // Обновление текстовой матрицы после показа (сдвиг на ширину строки)
      tm = mulMatrix([1, 0, 0, 1, advance, 0], tm);
    } catch {
      // Пропускаем проблемный объект — не роняем весь разбор
    }
  };

  for (let k = 0; k < tokens.length; k++) {
    const tok = tokens[k];
    if (tok.t !== "op") continue;
    const op = tok.v;
    const opStart = firstOperandIndex(tokens, k);
    const operands = tokens.slice(opStart, k);
    const nums = operands.filter((t): t is NumToken => t.t === "num");
    switch (op) {
      case "q":
        gStack.push({ ...gs, ctm: [...gs.ctm], color: { ...gs.color } });
        break;
      case "Q":
        if (gStack.length > 0) gs = gStack.pop()!;
        break;
      case "cm":
        if (nums.length >= 6) {
          gs.ctm = mulMatrix(
            [nums[0].v, nums[1].v, nums[2].v, nums[3].v, nums[4].v, nums[5].v],
            gs.ctm,
          );
        }
        break;
      case "BT":
        if (!inText) {
          inText = true;
          tm = [...identity];
          tlm = [...identity];
        }
        break;
      case "ET":
        inText = false;
        break;
      case "Tf": {
        const nameTok = operands.find((t): t is NameToken => t.t === "name");
        if (nameTok) gs.fontRes = nameTok.v;
        if (nums.length >= 1) gs.fontSize = nums[0].v;
        break;
      }
      case "Tm":
        if (nums.length >= 6) {
          tm = [nums[0].v, nums[1].v, nums[2].v, nums[3].v, nums[4].v, nums[5].v];
          tlm = [...tm];
        }
        break;
      case "Td":
        if (nums.length >= 2) {
          tlm = mulMatrix([1, 0, 0, 1, nums[0].v, nums[1].v], tlm);
          tm = [...tlm];
        }
        break;
      case "TD":
        if (nums.length >= 2) {
          gs.leading = -nums[1].v;
          tlm = mulMatrix([1, 0, 0, 1, nums[0].v, nums[1].v], tlm);
          tm = [...tlm];
        }
        break;
      case "TL":
        if (nums.length >= 1) gs.leading = nums[0].v;
        break;
      case "Tc":
        if (nums.length >= 1) gs.charSpacing = nums[0].v;
        break;
      case "Tw":
        if (nums.length >= 1) gs.wordSpacing = nums[0].v;
        break;
      case "Tz":
        if (nums.length >= 1 && nums[0].v !== 0) gs.hScale = nums[0].v;
        break;
      case "Tj":
      case "TJ":
        if (inText) showObject(k, tok, false);
        break;
      case "'":
      case '"':
        if (inText) showObject(k, tok, true);
        break;
      case "rg":
        if (nums.length >= 3) {
          gs.color = { r: clamp01(nums[0].v), g: clamp01(nums[1].v), b: clamp01(nums[2].v) };
          gs.colorEverSet = true;
        }
        break;
      case "g":
        if (nums.length >= 1) {
          const v = clamp01(nums[0].v);
          gs.color = { r: v, g: v, b: v };
          gs.colorEverSet = true;
        }
        break;
      case "k":
        if (nums.length >= 4) {
          gs.color = cmykToRgb(clamp01(nums[0].v), clamp01(nums[1].v), clamp01(nums[2].v), clamp01(nums[3].v));
          gs.colorEverSet = true;
        }
        break;
      case "RG":
        if (nums.length >= 3 && !gs.colorEverSet) {
          // Небрежные генераторы используют штриховой цвет для текста
          gs.color = { r: clamp01(nums[0].v), g: clamp01(nums[1].v), b: clamp01(nums[2].v) };
        }
        break;
      case "G":
        if (nums.length >= 1 && !gs.colorEverSet) {
          const v = clamp01(nums[0].v);
          gs.color = { r: v, g: v, b: v };
        }
        break;
      case "sc":
      case "scn":
        // Best-effort: 1 компонент — серый, 3 — RGB, 4 — CMYK
        if (nums.length === 1) {
          const v = clamp01(nums[0].v);
          gs.color = { r: v, g: v, b: v };
          gs.colorEverSet = true;
        } else if (nums.length === 3) {
          gs.color = { r: clamp01(nums[0].v), g: clamp01(nums[1].v), b: clamp01(nums[2].v) };
          gs.colorEverSet = true;
        } else if (nums.length === 4) {
          gs.color = cmykToRgb(clamp01(nums[0].v), clamp01(nums[1].v), clamp01(nums[2].v), clamp01(nums[3].v));
          gs.colorEverSet = true;
        }
        break;
      default:
        break;
    }
  }
  return objects;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));
}

function cmykToRgb(c: number, m: number, y: number, k: number): NativeTextColor {
  return {
    r: (1 - c) * (1 - k),
    g: (1 - m) * (1 - k),
    b: (1 - y) * (1 - k),
  };
}

/** Индекс первого операнда оператора (после предыдущего оператора) */
function firstOperandIndex(tokens: Tok[], opIdx: number): number {
  let i = opIdx - 1;
  while (i >= 0 && tokens[i].t !== "op") i--;
  return i + 1;
}

// ── Публичное API: извлечение ─────────────────────────────────────────────

/**
 * Извлечь нативные текстовые объекты страницы (п.1 ROADMAP).
 * Никогда не бросает: при любых проблемах возвращает [].
 */
export async function extractNativeTextObjects(
  pdfBytes: ArrayBuffer | Uint8Array,
  pageNum: number,
): Promise<NativeTextObject[]> {
  try {
    const doc = await PDFDocument.load(pdfBytes, {
      ignoreEncryption: true,
      updateMetadata: false,
    });
    if (pageNum < 1 || pageNum > doc.getPageCount()) return [];
    const parsed = parsePage(doc, pageNum);
    if (!parsed) return [];
    return parsed.textObjects.map((o) => ({
      id: o.id,
      page: o.page,
      text: o.text,
      x: o.x,
      y: o.y,
      width: o.width,
      height: o.height,
      size: o.size,
      fontResourceName: o.fontResourceName,
      baseFontName: o.baseFontName,
      isCid: o.isCid,
      colorRGB: { ...o.colorRGB },
      opIndex: o.opIndex,
    }));
  } catch (err) {
    return [];
  }
}

// ── Публичное API: применение правок ──────────────────────────────────────

interface MergedEdit {
  id: string;
  page: number;
  opIndex: number;
  kind: "replace" | "move" | "delete";
  newText?: string;
  size?: number;
  colorRGB?: NativeTextColor;
  dx: number;
  dy: number;
  familyChange: boolean;
}

/**
 * Слить накопленные правки по адресу (page, opIndex): смещения суммируются,
 * текст/размер/цвет — последнее заданное значение; удаление перекрывает
 * текстовые изменения, замена после удаления возвращает объект.
 */
function mergeEdits(edits: NativeTextEdit[]): Map<string, MergedEdit> {
  const merged = new Map<string, MergedEdit>();
  for (const e of edits) {
    const key = `${e.page}:${e.opIndex}`;
    let m = merged.get(key);
    if (!m) {
      m = {
        id: e.id,
        page: e.page,
        opIndex: e.opIndex,
        kind: "move",
        dx: 0,
        dy: 0,
        familyChange: false,
      };
      merged.set(key, m);
    }
    m.dx += e.dx || 0;
    m.dy += e.dy || 0;
    if (e.newText !== undefined) m.newText = e.newText;
    if (e.size !== undefined) m.size = e.size;
    if (e.colorRGB !== undefined) m.colorRGB = { ...e.colorRGB };
    if (e.fontResourceName) m.familyChange = true;
    if (e.kind === "delete") {
      m.kind = "delete";
      m.newText = undefined;
      m.size = undefined;
      m.colorRGB = undefined;
      m.familyChange = false;
    } else {
      // replace/move после delete возвращает объект (по порядку правок)
      m.kind = m.newText !== undefined || m.size !== undefined || m.colorRGB !== undefined
        ? "replace"
        : "move";
    }
  }
  return merged;
}

/** Форматирование числа для контентного потока (до 2 знаков, без хвостов) */
function fmtNum(v: number): string {
  if (!Number.isFinite(v)) return "0";
  const s = v.toFixed(2);
  const trimmed = s.replace(/\.?0+$/, "");
  return trimmed === "" || trimmed === "-" ? "0" : trimmed;
}

function fmtColor(c: NativeTextColor): string {
  return `${fmtNum(c.r)} ${fmtNum(c.g)} ${fmtNum(c.b)}`;
}

/** Hex-строка PDF (<…>) из байтов */
function hexString(bytes: Uint8Array): string {
  let s = "<";
  for (const b of bytes) s += b.toString(16).padStart(2, "0").toUpperCase();
  return s + ">";
}

function escapePdfName(name: string): string {
  return name.replace(/[^A-Za-z0-9+_.-]/g, "_");
}

/**
 * Пересборка оператора показа текста.
 *
 * delete → оператор (с операндами) удаляется из потока;
 * move   → перед оператором ставится абсолютный Tm с новой позицией,
 *          исходные операнды сохраняются БАЙТ-В-БАЙТ (строка не
 *          перекодируется — глифы и шрифт гарантированно те же);
 * replace→ самодостаточная группа «Tm + Tf + цвет + (строка) Tj» с ТЕМ ЖЕ
 *          ресурсом шрифта — встроенная гарнитура сохраняется (п.2).
 *          Строка перекодируется картой исходного шрифта; если хоть один
 *          символ не кодируется — правка уходит в fallback (null).
 *
 * Замена НЕ оборачивается в BT/ET: оператор уже находится внутри
 * текстового объекта, вложенные BT/ET недопустимы спецификацией.
 */
function rewriteShowingOp(
  obj: InternalTextObject,
  edit: MergedEdit,
  tokens: Tok[],
  content: Uint8Array,
  getFont: (res: string) => FontInfo | null,
  fallbacks: NativeFallback[],
): Uint8Array | null {
  const fallback = (reason: NativeFallbackReason): null => {
    fallbacks.push({
      id: edit.id,
      page: obj.page,
      reason,
      obj: {
        // текст — ЗАПРОШЕННЫЙ (его рисует оверлей поверх заплатки фона);
        // кегль/цвет — запрошенные, если заданы (оверлей повторит их);
        // x/y — позиция с учётом dx/dy (там рисуем оверлей),
        // origX/origY — исходная позиция (там остался текст — закрываем)
        text: edit.newText !== undefined && edit.newText.length > 0 ? edit.newText : obj.text,
        x: obj.x + edit.dx,
        y: obj.y + edit.dy,
        origX: obj.x,
        origY: obj.y,
        width: obj.width,
        height: obj.height,
        size: edit.size !== undefined && edit.size > 0 ? edit.size : obj.size,
        colorRGB: edit.colorRGB ? { ...edit.colorRGB } : { ...obj.colorRGB },
        baseFontName: obj.baseFontName,
      },
    });
    return null; // исходный текст не трогаем — закроется оверлеем
  };
  try {
    // Повёрнутый/наклонный текст надёжно переписывать нельзя — пропускаем
    if (!obj.matrixSimple) return null;

    const opTok = tokens[obj.opIndex];
    if (!opTok || opTok.t !== "op") return null;

    // Диапазон байтов на замену: операнды + оператор показа
    const firstTok = tokens[obj.operandStart];
    const from = firstTok ? firstTok.start : opTok.start;
    const to = opTok.end + 1;
    if (from < 0 || to > content.length || to <= from) return null;

    const tmSnippet = `1 0 0 1 ${fmtNum(obj.x + edit.dx)} ${fmtNum(obj.y + edit.dy)} Tm`;

    if (edit.kind === "delete") return new Uint8Array(0);

    if (edit.kind === "move") {
      // Исходные операнды байт-в-байт + исходный оператор
      const operandBytes: Uint8Array[] = [];
      for (let i = obj.operandStart; i < obj.opIndex; i++) {
        const t = tokens[i];
        if (!t || t.t === "op") continue;
        operandBytes.push(content.subarray(t.start, t.end + 1));
      }
      const opBytes = content.subarray(opTok.start, opTok.end + 1);
      const totalLen =
        tmSnippet.length + 1 +
        operandBytes.reduce((a, b) => a + b.length + 1, 0) +
        opBytes.length + 1;
      const out = new Uint8Array(totalLen);
      let w = 0;
      const put = (s: string | Uint8Array) => {
        if (typeof s === "string") {
          for (let i = 0; i < s.length; i++) out[w++] = s.charCodeAt(i);
        } else {
          out.set(s, w);
          w += s.length;
        }
        if (w < out.length) out[w++] = 0x20;
      };
      put(tmSnippet);
      for (const b of operandBytes) put(b);
      put(opBytes);
      return out.subarray(0, w);
    }

    // kind === "replace"
    if (edit.familyChange) return fallback("family-changed");
    const newText = edit.newText !== undefined ? edit.newText : obj.text;
    if (newText.length === 0) return new Uint8Array(0); // пустая замена = удаление

    const font = getFont(obj.fontResourceName);
    if (!font) return fallback("unencodable");
    const encoded = encodeStringForFont(newText, font);
    if (!encoded) return fallback("unencodable");

    // п.2: кегль и цвет меняются прямо в переписанном операторе —
    // шрифт остаётся оригинальным (его программа не трогается)
    const size = edit.size !== undefined && edit.size > 0 ? edit.size : obj.size;
    const color = edit.colorRGB ?? obj.colorRGB;
    const parts: string[] = [
      tmSnippet,
      `/${escapePdfName(obj.fontResourceName)} ${fmtNum(size)} Tf`,
      `${fmtColor(color)} rg`,
    ];
    if (Math.abs(obj.hScale - 100) > 0.5) parts.push(`${fmtNum(obj.hScale)} Tz`);
    parts.push(`${hexString(encoded)} ${opTok.v}`);
    const snippet = parts.join(" ") + " ";
    const out = new Uint8Array(snippet.length);
    for (let i = 0; i < snippet.length; i++) out[i] = snippet.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

/**
 * Применить накопленные нативные правки к байтам PDF (п.1 ROADMAP).
 *
 * Возвращает новые байты документа (с пересобранными контентными потоками)
 * и список fallback-правок, которые движок не смог применить нативно
 * (их закрывает визуальный слой — см. page.tsx). При отсутствии
 * применимых правок исходные байты возвращаются как есть.
 */
export async function applyNativeTextEdits(
  pdfBytes: ArrayBuffer | Uint8Array,
  edits: NativeTextEdit[],
): Promise<{ bytes: Uint8Array; fallback: NativeFallback[] }> {
  const fallback: NativeFallback[] = [];
  const originalBytes = pdfBytes instanceof Uint8Array ? pdfBytes : new Uint8Array(0);
  if (edits.length === 0 || originalBytes.length === 0) {
    return { bytes: originalBytes, fallback };
  }
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(originalBytes, {
      ignoreEncryption: true,
      updateMetadata: false,
    });
  } catch {
    return { bytes: originalBytes, fallback };
  }

  const merged = mergeEdits(edits);
  const byPage = new Map<number, MergedEdit[]>();
  for (const m of merged.values()) {
    const arr = byPage.get(m.page) ?? [];
    arr.push(m);
    byPage.set(m.page, arr);
  }

  let anyApplied = false;
  for (const [pageNum, pageEdits] of byPage) {
    try {
      if (pageNum < 1 || pageNum > doc.getPageCount()) continue;
      const parsed = parsePage(doc, pageNum);
      if (!parsed) continue;
      const { tokens, content } = parsed;
      const objectsByOp = new Map<number, InternalTextObject>();
      for (const o of parsed.textObjects) objectsByOp.set(o.opIndex, o);

      const getFont = (res: string): FontInfo | null => {
        try {
          const page = doc.getPage(pageNum - 1);
          const resources = page.node.Resources();
          if (!resources) return null;
          const fontDicts = resources.lookupMaybe(PDFName.of("Font"), PDFDict);
          if (!fontDicts) return null;
          const value = fontDicts.get(PDFName.of(res));
          const fd = value ? doc.context.lookupMaybe(value, PDFDict) : undefined;
          return fd ? parseFontInfo(res, fd, doc.context) : null;
        } catch {
          return null;
        }
      };

      // Байтовые замены: [начало, конец, новые байты] (data не бывает null —
      // null-результат rewriteShowingOp означает fallback и пропускается)
      type Splice = { from: number; to: number; data: Uint8Array };
      const splices: Splice[] = [];
      for (const edit of pageEdits) {
        const obj = objectsByOp.get(edit.opIndex);
        if (!obj) continue;
        const data = rewriteShowingOp(obj, edit, tokens, content, getFont, fallback);
        if (data === null) continue; // fallback / пропущено
        const opTok = tokens[edit.opIndex];
        if (!opTok || opTok.t !== "op") continue;
        const firstTok = tokens[obj.operandStart];
        const from = firstTok ? firstTok.start : opTok.start;
        const to = opTok.end + 1;
        if (to <= from || from < 0 || to > content.length) continue;
        splices.push({ from, to, data });
        anyApplied = true;
      }
      if (splices.length === 0) continue;

      // Склейка (диапазоны не пересекаются — у каждого оператора свои операнды)
      splices.sort((a, b) => a.from - b.from);
      const chunks: Uint8Array[] = [];
      let cursor = 0;
      for (const sp of splices) {
        if (sp.from < cursor) continue; // защита от наложения
        if (sp.from > cursor) chunks.push(content.subarray(cursor, sp.from));
        if (sp.data.length > 0) chunks.push(sp.data);
        cursor = sp.to;
      }
      if (cursor < content.length) chunks.push(content.subarray(cursor));
      let newLen = 0;
      for (const c of chunks) newLen += c.length;
      const newContent = new Uint8Array(newLen);
      let w = 0;
      for (const c of chunks) { newContent.set(c, w); w += c.length; }

      // Пересжатие (FlateDecode) и пересборка потока в документе
      const compressed = new Uint8Array(deflate(newContent, { level: 6 }));
      const page = doc.getPage(pageNum - 1);
      const dict = PDFDict.withContext(doc.context);
      dict.set(PDFName.of("Filter"), PDFName.of("FlateDecode"));
      dict.set(PDFName.of("Length"), PDFNumber.of(compressed.length));
      const newStream = PDFRawStream.of(dict, compressed);
      const newRef = doc.context.register(newStream);
      page.node.set(PDFName.of("Contents"), newRef);
    } catch (err) {
      // Страница не поддалась — правки этой страницы пропускаем молча
      console.warn("pdf-text-edit: страница", pageNum, "не отредактирована:", err);
    }
  }

  if (!anyApplied) {
    // Ничего не изменилось — не пересохраняем документ зря
    return { bytes: originalBytes, fallback };
  }

  try {
    const saved = await doc.save({ useObjectStreams: false });
    return { bytes: new Uint8Array(saved), fallback };
  } catch {
    return { bytes: originalBytes, fallback };
  }
}
