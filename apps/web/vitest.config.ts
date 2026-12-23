// Two projects on the app's own Vite config: `unit` runs *.test.ts (logic modules) in Node;
// `browser` renders components in real Chromium (Playwright) for *.browser.test.tsx. Both reach
// the server only through test/fakeApi.ts.
import { playwright } from "@vitest/browser-playwright";
import { defineConfig, mergeConfig } from "vitest/config";
import viteConfig from "./vite.config.ts";

// A Chromium that's already on the machine (cloud sessions, images without this Playwright's own build).
const executablePath = process.env.CHROMIUM_PATH;

export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      projects: [
        { extends: true, test: { name: "unit", include: ["src/**/*.test.ts"], environment: "node" } },
        {
          extends: true,
          test: {
            name: "browser",
            include: ["src/**/*.browser.test.tsx"],
            browser: { enabled: true, headless: true, provider: playwright(executablePath ? { launchOptions: { executablePath } } : {}), instances: [{ browser: "chromium" }] },
          },
        },
      ],
    },
  }),
);
