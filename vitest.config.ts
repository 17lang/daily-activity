import { defineConfig } from "vitest/config";
import { resolve } from "node:path";

export default defineConfig({
  resolve: {
    alias: {
      obsidian: resolve(import.meta.dirname, "tests/obsidian-stub.ts"),
    },
  },
  test: {
    environment: "node",
  },
});
