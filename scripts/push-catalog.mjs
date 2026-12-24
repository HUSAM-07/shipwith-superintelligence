#!/usr/bin/env node
// Publishes the model catalog to R2 (catalog/v1.json), where the server picks it up within ten
// minutes when it's newer than its copy (apps/server/src/connections/catalog.ts). Edit
// apps/server/src/connections/catalog.json, then run this; production is never edited by hand.
// The server validates the copy again before using it, so a bad upload only gets ignored.
//
//   node scripts/push-catalog.mjs              # checks it, stamps updatedAt, uploads to production
//   node scripts/push-catalog.mjs --env dev    # the dev bucket
//   node scripts/push-catalog.mjs --check      # only checks it
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const envIdx = args.indexOf("--env");
const dev = envIdx >= 0 && args[envIdx + 1] === "dev";
const src = new URL("../apps/server/src/connections/catalog.json", import.meta.url);
const catalog = JSON.parse(readFileSync(src, "utf8"));

// The shape the server accepts (runtime/catalog.ts validateCatalog), checked here so a typo fails before upload.
const problems = [];
const TIERS = ["frontier", "strong", "fast"];
if (catalog.version !== 1) problems.push("version must be 1");
if (!Number.isFinite(Date.parse(catalog.updatedAt))) problems.push("updatedAt must be an ISO date");
for (const [driver, d] of Object.entries(catalog.drivers ?? {})) {
  if (!Array.isArray(d.models)) problems.push(`${driver}: models must be a list`);
  for (const m of d.models ?? []) {
    if (typeof m.id !== "string" || !m.id || m.id === "default") problems.push(`${driver}: a model needs a real id`);
    if (m.tier !== undefined && !TIERS.includes(m.tier)) problems.push(`${driver}/${m.id}: tier must be one of ${TIERS.join(", ")}`);
    if (m.profile !== undefined && !(m.profile in (catalog.profiles ?? {}))) problems.push(`${driver}/${m.id}: unknown profile ${m.profile}`);
  }
}
if (problems.length) {
  console.error(`catalog.json has problems:\n  ${problems.join("\n  ")}`);
  process.exit(1);
}
const models = Object.values(catalog.drivers).reduce((n, d) => n + d.models.length, 0);
console.log(`catalog.json is valid: ${Object.keys(catalog.drivers).length} drivers, ${models} models.`);
if (args.includes("--check")) process.exit(0);

// Newer wins on the server, so the upload carries the time it was published.
const out = { ...catalog, updatedAt: new Date().toISOString() };
const file = join(mkdtempSync(join(tmpdir(), "shipwith-catalog-")), "v1.json");
writeFileSync(file, JSON.stringify(out));
const bucket = dev ? "shipwith-files-dev" : "shipwith-files";
execFileSync("npx", ["wrangler", "r2", "object", "put", `${bucket}/catalog/v1.json`, "--file", file, "--content-type", "application/json", "--remote", ...(dev ? ["--env", "dev"] : [])], { cwd: new URL("../apps/server/", import.meta.url), stdio: "inherit" });
console.log(`Published to ${bucket}/catalog/v1.json (updatedAt ${out.updatedAt}).`);
