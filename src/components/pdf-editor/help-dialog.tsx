"use client";

/**
 * Инструкция «как пользоваться» (запрос пользователя v2.1.0, п.7):
 * разделы Справки — базовые сценарии работы с редактором.
 */

import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  FolderOpen, Type, Pen, BoxSelect, FileStack, BookOpen,
} from "lucide-react";
import { t, useLang } from "@/lib/i18n";

const SECTIONS: Array<{
  icon: React.ReactNode;
  title: string;
  items: string[];
}> = [
  {
    icon: <FolderOpen className="h-4 w-4" />,
    title: "Открытие и вкладки",
    items: [
      "Меню «Файл → Открыть…» (Ctrl+O) или кнопка на панели — документ откроется в своей вкладке.",
      "Можно открыть несколько документов: между ними удобно переходить по вкладкам или сочетанием Ctrl+Tab.",
      "JPEG и PNG превращаются в PDF автоматически — просто выберите изображения в диалоге открытия.",
      "Недавние документы — «Файл → Открыть недавние».",
      "Перетащите PDF в окно программы — он откроется в новой вкладке.",
    ],
  },
  {
    icon: <Type className="h-4 w-4" />,
    title: "Текст и заметки",
    items: [
      "Инструмент «Текст» (T): щёлкните по странице и введите текст; шрифт, цвет и размер — на панели сверху.",
      "«Заметка» (N) добавляет цветной стикер — перетаскивайте его мышью.",
      "Чтобы изменить или удалить текст: щёлкните по нему и правьте, Delete — удалить.",
    ],
  },
  {
    icon: <Pen className="h-4 w-4" />,
    title: "Перо, ластик и фрагменты",
    items: [
      "«Перо» (P) рисует от руки, «Ластик» (E) стирает нарисованное и маскирует фон цветом бумаги.",
      "«Выделить фрагмент» (S) вырезает область: Ctrl+C — копировать, V — вставить в любую вкладку или страницу.",
      "Все действия собираются в слои истории: Ctrl+Z отменяет, Ctrl+Y возвращает; панель «История» показывает список слоёв.",
    ],
  },
  {
    icon: <BoxSelect className="h-4 w-4" />,
    title: "Страницы",
    items: [
      "Панель миниатюр слева: поворот ±90°, дублирование, удаление и перетаскивание страниц.",
      "Выделите несколько страниц (или «Выделить все») — станет доступно удаление и извлечение диапазона.",
      "Поворот, яркость/контраст, «Оттенки серого» и «Чёрно-белый режим» — в меню «Инструменты» и «⋯» на панели.",
    ],
  },
  {
    icon: <FileStack className="h-4 w-4" />,
    title: "Сохранение, печать и экспорт",
    items: [
      "«Сохранить» (Ctrl+S) всегда спрашивает имя и место — слои изменений вшиваются в итоговый PDF.",
      "Меню «Файл → Экспорт»: Word, Excel, изображения PNG/JPG (ZIP), сжатый PDF (150/200/300 DPI).",
      "«Печать» (Ctrl+P) открывает предпросмотр всех страниц перед отправкой на принтер.",
      "«Поделиться»: скопировать путь к файлу, показать файл в папке или написать письмо.",
    ],
  },
];

/** Управляемое окно инструкции (open из page.tsx, событие pdf-help-dialog) */
export function HelpDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  useLang();
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-2xl" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <BookOpen className="h-4 w-4 text-emerald-600" />
            {t("Инструкция как пользоваться")}
          </DialogTitle>
          <DialogDescription className="sr-only">
            {t("Краткое руководство по работе с редактором PDF")}
          </DialogDescription>
        </DialogHeader>
        <div className="max-h-[62vh] overflow-y-auto pr-1 space-y-4 ed-fade-in">
          {SECTIONS.map((s) => (
            <section key={s.title} className="rounded-xl border border-slate-200/70 overflow-hidden">
              <p className="flex items-center gap-2 px-3 py-2 bg-slate-50 text-xs font-bold text-slate-700">
                <span className="text-emerald-600">{s.icon}</span>
                {t(s.title)}
              </p>
              <ul className="px-3 py-2 space-y-1.5 list-none">
                {s.items.map((item) => (
                  <li key={item} className="text-xs text-slate-600 leading-relaxed flex gap-2">
                    <span className="text-emerald-400 mt-[3px] shrink-0">•</span>
                    <span>{t(item)}</span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
          <p className="text-[11px] text-slate-400 px-1">
            {t("Подсказка: полный список сочетаний клавиш — «Настройка → Настройки → Горячие клавиши», быстрые команды — Ctrl+K.")}
          </p>
        </div>
      </DialogContent>
    </Dialog>
  );
}
