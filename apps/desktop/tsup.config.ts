import { defineConfig } from "tsup";

// Main and preload as CommonJS. Everything but `electron` is bundled: the packaged app ships no
// node_modules, and a sandboxed preload must be a single file.
export default defineConfig({
  entry: { main: "src/main.ts", preload: "src/preload.ts", "quick-preload": "src/quick-preload.ts" },
  format: ["cjs"],
  platform: "node",
  target: "node22",
  outExtension: () => ({ js: ".cjs" }),
  // noExternal wins over external in tsup, so the pattern itself leaves `electron` out.
  noExternal: [/^(?!electron$)/],
  external: ["electron"],
  clean: true,
  splitting: false,
});
