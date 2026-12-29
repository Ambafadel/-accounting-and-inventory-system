import { NavLink } from "react-router-dom";
import { useI18n } from "@/i18n";

const items = [
  { to: "/", key: "nav_home", icon: "🏠" },
  { to: "/entry", key: "nav_entry", icon: "🧾" },
  { to: "/summary", key: "nav_summary", icon: "📊" },
  { to: "/control", key: "nav_control", icon: "🛡" },
  { to: "/reports", key: "nav_reports", icon: "📈" },
  { to: "/settings", key: "nav_settings", icon: "⚙" },
];

export default function BottomNav() {
  const { t } = useI18n();
  return (
    <nav className="fixed inset-x-0 bottom-0 z-40 border-t border-slate-200 bg-white/95 backdrop-blur dark:border-slate-700/60 dark:bg-slate-900/95">
      <div className="mx-auto grid max-w-6xl grid-cols-6">
        {items.map((it) => (
          <NavLink
            key={it.to}
            to={it.to}
            className={({ isActive }) =>
              `flex flex-col items-center gap-0.5 py-2 text-[11px] font-semibold transition ${
                isActive ? "text-teal-600 dark:text-teal-400" : "text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
              }`
            }
          >
            <span className="text-lg leading-none">{it.icon}</span>
            {t(it.key)}
          </NavLink>
        ))}
      </div>
    </nav>
  );
}
