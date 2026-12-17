import { readFileSync } from "node:fs";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { VitePWA } from "vite-plugin-pwa";
import { brand, brandTitle } from "./src/brand";

const { icons, related_applications } = JSON.parse(readFileSync(new URL("./public/manifest-ar.webmanifest", import.meta.url), "utf8"));

export default defineConfig({
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          // Keep stable framework code cached across application releases.
          if (/\/node_modules\/(react|react-dom|scheduler)\//.test(id)) return "react-runtime";
          if (/\/node_modules\/(i18next|react-i18next|@tanstack)\//.test(id)) return "translation-query";
        },
      },
    },
  },
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: "prompt",
      // app-updates.ts owns activation and reload, including changes from other tabs.
      injectRegister: false,
      includeAssets: ["manifest-ar.webmanifest", "al-malqa.jpg"],
      manifest: {
        id: "/",
        name: brandTitle("en"),
        short_name: brand.englishShortName,
        description: brand.arabicName,
        lang: "en",
        dir: "ltr",
        start_url: "/",
        scope: "/",
        display: "standalone",
        background_color: "#F7FAF8",
        theme_color: "#087E63",
        icons,
        related_applications,
      },
      workbox: {
        navigateFallback: "/index.html",
        runtimeCaching: [],
        globPatterns: ["**/*.{js,css,html,svg,png,woff2}"],
      },
    }),
  ],
  server: {
    proxy: {
      "/api": {
        target: process.env.API_DEV_TARGET ?? "http://localhost:4000",
        changeOrigin: true,
      },
    },
  },
});
