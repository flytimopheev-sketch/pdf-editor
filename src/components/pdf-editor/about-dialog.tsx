"use client";

/**
 * «О программе» (запрос пользователя v2.1.0, п.5/7): окно из меню
 * «Справка → О программе» и события pdf-about-dialog.
 * Содержимое перенесено из поповера шапки без изменений.
 */

import { useEffect, useState } from "react";
import { Mail, Github } from "lucide-react";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { t, useLang } from "@/lib/i18n";
import appPackage from "../../../package.json";

export function AboutDialog() {
  useLang();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener("pdf-about-dialog", onOpen);
    return () => window.removeEventListener("pdf-about-dialog", onOpen);
  }, []);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-w-sm p-0 overflow-hidden gap-0" aria-describedby={undefined}>
        <DialogHeader className="sr-only">
          <DialogTitle>{t("О программе")}</DialogTitle>
          <DialogDescription>{t("Редактор PDF")}</DialogDescription>
        </DialogHeader>
        {/* Banner */}
        <div className="relative h-24 bg-gradient-to-br from-emerald-500 via-teal-500 to-teal-600">
          <div
            className="absolute inset-0 opacity-[0.18]"
            style={{
              backgroundImage: "radial-gradient(circle at 1px 1px, white 1px, transparent 0)",
              backgroundSize: "16px 16px",
            }}
          />
          <div className="absolute -right-8 -top-10 h-32 w-32 rounded-full bg-white/10 blur-xl" />
          <div className="absolute -bottom-6 left-4">
            <div className="h-16 w-16 rounded-2xl overflow-hidden ring-4 ring-white shadow-xl">
              <img src="/logo-new2.png" alt="Редактор PDF" className="h-full w-full object-cover scale-[1.14]" />
            </div>
          </div>
          <div className="absolute right-4 top-4 text-right text-white">
            <p className="text-[9px] uppercase tracking-[0.2em] opacity-80 font-semibold">{t("Версия")}</p>
            <p className="text-xl font-bold leading-none drop-shadow-sm">{appPackage.version}</p>
          </div>
        </div>
        {/* Body */}
        <div className="px-4 pb-4 pt-8 space-y-3">
          <div>
            <p className="text-base font-bold text-slate-800 tracking-tight">{t("Редактор PDF")}</p>
            <p className="text-[11px] font-semibold text-emerald-600">
              {t("Профессиональный редактор документов")}
            </p>
          </div>
          <p className="text-[11px] text-slate-500 leading-relaxed">
            {t("Всё для работы с PDF в одном окне: слои изменений с мгновенной отменой, текст и подписи, фрагменты между документами, сжатие и экспорт — а ещё изображения JPEG и PNG превращаются в PDF в один клик.")}
          </p>
          {/* Контакт разработчика */}
          <a
            href="mailto:flytimopheev@gmail.com"
            className="flex items-center gap-2 bg-slate-50 border border-slate-100 rounded-lg px-2.5 py-2 hover:bg-emerald-50 hover:border-emerald-200/70 transition-colors group"
          >
            <span className="h-6 w-6 rounded-md bg-emerald-100 text-emerald-600 flex items-center justify-center shrink-0 group-hover:bg-emerald-200 transition-colors">
              <Mail className="h-3.5 w-3.5" />
            </span>
            <span className="min-w-0">
              <span className="block text-[9px] uppercase tracking-wider text-slate-500 font-semibold">{t("Обратная связь · разработчик")}</span>
              <span className="block text-xs font-medium text-slate-700 truncate">flytimopheev@gmail.com</span>
            </span>
          </a>
          {/* v2.1.1: ссылка на репозиторий */}
          <a
            href="https://github.com/flytimopheev-sketch/pdf-editor"
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-2 bg-slate-50 border border-slate-100 rounded-lg px-2.5 py-2 hover:bg-slate-100 hover:border-slate-200 transition-colors group"
          >
            <span className="h-6 w-6 rounded-md bg-slate-200/70 text-slate-700 flex items-center justify-center shrink-0 group-hover:bg-slate-300/70 transition-colors">
              <Github className="h-3.5 w-3.5" />
            </span>
            <span className="min-w-0">
              <span className="block text-[9px] uppercase tracking-wider text-slate-500 font-semibold">{t("Исходный код · GitHub")}</span>
              <span className="block text-xs font-medium text-slate-700 truncate">github.com/flytimopheev-sketch/pdf-editor</span>
            </span>
          </a>
          <div className="grid grid-cols-2 gap-1.5">
            {/* v2.1.1: сетка возможностей обновлена под текущий функционал */}
            {[
              { dot: "bg-emerald-400", label: t("Слои и история правок") },
              { dot: "bg-violet-400", label: t("Вкладки документов (до 8)") },
              { dot: "bg-sky-400", label: t("Текст, заметки, подписи") },
              { dot: "bg-amber-400", label: t("JPEG / PNG → PDF") },
              { dot: "bg-teal-400", label: t("OCR и поиск по тексту") },
              { dot: "bg-rose-400", label: t("Сжатие и экспорт Word / Excel") },
              { dot: "bg-indigo-400", label: t("Тёмная и цветовые темы") },
              { dot: "bg-fuchsia-400", label: t("Горячие клавиши на все инструменты") },
            ].map((f) => (
              <div
                key={f.label}
                className="flex items-center gap-1.5 bg-slate-50 border border-slate-100 rounded-lg px-2 py-1.5"
              >
                <span className={`h-1.5 w-1.5 rounded-full ${f.dot} shrink-0`} />
                <span className="text-[10px] font-medium text-slate-600 truncate">{f.label}</span>
              </div>
            ))}
          </div>
          <div className="flex items-center justify-between border-t border-slate-100 pt-2.5">
            <p className="text-[10px] text-slate-500">{t("Для РЕД ОС (x86_64)")} · {new Date().getFullYear()}</p>
            <div className="flex items-center gap-1.5">
              <span className="text-[10px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200/60 px-2 py-0.5 rounded-full">
                {t("Лицензия MIT")}
              </span>
              <span className="text-[10px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200/60 px-2 py-0.5 rounded-full">
                {t("Офлайн")}
              </span>
            </div>
          </div>
        </div>
        <div className="px-4 pb-3">
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="w-full py-2 rounded-lg bg-slate-100 hover:bg-slate-200 text-xs font-medium text-slate-600 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500"
          >
            {t("Закрыть")}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
