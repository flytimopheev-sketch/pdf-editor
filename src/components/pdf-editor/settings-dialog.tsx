"use client";

/**
 * Окно «Настройки» (запрос пользователя v2.1.0, п.5):
 * Тема оформления · Язык · Горячие клавиши. Открывается из меню
 * «Настройка → Настройки…» и события pdf-settings-dialog.
 */

import { useEffect, useState } from "react";
import { Check, Keyboard, Languages, Palette, Settings } from "lucide-react";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { t, useLang, setLang, getLang } from "@/lib/i18n";
import { THEMES, applyTheme, getCurrentTheme } from "@/lib/themes";

export function SettingsDialog() {
  useLang();
  const [open, setOpen] = useState(false);
  const [theme, setTheme] = useState<string>("light");
  const [lang, setLangUi] = useState<string>("ru");

  useEffect(() => {
    const onOpen = () => {
      setTheme(getCurrentTheme());
      setLangUi(getLang());
      setOpen(true);
    };
    window.addEventListener("pdf-settings-dialog", onOpen);
    return () => window.removeEventListener("pdf-settings-dialog", onOpen);
  }, []);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-w-md" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Settings className="h-4 w-4 text-violet-500" />
            {t("Настройки")}
          </DialogTitle>
          <DialogDescription className="sr-only">
            {t("Тема, язык интерфейса и горячие клавиши")}
          </DialogDescription>
        </DialogHeader>

        {/* Тема */}
        <section aria-label={t("Тема оформления")}>
          <p className="flex items-center gap-1.5 text-xs font-semibold text-slate-500 mb-2">
            <Palette className="h-3.5 w-3.5" /> {t("Тема оформления")}
          </p>
          <div className="grid grid-cols-3 gap-1.5">
            {THEMES.map((th) => (
              <button
                key={th.id}
                type="button"
                onClick={() => {
                  applyTheme(th.id);
                  setTheme(th.id);
                }}
                className={[
                  "flex flex-col items-center gap-1.5 px-2 py-2.5 rounded-lg border text-xs transition-colors",
                  theme === th.id
                    ? "border-violet-400 bg-violet-50 text-violet-700 font-semibold"
                    : "border-slate-200 text-slate-600 hover:bg-slate-50",
                ].join(" ")}
                aria-pressed={theme === th.id}
              >
                <span
                  className="h-4 w-4 rounded-full ring-1 ring-black/10"
                  style={{ backgroundColor: th.dot }}
                />
                <span className="flex items-center gap-1">
                  {th.name}
                  {theme === th.id && <Check className="h-3 w-3" />}
                </span>
              </button>
            ))}
          </div>
        </section>

        {/* Язык */}
        <section aria-label={t("Язык")}>
          <p className="flex items-center gap-1.5 text-xs font-semibold text-slate-500 mb-2">
            <Languages className="h-3.5 w-3.5" /> {t("Язык")}
          </p>
          <div className="grid grid-cols-2 gap-1.5">
            {(["ru", "en"] as const).map((lng) => (
              <button
                key={lng}
                type="button"
                onClick={() => {
                  setLang(lng);
                  setLangUi(lng);
                }}
                className={[
                  "flex items-center justify-center gap-1.5 px-2 py-2 rounded-lg border text-xs transition-colors",
                  lang === lng
                    ? "border-violet-400 bg-violet-50 text-violet-700 font-semibold"
                    : "border-slate-200 text-slate-600 hover:bg-slate-50",
                ].join(" ")}
                aria-pressed={lang === lng}
              >
                {lng === "ru" ? "Русский" : "English"}
                {lang === lng && <Check className="h-3 w-3" />}
              </button>
            ))}
          </div>
        </section>

        {/* Горячие клавиши */}
        <section aria-label={t("Горячие клавиши")}>
          <button
            type="button"
            onClick={() => window.dispatchEvent(new CustomEvent("pdf-shortcuts-dialog"))}
            className="w-full flex items-center gap-2 px-3 py-2.5 rounded-lg border border-slate-200 text-xs text-slate-600 hover:bg-slate-50 transition-colors"
          >
            <Keyboard className="h-4 w-4 text-slate-400" />
            <span className="flex-1 text-left">{t("Горячие клавиши")}</span>
            <span className="text-[10px] text-slate-400">{t("Открыть список")} →</span>
          </button>
        </section>
      </DialogContent>
    </Dialog>
  );
}
