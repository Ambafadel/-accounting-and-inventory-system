import { lazy, Suspense, useEffect, useState } from "react";
import { BrowserRouter, Routes, Route, Navigate, useLocation } from "react-router-dom";
import { I18nProvider } from "@/i18n";
import { useSession } from "@/store/session";
import { seedIfEmpty } from "@/lib/seed";
import { useData } from "@/store/data";
import { initPerf, recordNav } from "@/lib/perf";
import * as bio from "@/lib/biometric";
import TopBar from "@/components/TopBar";
import BottomNav from "@/components/BottomNav";
import Toaster from "@/components/Toaster";
import Auth from "@/screens/Auth";
import Home from "@/screens/Home";
import { IconLoader } from "@/components/icons";

// Secondary screens are split into their own chunks: the dashboard ships first
// and the rest load on demand (kept warm by the browser cache thereafter).
const Entry = lazy(() => import("@/screens/Entry"));
const Summary = lazy(() => import("@/screens/Summary"));
const Control = lazy(() => import("@/screens/Control"));
const Reports = lazy(() => import("@/screens/Reports"));
const Settings = lazy(() => import("@/screens/Settings"));

function PageLoader() {
  return (
    <div className="flex items-center justify-center py-16 text-slate-400">
      <IconLoader size={22} className="animate-spin" />
    </div>
  );
}

function Shell() {
  const { currentUser, locked } = useSession();
  const [ready, setReady] = useState(false);
  const load = useData((s) => s.load);
  const location = useLocation();

  useEffect(() => {
    seedIfEmpty()
      .then(() => load())
      .then(() => setReady(true));
  }, [load]);

  // Re-lock after the app was left in the background for a while, so opening
  // it again asks for the fingerprint (or the PIN). The OS biometric prompt
  // and the share sheet briefly background the app; those are ignored.
  // Biometric unlock can be switched off in Settings → التطبيق والأمان.
  useEffect(() => {
    let hiddenAt = 0;
    const shouldLock = async () => {
      if (!hiddenAt) return;
      const away = Date.now() - hiddenAt;
      hiddenAt = 0;
      if (away < 60_000) return; // short hop (share sheet, notification) → stay unlocked
      if (bio.isPromptActive() || bio.sincePromptEnded() < 3000) return;
      if (!bio.enabled()) return;
      if (!useSession.getState().currentUser) return;
      if (bio.isNative()) {
        if (!(await bio.available())) return;
      } else if (!bio.loadBinding()) {
        return;
      }
      useSession.getState().lock();
    };
    const onState = (active: boolean) => {
      if (!active) { hiddenAt = Date.now(); return; }
      void shouldLock();
    };

    if (bio.isNative()) {
      // Android/iOS: the App plugin reports real foreground/background changes.
      let remove: (() => void) | undefined;
      void import("@capacitor/app").then(({ App }) =>
        App.addListener("appStateChange", ({ isActive }) => onState(isActive)).then((h) => { remove = () => void h.remove(); }),
      );
      return () => { remove?.(); };
    }
    const onVisibility = () => onState(typeof document === "undefined" ? true : document.visibilityState === "visible");
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  // Route-transition timing for the perf panel (first render only records the
  // start mark, subsequent navigations record the delta).
  useEffect(() => { recordNav(location.pathname); }, [location.pathname]);

  if (!ready) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-slate-950 text-slate-400">
        <IconLoader size={26} className="animate-spin text-teal-500" />
        <span className="text-sm">جارٍ التحميل…</span>
      </div>
    );
  }

  if (!currentUser || locked) {
    return (
      <div className="min-h-screen bg-slate-50 px-3 py-6 dark:bg-slate-950">
        <Auth />
        <Toaster />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 pb-20 dark:bg-slate-950">
      <TopBar />
      <main className="mx-auto max-w-6xl px-3 py-4">
        <Suspense fallback={<PageLoader />}>
          {/* key on pathname replays the enter animation on each navigation */}
          <div key={location.pathname} className="animate-enter">
            <Routes location={location}>
              <Route path="/" element={<Home />} />
              <Route path="/entry" element={<Entry />} />
              <Route path="/summary" element={<Summary />} />
              <Route path="/control" element={<Control />} />
              <Route path="/reports" element={<Reports />} />
              <Route path="/settings" element={<Settings />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </div>
        </Suspense>
      </main>
      <BottomNav />
      <Toaster />
    </div>
  );
}

export default function App() {
  const theme = useSession((s) => s.theme);
  const locale = useSession((s) => s.locale);
  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
  }, [theme]);
  // Collect Core Web Vitals + navigation timings once (real measurements).
  useEffect(() => { initPerf(); }, []);
  return (
    <I18nProvider initial={locale}>
      <BrowserRouter>
        <Shell />
      </BrowserRouter>
    </I18nProvider>
  );
}
