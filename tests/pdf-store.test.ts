/// <reference types="bun-types" />
/**
 * Юнит-тесты движка истории (undo/redo), ластика и второго документа
 * (ROADMAP п. 4).
 *
 * Запуск: bun test tests/pdf-store.test.ts
 */
import { describe, it, expect, beforeEach } from "bun:test";
import { usePdfEditorStore } from "@/lib/pdf-store";
import type { DrawingStroke } from "@/lib/pdf-store";

const s = () => usePdfEditorStore.getState();

function resetStore() {
  usePdfEditorStore.setState({
    pdfFile: null, fileName: "", totalPages: 0, currentPage: 1, pdfJsDoc: null,
    docVersion: 0,
    pageOrder: [], pageSelections: [], pageRotations: {},
    textAnnotations: [], placedFragments: [], eraserStrokes: [], drawingStrokes: [],
    stickyNotes: [], markAnnotations: [], pageAdjustments: {},
    secondaryPdfFile: null, secondaryFileName: "", secondaryPdfJsDoc: null,
    secondaryTotalPages: 0, secondaryCurrentPage: 1, secondaryPageSelections: [], showSecondary: false,
    historyStack: [], historyIndex: 0, canUndo: false, canRedo: false,
    hasUnsavedChanges: false,
  });
}

describe("история: коалесинг и ветка redo", () => {
  beforeEach(resetStore);

  it("операции с одним coalescing-ключом сливаются в один слой", () => {
    s().pushHistory("Изменение текста", { key: "text-1" });
    s().pushHistory("Изменение текста", { key: "text-1" });
    s().pushHistory("Изменение текста", { key: "text-1" });

    expect(s().historyStack.length).toBe(1);
    expect(s().historyIndex).toBe(1);
    expect(s().canUndo).toBe(true);
  });

  it("другой ключ создаёт новый слой", () => {
    s().pushHistory("Изменение текста", { key: "text-1" });
    s().pushHistory("Изменение текста", { key: "text-2" });

    expect(s().historyStack.length).toBe(2);
  });

  it("новая правка после undo отбрасывает redo-ветку", () => {
    s().pushHistory("Операция A");
    s().pushHistory("Операция B");
    s().undo();

    expect(s().canRedo).toBe(true);

    s().pushHistory("Операция C");
    expect(s().historyStack.length).toBe(2);
    expect(s().historyIndex).toBe(2);
    expect(s().canRedo).toBe(false);
    expect(s().historyStack[1].label).toBe("Операция C");
  });
});

describe("история: бюджет памяти", () => {
  beforeEach(resetStore);

  it("тяжёлые структурные операции вытесняют старейшие слои (лимит 320 МБ)", () => {
    const MB = 35 * 1024 * 1024;
    // 11 операций, каждая со своим документом в 35 МБ (итого 385 МБ > лимита).
    // HISTORY_MIN_ENTRIES = 10 → сохраняются 10 свежих слоёв, старейший вытесняется.
    for (let i = 0; i < 11; i++) {
      usePdfEditorStore.setState({ pdfFile: new Uint8Array(MB) });
      s().pushHistory(`Структурная операция ${i + 1}`);
    }

    expect(s().historyStack.length).toBe(10);
    expect(s().historyIndex).toBe(10);
    expect(s().canUndo).toBe(true);
    expect(s().historyStack[9].label).toBe("Структурная операция 11");
  });
});

describe("повороты страниц", () => {
  beforeEach(resetStore);

  it("поворот нормализуется по модулю 360", () => {
    s().rotatePage(90);
    expect(s().pageRotations[1]).toBe(90);

    s().rotatePage(180);
    expect(s().pageRotations[1]).toBe(270);

    s().rotatePage(90);
    expect(s().pageRotations[1]).toBe(0); // полный круг
  });

  it("undo последовательно возвращает все повороты", () => {
    s().rotatePage(90);
    s().rotatePage(90);
    s().rotatePage(90);

    s().undo();
    expect(s().pageRotations[1]).toBe(180);
    s().undo();
    expect(s().pageRotations[1]).toBe(90);
    s().undo();
    expect(s().pageRotations[1]).toBeUndefined();
    expect(s().canUndo).toBe(false);
    expect(s().canRedo).toBe(true);
  });
});

