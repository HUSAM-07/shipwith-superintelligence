import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadEnvCache, sameVars, saveEnvCache, shellVars } from "../src/env-cache";

const file = () => join(mkdtempSync(join(tmpdir(), "env-")), "env.json");

describe("the login shell's last answer", () => {
  it("comes back on top of this process's environment, without anything else it held", () => {
    const f = file();
    saveEnvCache(f, { PATH: "/opt/bin:/bin", LANG: "en_GB.UTF-8", ANTHROPIC_API_KEY: "secret" }, () => true);
    expect(loadEnvCache(f, { PATH: "/bin", HOME: "/me" }, () => true)).toEqual({ PATH: "/opt/bin:/bin", LANG: "en_GB.UTF-8", HOME: "/me" });
  });

  it("isn't used once a folder that was on PATH has gone", () => {
    const f = file();
    saveEnvCache(f, { PATH: "/opt/node20:/never:/bin" }, (p) => p !== "/never");
    expect(loadEnvCache(f, {}, (p) => p !== "/never")).not.toBeNull();
    expect(loadEnvCache(f, {}, (p) => p === "/bin")).toBeNull();
  });

  it("is nothing when missing or unreadable", () => {
    const f = file();
    expect(loadEnvCache(f, {})).toBeNull();
    writeFileSync(f, "{");
    expect(loadEnvCache(f, {})).toBeNull();
  });

  it("tells a changed PATH from an unrelated change", () => {
    expect(sameVars(shellVars({ PATH: "/a", FOO: "1" }), shellVars({ PATH: "/a", FOO: "2" }))).toBe(true);
    expect(sameVars(shellVars({ PATH: "/a" }), shellVars({ PATH: "/b" }))).toBe(false);
  });
});
