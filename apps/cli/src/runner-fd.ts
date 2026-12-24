// `--config-fd N`: the runner's config arrives as JSON on file descriptor N, so the secret never
// shows in argv or the environment where other processes can read it. The Mac app runs the runner
// this way (dist/runner.mjs); `shipwith runner --config-fd N` does the same.
//
// Under a parent with an IPC channel (the Mac app), status and log lines go to the parent and the
// exit code says why it stopped (RUNNER_EXIT), so the supervisor knows whether to restart.
import { createReadStream } from "node:fs";
import { RUNNER_EXIT, type RunnerChildMessage, type RunnerFdConfig, type RunnerParentMessage } from "@shipwith/core";
import { loadConfig } from "./client";
import { RunnerError, runRunner, type RunnerOptions } from "./runner";

const FD_TIMEOUT_MS = 5000;

/** Reads the whole of `fd` (the parent writes the config and closes its end). */
export function readFdConfig(fd: number): Promise<RunnerFdConfig> {
  return new Promise((resolve, reject) => {
    let raw = "";
    // A stream, not readFileSync: the inherited end can be non-blocking, which makes a sync read fail with EAGAIN.
    const stream = createReadStream("", { fd, encoding: "utf8" });
    const timer = setTimeout(() => {
      stream.destroy();
      reject(new Error(`no config on fd ${fd}`));
    }, FD_TIMEOUT_MS);
    stream.on("data", (chunk) => (raw += chunk));
    stream.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    stream.on("end", () => {
      clearTimeout(timer);
      try {
        resolve(parseFdConfig(raw));
      } catch (err) {
        reject(err);
      }
    });
  });
}

export function parseFdConfig(raw: string): RunnerFdConfig {
  const c = JSON.parse(raw) as Partial<RunnerFdConfig>;
  if (typeof c.apiUrl !== "string" || !/^https?:\/\//.test(c.apiUrl)) throw new Error("config: apiUrl must be an http(s) URL");
  if (typeof c.runnerId !== "string" || !c.runnerId || typeof c.secret !== "string" || !c.secret) throw new Error("config: runnerId and secret are required");
  return {
    apiUrl: c.apiUrl.replace(/\/$/, ""),
    runnerId: c.runnerId,
    secret: c.secret,
    name: typeof c.name === "string" ? c.name : undefined,
    concurrency: typeof c.concurrency === "number" ? c.concurrency : undefined,
    passEnv: Array.isArray(c.passEnv) ? c.passEnv.filter((x): x is string => typeof x === "string") : [],
  };
}

/** Runner options from an fd config: its own server and credential, no CLI sign-in involved. */
export function optionsFromFdConfig(c: RunnerFdConfig): RunnerOptions {
  return {
    cfg: { server: c.apiUrl },
    credential: { server: c.apiUrl, runnerId: c.runnerId, secret: c.secret },
    name: c.name,
    concurrency: c.concurrency,
    passEnv: c.passEnv,
  };
}

/** Runs the runner from fd `fd` until it stops; resolves to the process exit code. */
export async function runFromFd(fd: number, log: (line: string) => void = (l) => console.log(l)): Promise<number> {
  const send = (m: RunnerChildMessage) => process.send?.(m);
  let config: RunnerFdConfig;
  try {
    config = await readFdConfig(fd);
  } catch (err) {
    log(`✗ ${(err as Error).message}`);
    return RUNNER_EXIT.config;
  }
  try {
    await runRunner({
      ...optionsFromFdConfig(config),
      log: (line) => (process.send ? send({ type: "log", line }) : log(line)),
      onStatus: (s) => send({ type: "status", ...s }),
      onWake: (check) => process.on("message", (m: RunnerParentMessage) => m?.type === "wake" && check()),
    });
    return 0;
  } catch (err) {
    log(`✗ ${(err as Error).message}`);
    if (err instanceof RunnerError && err.reason) return RUNNER_EXIT[err.reason];
    return 1;
  }
}
