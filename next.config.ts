import type { NextConfig } from "next";

/**
 * Два режима сборки (ROADMAP п. 19 — статический экспорт для Electron):
 *
 *  - NEXT_EXPORT=1  → output: "export" (статический сайт в out/).
 *    Настольное приложение Electron больше не запускает Node-сервер:
 *    index.html + _next раздаются через собственный app://-протокол,
 *    а OCR уходит в main-процесс по IPC (мимо HTTP).
 *
 *  - по умолчанию   → output: "standalone" (веб-версия для разработки,
 *    bun run dev, API-маршрут /api/ocr работает как прокси к OCR-сервису).
 */
const isStaticExport = process.env.NEXT_EXPORT === "1";

const nextConfig: NextConfig = {
  output: isStaticExport ? "export" : "standalone",
  reactStrictMode: false,
  turbopack: {},
  // Production-сборка без браузерных sourcemap'ов (меньше размер пакета).
  // Серверные карты в standalone всё равно вычищаются на этапе build.
  productionBrowserSourceMaps: false,
  // В экспорте изображения отдаются как статические файлы public/
  ...(isStaticExport ? { images: { unoptimized: true } } : {}),
};

export default nextConfig;
