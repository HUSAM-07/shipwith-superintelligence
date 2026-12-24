// The two shapes every request in the app has. `useLoad` reads something: loading, then the data or
// an error you can retry, and never an answer to a question that's no longer being asked.
// `useAction` changes something: one at a time (a double click sends once), with a failure said out loud.
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "./store";

export interface Load<T> {
  /** The latest answer. It stays while a reload runs or fails, so a blip never blanks the page. */
  data: T | null;
  error: string | null;
  loading: boolean;
  reload: () => Promise<void>;
  /** Changes the answer in place, e.g. with what a save returned. */
  set: (change: (data: T) => T) => void;
}

export function useLoad<T>(load: () => Promise<T>, deps: readonly unknown[]): Load<T> {
  const [state, setState] = useState<{ data: T | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: true });
  const asked = useRef(0);
  const latest = useRef(load);
  latest.current = load;
  const reload = useCallback(async () => {
    const me = ++asked.current;
    setState((s) => ({ ...s, error: null, loading: true }));
    try {
      const data = await latest.current();
      if (me === asked.current) setState({ data, error: null, loading: false });
    } catch (err) {
      if (me === asked.current) setState((s) => ({ ...s, error: (err as Error).message, loading: false }));
    }
  }, []);
  useEffect(() => {
    // Something else is being asked for: what was there answers another question.
    setState({ data: null, error: null, loading: true });
    void reload();
    return () => void asked.current++;
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  const set = useCallback((change: (data: T) => T) => setState((s) => (s.data === null ? s : { ...s, data: change(s.data) })), []);
  return { ...state, reload, set };
}

/** `run` resolves to whether it worked; while one is under way another does nothing. */
export function useAction(): { busy: boolean; run: (action: () => Promise<unknown>, done?: string) => Promise<boolean> } {
  const [busy, setBusy] = useState(false);
  const going = useRef(false);
  const run = useCallback(async (action: () => Promise<unknown>, done?: string) => {
    if (going.current) return false;
    going.current = true;
    setBusy(true);
    try {
      await action();
      if (done) toast(done);
      return true;
    } catch (err) {
      toast((err as Error).message || "That didn't work. Try again.", "err");
      return false;
    } finally {
      going.current = false;
      setBusy(false);
    }
  }, []);
  return { busy, run };
}
