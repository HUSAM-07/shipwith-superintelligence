// Server tests run inside workerd (Miniflare) with the dev wrangler env: real D1, R2 and Durable
// Object storage, isolated per test file. Migrations are applied in test/setup.ts; outbound calls
// to vendors go through test/fakeFetch.ts, never the network.
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { generateKeyPairSync } from "node:crypto";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const migrations = await readD1Migrations(fileURLToPath(new URL("./migrations", import.meta.url)));
// A throwaway GitHub App key per run: the pipeline tests mint real app JWTs against the faked API.
const appKey = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();

export default defineConfig({
  plugins: [
    cloudflareTest({
      main: "./src/index.ts",
      wrangler: { configPath: "./wrangler.jsonc", environment: "dev" },
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: migrations,
          // Test-only secrets (the dev env reads these from .dev.vars, which CI doesn't have).
          ENCRYPTION_KEY: "test-encryption-key-0123456789abcdef",
          INTERNAL_SECRET: "test-internal-secret",
          GITHUB_APP_ID: "4242",
          GITHUB_APP_SLUG: "shipwith-test",
          GITHUB_APP_PRIVATE_KEY: appKey,
          GITHUB_API_BASE: "https://github.test",
          GITHUB_WEBHOOK_SECRET: "test-webhook-secret",
          OPENROUTER_BASE_URL: "https://openrouter.test/api/v1",
          ANTHROPIC_API_BASE: "https://anthropic.test",
          OPENAI_API_BASE: "https://openai.test/v1",
          XAI_API_BASE: "https://xai.test/v1",
          SLACK_API_URL: "https://slack.test/api",
        },
      },
    }),
  ],
  test: {
    include: ["test/**/*.test.ts"],
    setupFiles: ["./test/setup.ts"],
  },
});
