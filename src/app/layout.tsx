import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import { Toaster } from "@/components/ui/toaster";

// П.35 ROADMAP: современный UI-шрифт. Geist — геометрический sans
// (близок к Inter), самодостаточно хостится внутри сборки (офлайн-требование
// РЕД ОС — внешние CDN не используются). Добавлена кириллица: ранее шрифт
// подключался только с латиницей и русский текст рисовался системным serif.
const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin", "cyrillic"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin", "cyrillic"],
});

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
      <body
        className={`${geistSans.variable} ${geistMono.variable} font-sans antialiased bg-background text-foreground`}
      >
        {children}
        <Toaster />
      </body>
    </html>
  );
}
