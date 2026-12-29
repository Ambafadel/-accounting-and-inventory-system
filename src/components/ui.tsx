import React, { useEffect, useRef, useState } from "react";
import { IconLoader, IconX, IconCheck, IconAlert, IconInfo, IconCircleAlert } from "@/components/icons";

export function Card({
  children, className = "", as: As = "div", ...rest
}: { children: React.ReactNode; className?: string; as?: React.ElementType } & React.HTMLAttributes<HTMLElement>) {
  return (
    <As
      {...rest}
      className={`rounded-2xl border border-slate-200 bg-white p-4 shadow-sm transition-shadow duration-200 dark:border-slate-700/60 dark:bg-slate-800/70 ${className}`}
    >
      {children}
    </As>
  );
}

type BtnVariant = "primary" | "teal" | "ghost" | "danger" | "soft";

export function Btn({
  children, onClick, variant = "primary", className = "", disabled, type = "button", icon, loading, title, full, size = "md",
}: {
  children?: React.ReactNode; onClick?: () => void; variant?: BtnVariant; className?: string;
  disabled?: boolean; type?: "button" | "submit"; icon?: React.ReactNode; loading?: boolean;
  title?: string; full?: boolean; size?: "sm" | "md";
}) {
  const base = "inline-flex items-center justify-center gap-1.5 rounded-xl font-semibold transition-all duration-150 active:scale-[0.97] disabled:pointer-events-none disabled:opacity-50 select-none";
  const sizes = { sm: "px-2.5 py-1.5 text-xs", md: "px-3.5 py-2 text-sm" }[size];
  const styles: Record<BtnVariant, string> = {
    primary: "bg-teal-600 text-white shadow-sm shadow-teal-900/30 hover:bg-teal-500",
    teal: "border border-teal-600/50 bg-teal-700/20 text-teal-700 hover:bg-teal-700/30 dark:text-teal-300 dark:hover:bg-teal-700/40",
    ghost: "bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-700/50 dark:text-slate-200 dark:hover:bg-slate-700",
    danger: "bg-red-600/90 text-white hover:bg-red-500",
    soft: "bg-slate-100/70 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700",
  };
  return (
    <button
      type={type} onClick={onClick} disabled={disabled || loading} title={title}
      className={`${base} ${sizes} ${styles[variant]} ${full ? "w-full" : ""} ${className}`}
    >
      {loading ? (
        <IconLoader size={16} className="animate-spin" />
      ) : (
        icon && <span className="shrink-0 [&>svg]:h-4 [&>svg]:w-4">{icon}</span>
      )}
      {children}
    </button>
  );
}

export function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <label className="flex min-w-0 flex-col gap-1 text-xs font-medium text-slate-500 dark:text-slate-400">
      <span className="truncate">{label}</span>
      {children}
      {hint && <span className="text-[10px] font-normal text-slate-400">{hint}</span>}
    </label>
  );
}

const inputCls =
  "w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm text-slate-800 outline-none transition-colors duration-150 placeholder:text-slate-400 focus:border-teal-500 focus:ring-2 focus:ring-teal-500/20 dark:border-slate-600/70 dark:bg-slate-900/60 dark:text-slate-100 dark:placeholder:text-slate-500";

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  function Input(props, ref) {
    return <input ref={ref} {...props} className={`${inputCls} ${props.className ?? ""}`} />;
  },
);

export const Select = React.forwardRef<HTMLSelectElement, React.SelectHTMLAttributes<HTMLSelectElement>>(
  function Select(props, ref) {
    return <select ref={ref} {...props} className={`${inputCls} ${props.className ?? ""}`} />;
  },
);

type Tone = "info" | "ok" | "warn" | "bad" | "muted";
const badgeTones: Record<Tone, string> = {
  info: "bg-sky-500/15 text-sky-700 ring-sky-500/30 dark:text-sky-300",
  ok: "bg-emerald-500/15 text-emerald-700 ring-emerald-500/30 dark:text-emerald-300",
  warn: "bg-amber-500/15 text-amber-700 ring-amber-500/30 dark:text-amber-300",
  bad: "bg-red-500/15 text-red-700 ring-red-500/30 dark:text-red-300",
  muted: "bg-slate-500/15 text-slate-600 ring-slate-500/25 dark:text-slate-300",
};

