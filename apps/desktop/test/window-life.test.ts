import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WindowLife, withTimeout } from "../src/window-life";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const make = (canRelease: () => Promise<boolean>) => {
  const release = vi.fn();
  return { release, life: new WindowLife({ canRelease, release, afterMs: 1000 }) };
};

describe("letting a closed window go", () => {
  it("waits, then lets it go once", async () => {
    const { life, release } = make(async () => true);
    life.hidden();
    await vi.advanceTimersByTimeAsync(999);
    expect(release).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5000);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("keeps it when it's opened again in time", async () => {
    const { life, release } = make(async () => true);
    life.hidden();
    life.shown();
    await vi.advanceTimersByTimeAsync(5000);
    expect(release).not.toHaveBeenCalled();
  });

  it("keeps it when it's opened while the page is still answering", async () => {
    let answer!: (ok: boolean) => void;
    const { life, release } = make(() => new Promise((r) => (answer = r)));
    life.hidden();
    await vi.advanceTimersByTimeAsync(1000);
    life.shown();
    answer(true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(release).not.toHaveBeenCalled();
  });

  it("asks again later while something would be lost, or the page can't say", async () => {
    const answers = [async () => false, async () => Promise.reject(new Error("gone")), async () => true];
    const { life, release } = make(() => answers.shift()!());
    life.hidden();
    await vi.advanceTimersByTimeAsync(2000);
    expect(release).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("takes only a clear yes, in time", async () => {
    expect(await withTimeout(Promise.resolve(true), 100)).toBe(true);
    expect(await withTimeout(Promise.resolve("yes"), 100)).toBe(false);
    const hung = withTimeout(new Promise(() => {}), 100);
    await vi.advanceTimersByTimeAsync(100);
    expect(await hung).toBe(false);
  });
});
