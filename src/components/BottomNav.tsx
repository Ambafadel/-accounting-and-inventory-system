import { NavLink } from "react-router-dom";
import { useI18n } from "@/i18n";
import { IconHome, IconReceipt, IconSummary, IconShield, IconReports, IconSettings } from "@/components/icons";

const items = [
  { to: "/", key: "nav_home", Icon: IconHome },
  { to: "/entry", key: "nav_entry", Icon: IconReceipt },
  { to: "/summary", key: "nav_summary", Icon: IconSummary },
  { to: "/control", key: "nav_control", Icon: IconShield },
  { to: "/reports", key: "nav_reports", Icon: IconReports },
  { to: "/settings", key: "nav_settings", Icon: IconSettings },
];

export default function BottomNav() {
  const { t } = useI18n();
  return (
    <nav className="fixed inset-x-0 bottom-0 z-40 border-t border-slate-200 bg-white/95 backdrop-blur dark:border-slate-700/60 dark:bg-slate-900/95">
      <div className="mx-auto grid max-w-6xl grid-cols-6">
        {items.map(({ to, key, Icon }) => (
          <NavLink
            key={to} to={to} end={to === "/"}
            className={({ isActive }) =>
              `group relative flex flex-col items-center gap-0.5 py-2 text-[11px] font-semibold transition-colors duration-150 ${
                isActive ? "text-teal-600 dark:text-teal-400" : "text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
              }`
            }
          >
            {({ isActive }) => (
              <>
                <span
                  className={`absolute -top-px h-0.5 rounded-full bg-teal-500 transition-all duration-200 ${
                    isActive ? "w-8 opacity-100" : "w-0 opacity-0"
                  }`}
                />
                <span className={`flex h-6 w-10 items-center justify-center rounded-lg transition-all duration-200 ${isActive ? "bg-teal-500/10" : "group-active:bg-slate-500/10"}`}>
                  <Icon size={19} className={isActive ? "scale-110 transition-transform duration-200" : "transition-transform duration-200"} />
                </span>
                <span className="max-w-full truncate px-0.5">{t(key)}</span>
              </>
            )}
          </NavLink>
        ))}
      </div>
    </nav>
  );
}
