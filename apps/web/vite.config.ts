import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build as viteBuild, defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { VitePWA } from "vite-plugin-pwa";
import { brand, brandTitle } from "./src/brand";

const { icons, related_applications } = JSON.parse(readFileSync(new URL("./public/manifest-ar.webmanifest", import.meta.url), "utf8"));

// Workbox imports classic scripts. Bundle the worker and its shared queue
// contracts independently so no React or window-only code runs in the worker.
function syncWorker(): Plugin {
  return {
    name: "rom-sync-worker",
    apply: "build",
    async generateBundle() {
      const result = await viteBuild({
        configFile: false, publicDir: false, logLevel: "error",
        build: {
          write: false,
          lib: { entry: fileURLToPath(new URL("./src/sync-worker.ts", import.meta.url)),
            name: "RomSyncWorker", formats: ["iife"] },
        },
      });
      const output = Array.isArray(result) ? result[0] : result;
      if (!output || !("output" in output)) throw new Error("Missing service worker bundle");
      const chunk = output.output.find(item => item.type === "chunk");
      if (chunk?.type !== "chunk") throw new Error("Missing service worker code");
      this.emitFile({ type: "asset", fileName: "rom-sync.js", source: chunk.code });
    },
  };
}

export default defineConfig({
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          // Keep stable framework code cached across application releases.
          if (/\/node_modules\/dexie\//.test(id)) return "offline-db-runtime";
          if (/\/node_modules\/(react|react-dom|scheduler)\//.test(id)) return "react-runtime";
          if (/\/node_modules\/(i18next|react-i18next|@tanstack)\//.test(id)) return "translation-query";
        },
      },
    },
  },
  plugins: [
    react(),
    tailwindcss(),
    syncWorker(),
    VitePWA({
      registerType: "prompt",
      // app-updates.ts owns activation and reload, including changes from other tabs.
      injectRegister: false,
      includeAssets: ["manifest-ar.webmanifest", "al-malqa.jpg", "al-malqa.webp", "rom-192.webp"],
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
        clientsClaim: true,
        importScripts: ["branch-photos.js", "rom-sync.js"],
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
