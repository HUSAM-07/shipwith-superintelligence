import { MotionConfig } from "motion/react";
import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Route, Routes } from "react-router-dom";
import { Toasts } from "./components/ui";
import "./components/agents-ui/styles/base.css";
import "./index.css";
import { initDesktop } from "./lib/desktop";
import { initTheme } from "./lib/theme";

// Each route group is its own chunk: the landing page doesn't download the app, and the app
// doesn't download the landing page's art.
const loadApp = () => import("./pages/AppShell");
const AppShell = lazy(() => loadApp().then((m) => ({ default: m.AppShell })));
const Landing = lazy(() => import("./pages/Landing").then((m) => ({ default: m.Landing })));
const AuthPage = lazy(() => import("./pages/Auth").then((m) => ({ default: m.AuthPage })));
const DesktopWelcome = lazy(() => import("./pages/DesktopWelcome").then((m) => ({ default: m.DesktopWelcome })));
const PrivacyPage = lazy(() => import("./pages/Legal").then((m) => ({ default: m.PrivacyPage })));
const TermsPage = lazy(() => import("./pages/Legal").then((m) => ({ default: m.TermsPage })));
const TraceDemoPage = lazy(() => import("./pages/TraceDemo").then((m) => ({ default: m.TraceDemoPage })));
const BrandPage = lazy(() => import("./pages/BrandPage").then((m) => ({ default: m.BrandPage })));
const ContextDemoPage = lazy(() => import("./pages/ContextDemo").then((m) => ({ default: m.ContextDemoPage })));

initTheme();
initDesktop();

// After a deploy, a tab opened earlier can ask for a chunk that no longer exists. Reload once
// onto the new build instead of showing a blank route.
window.addEventListener("vite:preloadError", (e) => {
  if (!navigator.onLine) return; // a reload wouldn't find it either: the page that asked says so
  try {
    // At most once in 10s, so a chunk that's genuinely missing can't cause a reload loop.
    if (Date.now() - Number(sessionStorage.getItem("shipwith.reloadedAt")) < 10_000) return;
    sessionStorage.setItem("shipwith.reloadedAt", String(Date.now()));
  } catch {
    return;
  }
  e.preventDefault();
  location.reload();
});

if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" }).then((reg) => {
      // An installed app can stay open for days: look for a new deploy whenever it comes back.
      document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && reg.update().catch(() => {}));
    }, () => {});
  });
}

// From the landing or sign-in page, fetch the app in the background so signing in is instant.
if (!location.pathname.startsWith("/app")) {
  const idle = window.requestIdleCallback ?? ((cb: () => void) => setTimeout(cb, 1500));
  idle(() => void loadApp());
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {/* Fades stay, movement goes, for people who ask their device for less of it. */}
    <MotionConfig reducedMotion="user">
      <BrowserRouter>
        <Suspense fallback={<div className="h-full bg-background" />}>
          <Routes>
            <Route path="/" element={<Landing />} />
            <Route path="/login" element={<AuthPage mode="login" />} />
            <Route path="/signup" element={<AuthPage mode="signup" />} />
            <Route path="/welcome" element={<DesktopWelcome />} />
            <Route path="/privacy" element={<PrivacyPage />} />
            <Route path="/terms" element={<TermsPage />} />
            <Route path="/brand" element={<BrandPage />} />
            <Route path="/trace-demo" element={<TraceDemoPage />} />
            <Route path="/context-demo" element={<ContextDemoPage />} />
            {/* The Mac app's Google / Apple sign-in comes back here from the browser (shipwith://app/auth). */}
            <Route path="/app/auth" element={<AuthPage mode="login" />} />
            <Route path="/app/*" element={<AppShell />} />
            <Route path="*" element={<Landing />} />
          </Routes>
        </Suspense>
        <Toasts />
      </BrowserRouter>
    </MotionConfig>
  </StrictMode>,
);
