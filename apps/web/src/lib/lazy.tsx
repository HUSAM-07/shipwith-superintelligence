// Pages and dialogs that load when first opened. If the download fails (offline, a bad connection),
// the place shows why and a Try again, and the rest of the app keeps working.
import { Component, lazy, Suspense, useState, type ComponentType, type ReactNode } from "react";
import { Thinking } from "../components/ui";

class Boundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(err: unknown) {
    console.error(err);
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/** `overlay`: a dialog, which shows nothing until it's here. */
export function lazyPart<P extends object>(load: () => Promise<ComponentType<P>>, { overlay = false } = {}): ComponentType<P> {
  const part = () => lazy(() => load().then((c) => ({ default: c })));
  let Part = part();
  return function LazyPart(props: P) {
    const [tries, setTries] = useState(0);
    const retry = () => {
      Part = part(); // a failed lazy() stays failed
      setTries(tries + 1);
    };
    const failed = (
      <div role="alert" className={overlay ? "fixed inset-x-0 bottom-6 z-50 mx-auto flex w-fit items-center gap-3 rounded-2xl bg-card px-4 py-2.5 text-[14px] shadow-card ring-1 ring-border" : "flex h-full flex-1 flex-col items-center justify-center gap-3 text-[14px]"}>
        <span className="text-foreground-2">This part of the app couldn't load.</span>
        <button type="button" className="btn btn-glass h-9 px-4" onClick={retry}>
          Try again
        </button>
      </div>
    );
    return (
      <Boundary key={tries} fallback={failed}>
        <Suspense fallback={overlay ? null : <div className="flex h-full flex-1 items-center justify-center"><Thinking label="Opening" /></div>}>
          <Part {...props} />
        </Suspense>
      </Boundary>
    );
  };
}
