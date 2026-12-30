import { useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/i18n";
import { IconCheck, IconChevronDown, IconX } from "@/components/icons";

// ---------------------------------------------------------------------------
// Multi-select dropdown (checklist) used by the Summary and Reports filter
// bars. Renders a compact trigger showing «label: N selected», and a dropdown
// panel listing the distinct values with checkboxes. Touch-friendly (tap to
// toggle — no Ctrl/Cmd required) and keyboard accessible (Escape closes).
// ---------------------------------------------------------------------------

export interface MultiSelectOption {
  value: string;
  label: string;
}

export default function MultiSelect({
  label,
  options,
  value,
  onChange,
  placeholder,
  clearLabel,
}: {
  label: string;
  options: MultiSelectOption[];
  value: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
  clearLabel?: string;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent | TouchEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("touchstart", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("touchstart", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const selectedSet = useMemo(() => new Set(value), [value]);
  const summary = value.length === 0
    ? (placeholder ?? t("filter_all"))
    : value.length === 1
      ? (options.find((o) => o.value === value[0])?.label ?? value[0])
      : `${value.length} ${t("filter_selected")}`;

  const toggle = (v: string) => {
    onChange(selectedSet.has(v) ? value.filter((x) => x !== v) : [...value, v]);
  };

  return (
    <div ref={rootRef} className="relative min-w-0">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
        className={`flex w-full items-center justify-between gap-1.5 rounded-lg border px-2.5 py-2 text-xs font-semibold transition-colors ${
          value.length > 0
            ? "border-teal-500/60 bg-teal-500/10 text-teal-700 dark:text-teal-300"
            : "border-slate-300 bg-white text-slate-600 dark:border-slate-600/70 dark:bg-slate-900/60 dark:text-slate-300"
        }`}
      >
        <span className="min-w-0 flex-1 truncate text-start">
          <span className="font-normal text-slate-400">{label}: </span>
          {summary}
        </span>
        <IconChevronDown size={14} className={`shrink-0 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>

      {open && (
        <div
          role="listbox"
          aria-multiselectable="true"
          aria-label={label}
          className="animate-pop absolute inset-x-0 top-full z-30 mt-1 max-h-64 overflow-y-auto rounded-xl border border-slate-200 bg-white p-1 shadow-xl dark:border-slate-700 dark:bg-slate-900"
        >
          {options.length === 0 ? (
            <div className="px-2 py-2 text-[11px] text-slate-400">{t("empty")}</div>
          ) : (
            <>
              {options.map((o) => {
                const on = selectedSet.has(o.value);
                return (
                  <button
                    key={o.value}
                    type="button"
                    role="option"
                    aria-selected={on}
                    onClick={() => toggle(o.value)}
                    className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-start text-xs transition-colors ${
                      on
                        ? "bg-teal-500/15 font-semibold text-teal-700 dark:text-teal-300"
                        : "text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                    }`}
                  >
                    <span
                      className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                        on ? "border-teal-500 bg-teal-500 text-white" : "border-slate-300 dark:border-slate-600"
                      }`}
                    >
                      {on && <IconCheck size={11} />}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{o.label}</span>
                  </button>
                );
              })}
              {value.length > 0 && (
                <button
                  type="button"
                  onClick={() => { onChange([]); setOpen(false); }}
                  className="mt-1 flex w-full items-center justify-center gap-1 rounded-lg bg-slate-100 px-2 py-1.5 text-[11px] font-semibold text-slate-600 transition-colors hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300"
                >
                  <IconX size={11} />
                  {clearLabel ?? t("filter_clear")}
                </button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
