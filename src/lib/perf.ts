import { create } from "zustand";

// ---------------------------------------------------------------------------
// In-app performance metrics (real measurements, no external service).
//
// Uses the browser's PerformanceObserver API:
//   * largest-contentful-paint → LCP  (perceived load speed)
//   * layout-shift             → CLS  (visual stability, ignores recent input)
//   * event (durationThreshold)→ worst interaction latency (INP-style)
//   * navigation timing        → TTFB
//   * requestAnimationFrame    → live FPS + frame time while the panel is open
// Plus `performance.memory` (Chromium) for JS heap usage and a DOM node count.
//
// Everything degrades to "not available" in jsdom / older WebViews.
// ---------------------------------------------------------------------------

export interface NavSample {
  path: string;
  ms: number;
  at: number;
}

export interface PerfState {
  lcp: number | null;
  cls: number;
  inp: number | null;
  ttfb: number | null;
  fps: number;
  frameMs: number;
  navs: NavSample[];
}

export const usePerf = create<PerfState>(() => ({
  lcp: null,
  cls: 0,
  inp: null,
  ttfb: null,
  fps: 0,
  frameMs: 0,
  navs: [],
}));

let inited = false;

function safeObserve(type: string, cb: (entries: PerformanceEntryList) => void, extra?: Record<string, unknown>): void {
  try {
    if (typeof PerformanceObserver === "undefined") return;
    const obs = new PerformanceObserver((list) => cb(list.getEntries()));
    // `type` in observe() is typed loosely in older TS DOM libs.
    obs.observe({ type, buffered: true, ...(extra ?? {}) } as PerformanceObserverInit);
  } catch {
    /* unsupported entry type — ignore */
  }
}

/** Call once at app start (idempotent). */
export function initPerf(): void {
  if (inited || typeof window === "undefined" || typeof performance === "undefined") return;
  inited = true;

  // TTFB from the navigation timing entry.
  try {
    const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    if (nav && typeof nav.responseStart === "number") {
      usePerf.setState({ ttfb: Math.max(0, nav.responseStart) });
    }
  } catch { /* ignore */ }

  safeObserve("largest-contentful-paint", (entries) => {
    const last = entries[entries.length - 1] as (PerformanceEntry & { startTime: number }) | undefined;
    if (last) usePerf.setState({ lcp: last.startTime });
  });

  safeObserve("layout-shift", (entries) => {
    let add = 0;
    for (const e of entries as (PerformanceEntry & { value?: number; hadRecentInput?: boolean })[]) {
      if (!e.hadRecentInput && typeof e.value === "number") add += e.value;
    }
    if (add > 0) usePerf.setState((s) => ({ cls: Math.round((s.cls + add) * 10000) / 10000 }));
  });

  // Interaction latency: keep the worst event duration (approximates INP).
  safeObserve("event", (entries) => {
    for (const e of entries as (PerformanceEntry & { duration: number; interactionId?: number })[]) {
      if (!e.interactionId && e.duration < 40) continue;
      const prev = usePerf.getState().inp ?? 0;
      if (e.duration > prev) usePerf.setState({ inp: Math.round(e.duration) });
    }
  }, { durationThreshold: 40 });
}

/**
 * Run an rAF sampling loop while the perf panel is visible.
 * Returns a stop function; safe to call when rAF is unavailable.
 */
export function startFps(): () => void {
  if (typeof requestAnimationFrame !== "function") return () => {};
  let raf = 0;
  let frames = 0;
  let windowStart = performance.now();
  let stopped = false;

  const tick = () => {
    if (stopped) return;
    frames++;
    const now = performance.now();
    const elapsed = now - windowStart;
    if (elapsed >= 500) {
      const fps = Math.round((frames * 1000) / elapsed);
      const frameMs = Math.round((elapsed / frames) * 10) / 10;
      frames = 0;
      windowStart = now;
      const s = usePerf.getState();
      if (s.fps !== fps || s.frameMs !== frameMs) usePerf.setState({ fps, frameMs });
    }
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
  return () => {
    stopped = true;
    if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(raf);
  };
}

let lastNavAt = 0;

/** Record a route transition duration (called from the app shell). */
export function recordNav(path: string): void {
  try {
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    if (lastNavAt > 0) {
      const ms = Math.round((now - lastNavAt) * 10) / 10;
      usePerf.setState((s) => ({ navs: [{ path, ms, at: Date.now() }, ...s.navs].slice(0, 12) }));
    }
    lastNavAt = now;
  } catch { /* ignore */ }
}

/** Reset collected measurements (FPS/TTFB stay — they are ambient). */
export function resetPerf(): void {
  usePerf.setState({ lcp: null, cls: 0, inp: null, navs: [] });
}

export interface MemoryInfo {
  used: number;
  total: number;
  limit: number;
}

/** Chromium-only heap statistics; null elsewhere. */
export function memoryInfo(): MemoryInfo | null {
  try {
    const m = (performance as Performance & {
      memory?: { usedJSHeapSize: number; totalJSHeapSize: number; jsHeapSizeLimit: number };
    }).memory;
    if (!m) return null;
    return { used: m.usedJSHeapSize, total: m.totalJSHeapSize, limit: m.jsHeapSizeLimit };
  } catch {
    return null;
  }
}

export function domNodeCount(): number {
  try { return document.getElementsByTagName("*").length; } catch { return 0; }
}

/** Plain-text report for clipboard/debugging. */
export function perfReport(extra: Record<string, unknown> = {}): string {
  const s = usePerf.getState();
  const mem = memoryInfo();
  return JSON.stringify(
    {
      at: new Date().toISOString(),
      ua: typeof navigator !== "undefined" ? navigator.userAgent : "",
      lcp_ms: s.lcp,
      cls: s.cls,
      inp_ms: s.inp,
      ttfb_ms: s.ttfb,
      fps: s.fps,
      frame_ms: s.frameMs,
      dom_nodes: domNodeCount(),
      js_heap: mem,
      navs: s.navs,
      ...extra,
    },
    null,
    2,
  );
}

export type Rating = "good" | "warn" | "bad";

export function rateLcp(ms: number | null): Rating | null {
  if (ms == null) return null;
  return ms <= 2500 ? "good" : ms <= 4000 ? "warn" : "bad";
}
export function rateCls(v: number): Rating {
  return v <= 0.1 ? "good" : v <= 0.25 ? "warn" : "bad";
}
export function rateInp(ms: number | null): Rating | null {
  if (ms == null) return null;
  return ms <= 200 ? "good" : ms <= 500 ? "warn" : "bad";
}
export function rateFps(fps: number): Rating | null {
  if (!fps) return null;
  return fps >= 50 ? "good" : fps >= 30 ? "warn" : "bad";
}
