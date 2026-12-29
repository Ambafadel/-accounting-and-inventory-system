import { useCallback, useEffect, useMemo, useRef, useState } from "react";

// ---------------------------------------------------------------------------
// Windowed (virtualized) table for large result sets.
//
// Why: an inventory with 10k+ rows or a month of vouchers renders thousands of
// <tr> nodes at once, which stalls the main thread on low-end Android. This
// component renders only the rows in the viewport (plus an overscan margin)
// inside fixed-height spacers, so the DOM stays at ~30 rows regardless of size.
//
// Design:
//  * fixed row height (`rowHeight`) → the window is a normal-flow slice with a
//    top spacer and a bottom spacer carrying the off-screen height, so RTL,
//    grid columns and text selection all behave like a plain table;
//  * the scroll container has a fixed height (`height`, default 60vh) so the
//    page itself does not grow with the dataset;
//  * `scroll` is read inside rAF to coalesce events;
//  * column headers stick to the top of the scroll box.
// Export actions (Excel/PDF) stay in the parent screen and read the full `rows`
// array, so exports are always complete even though only a window is rendered.
// ---------------------------------------------------------------------------

export interface VirtualColumn<T> {
  key: string;
  header: string;
  width?: string;
  align?: "start" | "end";
  render: (row: T, index: number) => React.ReactNode;
}

export interface VirtualTableProps<T> {
  rows: T[];
  columns: VirtualColumn<T>[];
  rowKey: (row: T) => string;
  rowHeight?: number;
  height?: number | string;
  overscan?: number;
  emptyText?: string;
  /** Optional caption shown above the table (e.g. "1–30 من 2,450"). */
  caption?: string;
  className?: string;
  onRowClick?: (row: T) => void;
}

export default function VirtualTable<T>({
  rows, columns, rowKey, rowHeight = 36, height = "60vh", overscan = 8,
  emptyText, caption, className = "", onRowClick,
}: VirtualTableProps<T>) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewport, setViewport] = useState(480);
  const rafRef = useRef(0);

  // Measure the scroll box; re-measure on resize (orientation change, split view).
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => setViewport(el.clientHeight || 480);
    measure();
    let ro: ResizeObserver | null = null;
    try {
      if (typeof ResizeObserver !== "undefined") {
        ro = new ResizeObserver(measure);
        ro.observe(el);
      } else if (typeof window !== "undefined") {
        window.addEventListener("resize", measure);
      }
    } catch { /* ignore */ }
    return () => {
      try { ro?.disconnect(); } catch { /* ignore */ }
      try { if (typeof window !== "undefined") window.removeEventListener("resize", measure); } catch { /* ignore */ }
    };
  }, []);

  const onScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (rafRef.current) return; // already scheduled
    const apply = () => {
      rafRef.current = 0;
      setScrollTop(el.scrollTop);
    };
    if (typeof requestAnimationFrame === "function") rafRef.current = requestAnimationFrame(apply);
    else apply();
  }, []);

  useEffect(() => () => { if (rafRef.current && typeof cancelAnimationFrame === "function") cancelAnimationFrame(rafRef.current); }, []);

  // Keep the scroll position valid when the row set shrinks (filter change).
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const max = Math.max(0, rows.length * rowHeight - el.clientHeight);
    if (el.scrollTop > max) {
      el.scrollTop = 0;
      setScrollTop(0);
    }
  }, [rows.length, rowHeight]);

  const total = rows.length;
  const start = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan);
  const visibleCount = Math.ceil(viewport / rowHeight) + overscan * 2;
  const end = Math.min(total, start + visibleCount);
  const slice = useMemo(() => rows.slice(start, end), [rows, start, end]);
  const padTop = start * rowHeight;
  const padBottom = Math.max(0, (total - end) * rowHeight);

  if (total === 0) {
    return (
      <div className={`animate-fade flex flex-col items-center justify-center gap-2 py-10 text-center text-sm text-slate-500 ${className}`}>
        {emptyText}
      </div>
    );
  }

  const gridCols = columns.map((c) => c.width ?? "1fr").join(" ");

  return (
    <div className={className}>
      {caption && <div className="mb-1.5 text-[11px] text-slate-500">{caption}</div>}
      <div
        ref={scrollRef}
        onScroll={onScroll}
        className="scrollbar-thin relative overflow-auto rounded-lg border border-slate-200/80 dark:border-slate-700/50"
        style={{ height }}
      >
        {/* Sticky header. Rendered outside the virtual rows so it stays put. */}
        <div
          className="sticky top-0 z-10 grid items-center gap-2 border-b border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] font-semibold text-slate-500 dark:border-slate-700/60 dark:bg-slate-900/95 dark:text-slate-400"
          style={{ gridTemplateColumns: gridCols }}
          role="row"
        >
          {columns.map((c) => (
            <span key={c.key} className={`min-w-0 truncate ${c.align === "end" ? "text-end" : "text-start"}`}>{c.header}</span>
          ))}
        </div>

        {/* Virtual body: spacer + windowed slice + spacer. */}
        <div style={{ paddingTop: padTop, paddingBottom: padBottom }} role="rowgroup">
          {slice.map((row, i) => {
            const index = start + i;
            return (
              <div
                key={rowKey(row)}
                role="row"
                onClick={onRowClick ? () => onRowClick(row) : undefined}
                className={`grid items-center gap-2 border-b border-slate-200/60 px-2.5 text-xs text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700/40 dark:text-slate-200 dark:hover:bg-slate-800/40 ${
                  onRowClick ? "cursor-pointer" : ""
                }`}
                style={{ gridTemplateColumns: gridCols, height: rowHeight }}
              >
                {columns.map((c) => (
                  <span
                    key={c.key}
                    className={`min-w-0 truncate ${c.align === "end" ? "text-end tabular-nums" : "text-start"}`}
                  >
                    {c.render(row, index)}
                  </span>
                ))}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
