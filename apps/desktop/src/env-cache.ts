// What the login shell said last time. Reading it takes from a moment to five seconds (a slow rc
// file), so the runner starts with the last answer and only starts again if the new one differs.
// These are paths and locale settings (SHELL_ENV_NAMES), nothing secret.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { SHELL_ENV_NAMES } from "./shell-env";

type Vars = Record<string, string>;

/** The variables the login shell decides, out of a whole environment. */
export function shellVars(env: NodeJS.ProcessEnv): Vars {
  return Object.fromEntries(SHELL_ENV_NAMES.flatMap((n) => (env[n] ? [[n, env[n]!]] : [])));
}

export const sameVars = (a: Vars, b: Vars): boolean => SHELL_ENV_NAMES.every((n) => a[n] === b[n]);

/** Folders on PATH that are there now; a version manager may put one there that later goes. */
const present = (path: string, exists: (p: string) => boolean) => path.split(":").filter((p) => p && exists(p));

/** Last time's environment on top of this process's, or null when there's none that still holds. */
export function loadEnvCache(file: string, env: NodeJS.ProcessEnv, exists: (p: string) => boolean = existsSync): NodeJS.ProcessEnv | null {
  try {
    const { vars, folders } = JSON.parse(readFileSync(file, "utf8")) as { vars: Vars; folders: string[] };
    if (typeof vars.PATH !== "string" || !folders.every(exists)) return null;
    const known = Object.fromEntries(SHELL_ENV_NAMES.flatMap((n) => (typeof vars[n] === "string" ? [[n, vars[n]]] : [])));
    return { ...env, ...known };
  } catch {
    return null;
  }
}

export function saveEnvCache(file: string, env: NodeJS.ProcessEnv, exists: (p: string) => boolean = existsSync): void {
  try {
    writeFileSync(file, JSON.stringify({ vars: shellVars(env), folders: present(env.PATH ?? "", exists) }), { mode: 0o600 });
  } catch {
    // best effort: the next launch waits for the shell
  }
}
