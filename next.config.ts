import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  typescript: {
    ignoreBuildErrors: true,
  },
  reactStrictMode: false,
  turbopack: {},
  // Production-сборка без браузерных sourcemap'ов (меньше размер пакета).
  // Серверные карты в standalone всё равно вычищаются на этапе build.
  productionBrowserSourceMaps: false,
};

export default nextConfig;
