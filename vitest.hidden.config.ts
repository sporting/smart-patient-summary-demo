import { defineConfig } from "vitest/config";
import { resolve } from "node:path";
export default defineConfig({
  root: resolve(__dirname, "../.."),
  server: { fs: { allow: [resolve(__dirname, "../..")] } },
  resolve: { alias: { vitest: resolve(__dirname, "node_modules/vitest") } },
  test: { environment: "jsdom", globals: true, include: ["benchmarks/hidden_acceptance/*.test.ts"] },
});
