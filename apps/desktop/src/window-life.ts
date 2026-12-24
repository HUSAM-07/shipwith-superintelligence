// A closed window hides at once and is let go a few minutes later: the page is most of the app's
// memory, and the runner and menu bar don't need it. Opening it again brings back the same page. It stays
// if something in it would be lost (an upload, a half-filled form); then we ask again later.

export const RELEASE_AFTER_MS = 5 * 60_000;

export interface WindowLifeOptions {
  /** Whether the page can go without losing anything. */
  canRelease: () => Promise<boolean>;
  release: () => void;
  afterMs?: number;
}

export class WindowLife {
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly opts: WindowLifeOptions) {}

  /** The window went away: let it go later, unless it comes back first. */
  hidden(): void {
    this.shown();
    const timer = setTimeout(() => void this.tryRelease(timer), this.opts.afterMs ?? RELEASE_AFTER_MS);
    this.timer = timer;
  }

  shown(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private async tryRelease(timer: ReturnType<typeof setTimeout>): Promise<void> {
    const ok = await this.opts.canRelease().catch(() => false);
    // Shown (or hidden again) while the page was answering.
    if (this.timer !== timer) return;
    if (!ok) return this.hidden();
    this.timer = null;
    this.opts.release();
  }
}

/** A page's answer, or false when it doesn't come: a hung page may still hold something. */
export async function withTimeout(answer: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<false>((r) => (timer = setTimeout(() => r(false), ms)));
  try {
    return (await Promise.race([answer, late])) === true;
  } finally {
    clearTimeout(timer!);
  }
}
