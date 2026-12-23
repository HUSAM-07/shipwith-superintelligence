import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin, type Rollup } from "vite";

/** Phosphor ships each icon in six weights; components/icons.tsx never draws these two. */
function dropUnusedIconWeights(): Plugin {
  return {
    name: "shipwith-icon-weights",
    apply: "build",
    transform(code, id) {
      if (!/@phosphor-icons\/react\/dist\/defs\/\w+\.es\.js$/.test(id)) return;
      let dropped = 0;
      const out = code.replace(/\n {2}\[\n {4}"(?:thin|light)",[\s\S]*?\n {2}\],?/g, () => (dropped++, ""));
      if (dropped !== 2) this.error(`${id}: expected the thin and light weights, found ${dropped}. Phosphor's files changed shape: update this plugin.`);
      return { code: out, map: null };
    },
  };
}

/** What opening the app offline needs: the entry, the app shell and one agent's chat, with everything they import, and the main font. */
function shellAssets(bundle: Rollup.OutputBundle): string[] {
  const files = new Set<string>();
  const add = (name: string) => {
    const chunk = bundle[name];
    if (files.has(name) || chunk?.type !== "chunk") return;
    files.add(name);
    chunk.viteMetadata?.importedCss.forEach((f) => files.add(f));
    chunk.imports.forEach(add);
  };
  for (const c of Object.values(bundle)) if (c.type === "chunk" && (c.isEntry || c.facadeModuleId?.endsWith("/src/pages/AppShell.tsx"))) add(c.fileName);
  for (const f of Object.keys(bundle)) if (/HankenGrotesk-latin-normal.*\.woff2$/.test(f)) files.add(f);
  return [...files].map((f) => `/${f}`).sort();
}

/**
 * Emits /sw.js from ./sw.js with the app shell to precache; the rest is cached when first used. The
 * version is a hash of the page and every (content-hashed) file name, so every deploy that changes anything installs a
 * fresh cache and drops the old one.
 */
function serviceWorker(): Plugin {
  return {
    name: "shipwith-service-worker",
    apply: "build",
    enforce: "post",
    generateBundle(_, bundle) {
      const assets = Object.keys(bundle)
        .filter((f) => f.startsWith("assets/"))
        .map((f) => `/${f}`)
        .sort();
      const precache = ["/", "/manifest.webmanifest", "/favicon.svg", "/brand/shipwith-icon-192.png", ...shellAssets(bundle)];
      const page = bundle["index.html"];
      const html = page?.type === "asset" ? String(page.source) : "";
      const version = createHash("sha256").update(html).update(assets.join("\n")).digest("hex").slice(0, 12);
      const source = readFileSync(new URL("./sw.js", import.meta.url), "utf8")
        .replace("__VERSION__", version)
        .replace("__PRECACHE__", JSON.stringify(precache));
      this.emitFile({ type: "asset", fileName: "sw.js", source });
    },
  };
}

// The built SPA is served by the app server Worker as static assets.
export default defineConfig({
  plugins: [react(), tailwindcss(), dropUnusedIconWeights(), serviceWorker()],
  // "@/…" is src/, the alias shadcn and the registries' components import through.
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  build: { outDir: "../server/public", emptyOutDir: true },
  server: {
    port: 5173,
    proxy: {
      "/api": { target: "http://127.0.0.1:8787", ws: true, changeOrigin: true },
      "/hooks": "http://127.0.0.1:8787",
      "/download": "http://127.0.0.1:8787",
    },
  },
});
