import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useI18n } from "@/i18n";
import { useSession } from "@/store/session";
import { db } from "@/db/schema";
import { pendingCount } from "@/domain/sync";
import type { Facility } from "@/types";

export default function TopBar() {
  const { t, locale, setLocale } = useI18n();
  const { currentUser, theme, lock, logout, setTheme } = useSession();
  const [facility, setFacility] = useState<Facility | null>(null);
  const [pending, setPending] = useState(0);
  const [alerts, setAlerts] = useState(0);
  const navigate = useNavigate();

  useEffect(() => {
    db.facilities.toArray().then((f) => setFacility(f[0] ?? null));
    pendingCount().then(setPending);
    db.alerts.count().then(setAlerts);
    const iv = setInterval(() => pendingCount().then(setPending), 5000);
    return () => clearInterval(iv);
  }, []);

  const toggleTheme = () => {
    setTheme(theme === "dark" ? "light" : "dark");
  };

  return (
    <header className="sticky top-0 z-40 border-b border-slate-700/60 bg-white/90 backdrop-blur dark:bg-slate-900/90">
      <div className="mx-auto flex max-w-6xl items-center gap-2 px-3 py-2">
        {/* Logo + facility (compact on narrow screens to avoid overlap) */}
        <button onClick={() => navigate("/")} className="flex min-w-0 items-center gap-2 text-start">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-teal-600 text-lg font-black text-white">ل</span>
          <span className="min-w-0 leading-tight">
            <span className="block truncate text-sm font-bold text-slate-800 dark:text-slate-100">{t("appName")}</span>
            <span className="block truncate text-[10px] text-slate-400">
              {facility ? `${facility.governorate} · ${facility.district}` : t("facility")}
            </span>
          </span>
        </button>

        <div className="flex-1" />

        {/* search */}
        <button
          onClick={() => navigate("/summary")}
          className="hidden h-9 w-9 items-center justify-center rounded-xl bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700 sm:flex"
          title={t("search")}
        >
          🔍
        </button>

        {/* alerts */}
        <button
          onClick={() => navigate("/control")}
          className="relative flex h-9 w-9 items-center justify-center rounded-xl bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
          title={t("alerts")}
        >
          🔔
          {alerts > 0 && (
            <span className="absolute -end-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-500 px-1 text-[10px] font-bold text-white">
              {alerts}
            </span>
          )}
        </button>

        {/* sync badge */}
        <span className={`hidden rounded-full px-2 py-1 text-[10px] font-semibold sm:block ${pending > 0 ? "bg-amber-600/25 text-amber-300" : "bg-emerald-600/25 text-emerald-300"}`}>
          {pending > 0 ? `☁ ${pending}` : "☁ ✓"}
        </span>

        {/* language */}
        <button
          onClick={() => setLocale(locale === "ar" ? "en" : "ar")}
          className="flex h-9 items-center rounded-xl bg-slate-100 px-2 text-xs font-bold text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          title={t("language")}
        >
          {locale === "ar" ? "EN" : "عربي"}
        </button>

        {/* theme */}
        <button
          onClick={toggleTheme}
          className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          title={t("theme")}
        >
          {theme === "dark" ? "☀" : "🌙"}
        </button>

        {/* lock */}
        <button
          onClick={lock}
          className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          title={t("lock")}
        >
          🔒
        </button>

        {/* user */}
        <div className="hidden items-center gap-1.5 md:flex">
          <span className="flex h-9 w-9 items-center justify-center rounded-full bg-teal-700 text-xs font-bold text-white">
            {(currentUser?.displayName ?? "?").slice(0, 1)}
          </span>
          <span className="leading-tight">
            <span className="block text-xs font-semibold text-slate-800 dark:text-slate-100">{currentUser?.displayName}</span>
            <span className="block text-[10px] text-slate-400">{currentUser?.role}</span>
          </span>
          <button onClick={logout} className="rounded-lg px-1.5 py-1 text-slate-500 hover:bg-slate-200 dark:text-slate-400 dark:hover:bg-slate-800" title={t("logout")}>⏻</button>
        </div>
      </div>
    </header>
  );
}
