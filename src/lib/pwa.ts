import { create } from "zustand";

// ---------------------------------------------------------------------------
// Progressive-web-app glue:
//  * install flow  — capture `beforeinstallprompt`, expose a real prompt from
//    the UI (Settings / Home banner), and detect the installed state.
//  * updates       — the service worker is registered at boot; when a new
//    build lands a fresh worker installs, `skipWaiting()` activates it and
//    `controllerchange` tells the page that a reload will pick up the update.
//    We never reload mid-edit: the user gets an «تحديث الآن / لاحقاً» banner.
//  * offline ready — true once the SW shell has been precached and controls
//    the page.
//
// Safe in environments without service workers (jsdom, dev server, http).
// ---------------------------------------------------------------------------

export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

interface PwaState {
  canInstall: boolean;
  installed: boolean;
  updateReady: boolean;
  updateDismissed: boolean;
  offlineReady: boolean;
  /** iOS Safari needs the manual "Add to Home Screen" hint — no prompt event. */
  iosHint: boolean;
  installing: boolean;
  promptInstall: () => Promise<"accepted" | "dismissed" | "unavailable">;
  applyUpdate: () => void;
  dismissUpdate: () => void;
  setOfflineReady: (v: boolean) => void;
}

let deferredPrompt: BeforeInstallPromptEvent | null = null;
let waitingWorker: ServiceWorker | null = null;
let reloading = false;

function isStandalone(): boolean {
  try {
    if (typeof window === "undefined") return false;
    const mm = typeof window.matchMedia === "function" ? window.matchMedia("(display-mode: standalone)") : null;
    const ios = (navigator as Navigator & { standalone?: boolean }).standalone === true;
    return !!mm?.matches || ios;
  } catch {
    return false;
  }
}

function isIosSafari(): boolean {
  try {
    if (typeof navigator === "undefined") return false;
    const ua = navigator.userAgent || "";
    const iOS = /iPad|iPhone|iPod/.test(ua) || (ua.includes("Macintosh") && "ontouchend" in document);
    return iOS && !isStandalone();
  } catch {
    return false;
  }
}

export const usePwa = create<PwaState>((set, get) => ({
  canInstall: false,
  installed: isStandalone(),
  updateReady: false,
  updateDismissed: false,
  offlineReady: false,
  iosHint: isIosSafari(),
  installing: false,

  promptInstall: async () => {
    const evt = deferredPrompt;
    if (!evt) return "unavailable";
    set({ installing: true });
    try {
      await evt.prompt();
      const choice = await evt.userChoice;
      deferredPrompt = null;
      set({ canInstall: false, installing: false, installed: choice.outcome === "accepted" || get().installed });
      return choice.outcome;
    } catch {
      set({ installing: false });
      return "dismissed";
    }
  },

  applyUpdate: () => {
    reloading = true;
    if (waitingWorker) {
      try { waitingWorker.postMessage({ type: "SKIP_WAITING" }); } catch { /* ignore */ }
      // controllerchange triggers the reload; the watchdog covers browsers that
      // never fire it (e.g. the worker was already active).
      setTimeout(() => {
        try { window.location.reload(); } catch { /* ignore */ }
      }, 1200);
    } else {
      try { window.location.reload(); } catch { /* ignore */ }
    }
  },

  dismissUpdate: () => set({ updateDismissed: true }),
  setOfflineReady: (v) => set({ offlineReady: v }),
}));

// ---- registration ---------------------------------------------------------

let booted = false;

/**
 * Wire up the install prompt, SW update notifications and offline state.
 * Idempotent; call once from the app entry.
 */
export function initPwa(): void {
  if (booted || typeof window === "undefined") return;
  booted = true;

  // 1) Install prompt.
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredPrompt = e as BeforeInstallPromptEvent;
    usePwa.setState({ canInstall: true });
  });
  window.addEventListener("appinstalled", () => {
    deferredPrompt = null;
    usePwa.setState({ canInstall: false, installed: true });
  });
  try {
    const mm = typeof window.matchMedia === "function" ? window.matchMedia("(display-mode: standalone)") : null;
    if (mm?.addEventListener) {
      mm.addEventListener("change", () => usePwa.setState({ installed: isStandalone() }));
    }
  } catch { /* ignore */ }

  // 2) Service worker. Only production builds have a stable asset manifest;
  //    the dev server registers nothing (see vite PWA cache version in sw.js).
  const isProd = !!(import.meta as { env?: { PROD?: boolean } }).env?.PROD;
  const sw = typeof navigator !== "undefined" ? (navigator as Navigator).serviceWorker : undefined;
  if (!isProd || !sw || typeof sw.register !== "function") return;

  const markUpdate = (worker: ServiceWorker | null) => {
    if (!worker) return;
    // A worker in `installed` state with an existing controller means an
    // update is waiting — unless this is the very first install.
    if (sw.controller) {
      waitingWorker = worker;
      usePwa.setState({ updateReady: true, updateDismissed: false });
    } else {
      worker.postMessage({ type: "SKIP_WAITING" });
    }
  };

  const onControllerChange = () => {
    // The new worker took control. If the user pressed «تحديث الآن», this is
    // the moment to swap in the new build.
    if (reloading) {
      try { window.location.reload(); } catch { /* ignore */ }
      return;
    }
    if (usePwa.getState().offlineReady || usePwa.getState().updateReady) {
      usePwa.setState({ updateReady: true, offlineReady: true });
    } else {
      usePwa.setState({ offlineReady: true });
    }
  };

  const register = async () => {
    try {
      const reg = await sw.register("/sw.js", { scope: "/" });
      if (reg.waiting) markUpdate(reg.waiting);
      reg.addEventListener("updatefound", () => {
        const installing = reg.installing;
        if (!installing) return;
        installing.addEventListener("statechange", () => {
          if (installing.state === "installed") markUpdate(installing);
        });
      });
      // Offline ready once the active worker controls the page.
      if (sw.controller) usePwa.setState({ offlineReady: true });
      else {
        sw.ready.then(() => {
          if (sw.controller) usePwa.setState({ offlineReady: true });
        }).catch(() => { /* ignore */ });
      }
      // Check for a new deployment every 30 minutes while the app is open,
      // and whenever the tab regains focus.
      const check = () => reg.update().catch(() => { /* offline */ });
      setInterval(check, 30 * 60 * 1000);
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") check();
      });
    } catch {
      /* offline caching is an enhancement, never a hard dependency */
    }
  };

  sw.addEventListener("controllerchange", onControllerChange);
  if (document.readyState === "complete") void register();
  else window.addEventListener("load", () => void register(), { once: true });
}
