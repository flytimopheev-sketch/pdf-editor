import type { Metadata } from "next";
import "./globals.css";
import { Toaster } from "@/components/ui/toaster";

/**
 * П.35 ROADMAP: UI-шрифт — системный стек (см. --font-sans в globals.css).
 *
 * Ранее: next/font/google (Geist) — тянул шрифт из сети при сборке, причём
 * только с латиницей, и русский текст рисовался системным serif-фолбэком
 * (та самая «Times-подобная» проблема). Теперь сборка автономна
 * (офлайн-требование РЕД ОС), а стек подбирает современный sans системы:
 * Inter на Linux с установленным Inter, Segoe UI в Windows и т.д.
 */

export const metadata: Metadata = {
  title: "Редактор PDF",
  description:
    "Профессиональный редактор PDF: слои изменений с отменой действий, текст и подписи, поворот и обрезка, сжатие, преобразование изображений JPEG и PNG в PDF. Работает офлайн.",
  authors: [{ name: "Редактор PDF" }],
  icons: {
    icon: [
      { url: "/icon-32.png", sizes: "32x32", type: "image/png" },
      { url: "/icon-64.png", sizes: "64x64", type: "image/png" },
      { url: "/icon-128.png", sizes: "128x128", type: "image/png" },
      { url: "/app-icon.png", sizes: "512x512", type: "image/png" },
    ],
  },
};

/** Применяет сохранённые тему и язык до гидрации — без мигания */
const themeInitScript = `
(function(){
  try {
    var t = localStorage.getItem("pdf-editor-theme");
    if (t) {
      var classes = document.documentElement.classList;
      if (t === "dark") { classes.add("dark"); }
      else if (t !== "light") { classes.add("theme-" + t); }
    }
    var lang = localStorage.getItem("pdf-editor-lang");
    if (lang) { document.documentElement.lang = lang; }
  } catch (e) {}
})();
`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ru" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>
      <body className="font-sans antialiased bg-background text-foreground">
        {children}
        <Toaster />
      </body>
    </html>
  );
}
