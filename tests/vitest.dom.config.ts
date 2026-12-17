import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "jsdom",
    include: ["apps/web/src/**/*.dom.harness.tsx"],
    setupFiles: [path.resolve(import.meta.dirname, "dom.setup.ts")],
    testTimeout: 30_000,
  },
});
