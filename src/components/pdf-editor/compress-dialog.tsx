"use client";

/**
 * Диалог «Сжать PDF» (v2.1.6, пдф.txt п.2 — сжатие как в FineReader).
 *
 * Раньше «Сжать PDF (DPI)» сразу сохраняло файл с фиксированным качеством
 * JPEG 0.85 — при 150 DPI файл уменьшался всего ~в 2 раза. Теперь перед
 * сохранением открывается диалог с пресетами (DPI + качество JPEG) и
 * цветовым режимом (оттенки серого / чёрно-белый дают дополнительную
 * экономию на сканах) — можно сжать большие файлы до ~10 раз, сохраняя
 * читаемость текста.
 *
 * Поток: меню «Сжать PDF (DPI)» → событие `pdf-compress` → этот диалог →
 * «Сжать» → событие `pdf-compress-run` → page.tsx → «Сохранить как».
 */

import { useCallback, useEffect, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { FileDown, Gauge, Loader2 } from "lucide-react";
import { usePdfEditorStore } from "@/lib/pdf-store";
import { t } from "@/lib/i18n";

type CompressLevel = "max" | "strong" | "medium" | "high";
type CompressMode = "color" | "gray" | "bw";

const LEVELS: Record<
  CompressLevel,
  { dpi: number; quality: number; label: string; hint: string }
> = {
  max: {
    // v2.1.7 (пдф.txt п.2): «Максимального сжатия нет» — пресет усилен:
    // 100 DPI / 0.45 → 96 DPI / 0.4, плюс явный пункт меню.
    dpi: 96,
    quality: 0.4,
    // «Максимальное — 96 DPI (до ~12 раз, для больших файлов)»
    label: "Максимальное — 96 DPI",
    hint: "Самый маленький файл: обычно в 6–12 раз меньше. Текст остаётся читаемым, фото — заметно мягче.",
  },
  strong: {
    dpi: 150,
    quality: 0.6,
    // «Сильное — 150 DPI (обычно в 2–5 раз)»
    label: "Сильное — 150 DPI",
    hint: "Рекомендуется для сканов документов: обычно в 2–5 раз меньше, текст чёткий.",
  },
  medium: {
    dpi: 200,
    quality: 0.72,
    // «Среднее — 200 DPI (обычно в 1.5–3 раза)»
    label: "Среднее — 200 DPI",
    hint: "Баланс размера и качества: обычно в 1.5–3 раза меньше.",
  },
  high: {
    dpi: 300,
    quality: 0.85,
    // «Высокое качество — 300 DPI (небольшое сжатие)»
    label: "Высокое качество — 300 DPI",
    hint: "Минимальное сжатие, подходит для печати. Страницы станут изображениями.",
  },
};

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "—";
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
  return `${Math.round(bytes / 1024)} КБ`;
}

export function CompressDialog() {
  const [open, setOpen] = useState(false);
  const [level, setLevel] = useState<CompressLevel>("strong");
  const [mode, setMode] = useState<CompressMode>("color");
  const [busy] = useState(false);

  const pdfFile = usePdfEditorStore((s) => s.pdfFile);
  const totalPages = usePdfEditorStore((s) => s.totalPages);

  // Меню «Сжать PDF (DPI) — 150/200/300» → открыть диалог с нужным пресетом
  useEffect(() => {
    const onCompress = (e: Event) => {
      const dpi = (e as CustomEvent).detail?.dpi || 150;
      setLevel(dpi <= 100 ? "max" : dpi >= 300 ? "high" : dpi >= 200 ? "medium" : "strong");
      setOpen(true);
    };
    window.addEventListener("pdf-compress", onCompress);
    return () => window.removeEventListener("pdf-compress", onCompress);
  }, []);

  const handleRun = useCallback(() => {
    const preset = LEVELS[level];
    setOpen(false);
    window.dispatchEvent(
      new CustomEvent("pdf-compress-run", {
        detail: { dpi: preset.dpi, quality: preset.quality, mode },
      }),
    );
  }, [level, mode]);

  const preset = LEVELS[level];
  const originalSize = pdfFile?.byteLength ?? 0;
  // Грубая оценка результата: DPI² и качество JPEG дают кратный эффект на сканах
  const estimate =
    originalSize > 0 && level === "max"
      ? t("обычно в 6–12 раз меньше")
      : level === "strong"
        ? t("обычно в 2–5 раз меньше")
        : level === "medium"
          ? t("обычно в 1.5–3 раза меньше")
          : t("небольшое уменьшение");

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!busy) setOpen(o); }}>
      <DialogContent className="sm:max-w-lg" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <Gauge className="h-4 w-4 text-emerald-600" />
            {t("Сжать PDF")}
          </DialogTitle>
          <DialogDescription asChild>
            <div className="space-y-1.5">
              <p>
                {t("Страницы будут преобразованы в изображения (как в FineReader). Все правки — подписи, текст, ластик — сохранятся.")}
              </p>
              {originalSize > 0 && (
                <p className="text-[11px] font-medium text-slate-500">
                  {t("Размер документа")}: {formatBytes(originalSize)} · {totalPages} {t("стр.")} · {t("результат")}: {estimate}
                </p>
              )}
            </div>
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label className="text-xs text-slate-600">{t("Уровень сжатия")}</Label>
            <Select value={level} onValueChange={(v) => setLevel(v as CompressLevel)}>
              <SelectTrigger className="h-9 text-sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(Object.keys(LEVELS) as CompressLevel[]).map((k) => (
                  <SelectItem key={k} value={k}>
                    {t(LEVELS[k].label)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-[11px] leading-snug text-slate-500">{t(preset.hint)}</p>
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs text-slate-600">{t("Цвет страниц")}</Label>
            <Select value={mode} onValueChange={(v) => setMode(v as CompressMode)}>
              <SelectTrigger className="h-9 text-sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="color">{t("Цветной")}</SelectItem>
                <SelectItem value="gray">{t("Оттенки серого")}</SelectItem>
                <SelectItem value="bw">{t("Чёрно-белый")}</SelectItem>
              </SelectContent>
            </Select>
            <p className="text-[11px] leading-snug text-slate-500">
              {mode === "color"
                ? t("Цветной — без изменений, подходит для документов с картинками.")
                : mode === "gray"
                  ? t("Оттенки серого — дополнительно уменьшает файл для текстовых сканов.")
                  : t("Чёрно-белый — максимальная экономия для сканов текста (подписи и цветные пометки останутся цветными).")}
            </p>
          </div>

          <div className="flex items-start gap-2 rounded-lg border border-slate-200/80 bg-slate-50 px-3 py-2">
            <FileDown className="h-3.5 w-3.5 mt-0.5 text-emerald-600 shrink-0" />
            <p className="text-[11px] leading-snug text-slate-500">
              {t("Совет: если документ текстовый (без сканов), обычное сохранение уже даёт маленький файл — сжатие может его даже увеличить.")}
            </p>
          </div>
        </div>

        <DialogFooter className="gap-2 sm:gap-0">
          <Button variant="outline" size="sm" onClick={() => setOpen(false)} disabled={busy}>
            {t("Отмена")}
          </Button>
          <Button
            size="sm"
            onClick={handleRun}
            disabled={busy}
            className="bg-emerald-600 hover:bg-emerald-700 text-white gap-1.5"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Gauge className="h-3.5 w-3.5" />}
            {t("Сжать и выбрать место")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
