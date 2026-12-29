import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useI18n } from "@/i18n";
import { useSession } from "@/store/session";
import { db } from "@/db/schema";
import { pendingCount } from "@/domain/sync";
import { IconSearch, IconBell, IconCloud, IconCloudCheck, IconSun, IconMoon, IconLock, IconLogout, IconLanguages, IconFish } from "@/components/icons";
import type { Facility } from "@/types";

const iconBtn =
  "flex h-9 w-9 items-center justify-center rounded-xl bg-slate-100 text-slate-600 transition-all duration-150 hover:bg-slate-200 active:scale-95 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700";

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
    // Refresh counters on a slower cadence: this runs while the user works, so
    // avoid hammering IndexedDB. 15s is plenty for a badge.
    const iv = setInterval(() => {
      pendingCount().then(setPending);
      db.alerts.count().then(setAlerts);
    }, 15000);
    return () => clearInterval(iv);
  }, []);

  return (
    <header className="sticky top-0 z-40 border-b border-slate-200/80 bg-white/85 backdrop-blur-md dark:border-slate-700/60 dark:bg-slate-900/85">
      <div className="mx-auto flex max-w-6xl items-center gap-1.5 px-3 py-2">
        <button onClick={() => navigate("/")} className="group flex min-w-0 items-center gap-2 text-start">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-teal-500 to-teal-700 text-white shadow-sm shadow-teal-900/30 transition-transform duration-200 group-active:scale-95">
            <IconFish size={20} />
          </span>
          <span className="min-w-0 leading-tight">
            <span className="block truncate text-sm font-bold text-slate-800 dark:text-slate-100">{t("appName")}</span>
            <span className="block truncate text-[10px] text-slate-400">
              {facility ? `${facility.governorate} · ${facility.district}` : t("facility")}
            </span>
          </span>
        </button>

        <div className="flex-1" />

        <button onClick={() => navigate("/summary")} className={`${iconBtn} hidden sm:flex`} title={t("search")} aria-label={t("search")}>
          <IconSearch size={18} />
        </button>

        <button onClick={() => navigate("/control")} className={`relative ${iconBtn}`} title={t("alerts")} aria-label={t("alerts")}>
          <IconBell size={18} />
          {alerts > 0 && (
            <span className="animate-pop absolute -end-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-500 px-1 text-[10px] font-bold text-white shadow-sm">
              {alerts > 99 ? "99+" : alerts}
            </span>
          )}
        </button>

        <span
          title={pending > 0 ? t("sync_pending") : t("sync_ok")}
          className={`hidden items-center gap-1 rounded-full px-2 py-1 text-[10px] font-semibold sm:flex ${
            pending > 0 ? "bg-amber-500/15 text-amber-600 dark:text-amber-300" : "bg-emerald-500/15 text-emerald-600 dark:text-emerald-300"
          }`}
        >
          {pending > 0 ? <IconCloud size={13} /> : <IconCloudCheck size={13} />}
          {pending > 0 ? pending : ""}
        </span>

        <button
          onClick={() => setLocale(locale === "ar" ? "en" : "ar")}
          className="flex h-9 items-center gap-1 rounded-xl bg-slate-100 px-2 text-xs font-bold text-slate-700 transition-all duration-150 hover:bg-slate-200 active:scale-95 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          title={t("language")} aria-label={t("language")}
        >
          <IconLanguages size={15} />
          {locale === "ar" ? "EN" : "ع"}
        </button>

        <button onClick={() => setTheme(theme === "dark" ? "light" : "dark")} className={iconBtn} title={t("theme")} aria-label={t("theme")}>
          {theme === "dark" ? <IconSun size={18} /> : <IconMoon size={18} />}
        </button>

        <button onClick={lock} className={iconBtn} title={t("lock")} aria-label={t("lock")}>
          <IconLock size={18} />
        </button>

        <div className="hidden items-center gap-1.5 md:flex">
          <span className="flex h-9 w-9 items-center justify-center rounded-full bg-teal-700 text-xs font-bold text-white">
            {(currentUser?.displayName ?? "?").slice(0, 1)}
          </span>
          <span className="leading-tight">
            <span className="block text-xs font-semibold text-slate-800 dark:text-slate-100">{currentUser?.displayName}</span>
            <span className="block text-[10px] text-slate-400">{currentUser?.role}</span>
          </span>
          <button onClick={logout} className="rounded-lg p-1.5 text-slate-500 transition-colors hover:bg-slate-200 hover:text-red-500 dark:text-slate-400 dark:hover:bg-slate-800" title={t("logout")} aria-label={t("logout")}>
            <IconLogout size={17} />
          </button>
        </div>
      </div>
    </header>
  );
}