export function Badge({ children, tone = "info", icon, pulse }: { children: React.ReactNode; tone?: Tone; icon?: React.ReactNode; pulse?: boolean }) {
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${badgeTones[tone]}`}>
      {pulse && <span className="relative flex h-1.5 w-1.5"><span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-current opacity-60" /><span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-current" /></span>}
      {icon}
      {children}
    </span>
  );
}

export function Tabs({ tabs, active, onChange }: { tabs: { id: string; label: string; icon?: React.ReactNode }[]; active: string; onChange: (id: string) => void }) {
  return (
    <div role="tablist" className="scrollbar-thin flex gap-1 overflow-x-auto rounded-xl bg-slate-100 p-1 dark:bg-slate-800/60">
      {tabs.map((tab) => {
        const on = active === tab.id;
        return (
          <button
            key={tab.id} role="tab" aria-selected={on} onClick={() => onChange(tab.id)}
            className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-semibold transition-all duration-150 active:scale-[0.97] ${
              on
                ? "bg-teal-600 text-white shadow-sm shadow-teal-900/30"
                : "text-slate-600 hover:bg-slate-200 dark:text-slate-300 dark:hover:bg-slate-700/60"
            }`}
          >
            {tab.icon}
            {tab.label}
          </button>
        );
      })}
    </div>
  );
}

export function Kpi({
  label, value, sub, icon, tone = "teal", loading,
}: { label: string; value: string; sub?: string; icon?: React.ReactNode; tone?: "teal" | "sky" | "amber" | "rose" | "violet"; loading?: boolean }) {
  const tones = {
    teal: "bg-teal-500/10 text-teal-600 dark:text-teal-300",
    sky: "bg-sky-500/10 text-sky-600 dark:text-sky-300",
    amber: "bg-amber-500/10 text-amber-600 dark:text-amber-300",
    rose: "bg-rose-500/10 text-rose-600 dark:text-rose-300",
    violet: "bg-violet-500/10 text-violet-600 dark:text-violet-300",
  }[tone];
  return (
    <Card className="p-3 hover:shadow-md">
      <div className="flex items-start gap-2.5">
        {icon && <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${tones}`}>{icon}</span>}
        <div className="min-w-0 flex-1">
          <div className="truncate text-[11px] text-slate-500 dark:text-slate-400">{label}</div>
          {loading ? (
            <div className="mt-1.5 h-5 w-2/3 animate-pulse rounded bg-slate-200 dark:bg-slate-700" />
          ) : (
            <div className="mt-0.5 truncate text-lg font-bold tabular-nums text-slate-800 dark:text-slate-100">{value}</div>
          )}
          {sub && <div className="truncate text-[11px] text-teal-600 dark:text-teal-400">{sub}</div>}
        </div>
      </div>
    </Card>
  );
}

export function Empty({ text, icon }: { text: string; icon?: React.ReactNode }) {
  return (
    <div className="animate-fade flex flex-col items-center justify-center gap-2 py-8 text-center">
      {icon && <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-100 text-slate-400 dark:bg-slate-800 dark:text-slate-500">{icon}</span>}
      <span className="text-sm text-slate-500">{text}</span>
    </div>
  );
}

export function Skeleton({ rows = 3, className = "" }: { rows?: number; className?: string }) {
  return (
    <div className={`space-y-2 ${className}`}>
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="h-9 animate-pulse rounded-lg bg-slate-200/70 dark:bg-slate-700/50" style={{ animationDelay: `${i * 60}ms` }} />
      ))}
    </div>
  );
}

export function Modal({ open, onClose, title, children, icon }: { open: boolean; onClose: () => void; title: string; children: React.ReactNode; icon?: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="animate-fade fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-3 backdrop-blur-sm sm:items-center" onClick={onClose}>
      <div
        ref={ref}
        className="animate-enter-up w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-4 shadow-2xl dark:border-slate-700 dark:bg-slate-900"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-sm font-bold text-slate-800 dark:text-slate-100">{icon}{title}</h3>
          <button onClick={onClose} aria-label="close" className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800 dark:hover:text-slate-200">
            <IconX size={18} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

// Inline message strip used for save/post feedback (replaces bare text spans).
export function Toast({ tone = "ok", children }: { tone?: "ok" | "warn" | "err"; children: React.ReactNode }) {
  const map = {
    ok: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
    warn: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
    err: "border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300",
  }[tone];
  const icon = tone === "ok" ? <IconCheck size={15} /> : tone === "warn" ? <IconAlert size={15} /> : <IconCircleAlert size={15} />;
  return (
    <span className={`animate-pop inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold ${map}`}>
      {icon}
      {children}
    </span>
  );
}

// Severity → icon for alert rows (Home + Control use the same mapping).
export function SeverityIcon({ severity }: { severity: "critical" | "warning" | "info" }) {
  if (severity === "critical") return <IconCircleAlert size={16} className="text-red-500" />;
  if (severity === "warning") return <IconAlert size={16} className="text-amber-500" />;
  return <IconInfo size={16} className="text-sky-500" />;
}

// Small hook: delayed "loading" flag so skeletons don't flash on fast reads.
export function useLoaded(deps: unknown[]): boolean {
  const [loaded, setLoaded] = useState(false);
  useEffect(() => { setLoaded(false); const id = setTimeout(() => setLoaded(true), 0); return () => clearTimeout(id); }, deps);
  return loaded;
}