describe("undo после закрытия второго документа", () => {
  beforeEach(resetStore);

  it("undo восстанавливает открытый второй документ", async () => {
    const bytes = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 52]); // "%PDF-1.4"
    // Второй документ открыт (в реальном потоке открытие уже в истории)
    usePdfEditorStore.setState({
      secondaryPdfFile: bytes,
      secondaryFileName: "источник.pdf",
      secondaryTotalPages: 3,
      showSecondary: true,
    });

    // Закрытие — должно попадать в историю
    s().closeSecondaryPdf();
    expect(s().showSecondary).toBe(false);
    expect(s().secondaryPdfFile).toBeNull();

    // Undo возвращает источник фрагментов
    s().undo();
    expect(s().showSecondary).toBe(true);
    expect(s().secondaryPdfFile).toBe(bytes); // байты шарятся по ссылке
    expect(s().secondaryFileName).toBe("источник.pdf");
    expect(s().canRedo).toBe(true);
  });

  it("undo после закрытия не портит основной документ", async () => {
    const primary = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 52]);
    const secondary = new Uint8Array([1, 2, 3, 4]);
    usePdfEditorStore.setState({
      pdfFile: primary, fileName: "основной.pdf", totalPages: 5,
      secondaryPdfFile: secondary, showSecondary: true,
    });

    s().closeSecondaryPdf();
    s().undo();

    // Основной документ не затронут: тот же ref, тот же fileName
    expect(s().pdfFile).toBe(primary);
    expect(s().fileName).toBe("основной.pdf");
    expect(s().totalPages).toBe(5);
    expect(s().showSecondary).toBe(true);
    expect(s().secondaryPdfFile).toBe(secondary);
  });
});

describe("ластик: erasePenStrokesUnderEraser через addEraserStroke", () => {
  beforeEach(resetStore);

  function penStroke(points: Array<{ x: number; y: number }>, pageIndex = 1): DrawingStroke {
    return { id: `pen-${pageIndex}`, source: "primary", pageIndex, points, color: "#000000", width: 4 };
  }

  it("штрих под кистью ластика разбивается на части", () => {
    const strokes = [penStroke([{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 100, y: 0 }])];
    usePdfEditorStore.setState({ drawingStrokes: strokes });

    // Кисть у точки (25, 0) — стирает только первый сегмент (0→50)
    s().addEraserStroke({
      id: "eraser-1", source: "primary", pageIndex: 1,
      points: [{ x: 25, y: 0 }, { x: 30, y: 0 }], brushSize: 10,
    });

    const result = s().drawingStrokes;
    expect(result.length).toBe(1);                 // остаток штриха
    expect(result[0].points[0].x).toBe(50);        // начинается со второй части
    expect(result[0].points[result[0].points.length - 1].x).toBe(100);
    expect(s().eraserStrokes.length).toBe(1);
  });

  it("ластик не трогает штрихи на других страницах", () => {
    const strokes = [
      penStroke([{ x: 0, y: 0 }, { x: 100, y: 0 }], 1),
      penStroke([{ x: 0, y: 0 }, { x: 100, y: 0 }], 2),
    ];
    usePdfEditorStore.setState({ drawingStrokes: strokes });

    s().addEraserStroke({
      id: "eraser-1", source: "primary", pageIndex: 1,
      points: [{ x: 50, y: 0 }], brushSize: 10,
    });

    const result = s().drawingStrokes;
    // штрих второй страницы цел; штрих первой (один сегмент под кистью) удалён
    expect(result.some((st) => st.pageIndex === 2)).toBe(true);
    expect(result.some((st) => st.pageIndex === 1)).toBe(false);
  });

  it("undo возвращает стёртые штрихи пера", () => {
    const strokes = [penStroke([{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 100, y: 0 }])];
    usePdfEditorStore.setState({ drawingStrokes: strokes });

    s().addEraserStroke({
      id: "eraser-1", source: "primary", pageIndex: 1,
      points: [{ x: 25, y: 0 }], brushSize: 10,
    });
    expect(s().drawingStrokes.length).toBe(1);

    s().undo();
    expect(s().drawingStrokes.length).toBe(1);
    expect(s().drawingStrokes[0].points.length).toBe(3); // штрих восстановлен целиком
    expect(s().eraserStrokes.length).toBe(0);
  });
});
