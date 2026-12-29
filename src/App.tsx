import { useEffect, useState } from "react";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { I18nProvider } from "@/i18n";
import { useSession } from "@/store/session";
import { seedIfEmpty } from "@/lib/seed";
import TopBar from "@/components/TopBar";
import BottomNav from "@/components/BottomNav";
import Auth from "@/screens/Auth";
import Home from "@/screens/Home";
import Entry from "@/screens/Entry";
import Summary from "@/screens/Summary";
import Control from "@/screens/Control";
import Reports from "@/screens/Reports";
import Settings from "@/screens/Settings";

function Shell() {
  const { currentUser, locked } = useSession();
  const [ready, setReady] = useState(false);

  useEffect(() => {
    seedIfEmpty().then(() => setReady(true));
  }, []);

  if (!ready) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-950 text-slate-400">
        <span className="animate-pulse text-sm">جارٍ التحميل…</span>
      </div>
    );
  }

  if (!currentUser || locked) {
    return (
      <div className="min-h-screen bg-slate-50 px-3 py-6 dark:bg-slate-950">
        <Auth />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 pb-20 dark:bg-slate-950">
      <TopBar />
      <main className="mx-auto max-w-6xl px-3 py-4">
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/entry" element={<Entry />} />
          <Route path="/summary" element={<Summary />} />
          <Route path="/control" element={<Control />} />
          <Route path="/reports" element={<Reports />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
      <BottomNav />
    </div>
  );
}

export default function App() {
  const theme = useSession((s) => s.theme);
  const locale = useSession((s) => s.locale);
  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
  }, [theme]);
  return (
    <I18nProvider initial={locale}>
      <BrowserRouter>
        <Shell />
      </BrowserRouter>
    </I18nProvider>
  );
}
