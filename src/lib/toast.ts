import { create } from "zustand";

// Tiny app-wide toast bus. Screens and helpers (share, alert fixes, …) call
// `notify(text, tone)` and the shell renders the message via <Toaster/>, so
// feedback is consistent everywhere without wiring a state hook per screen.

export type ToastTone = "ok" | "warn" | "err";

export interface ToastMessage {
  id: number;
  tone: ToastTone;
  text: string;
}

interface ToastState {
  message: ToastMessage | null;
  show: (text: string, tone?: ToastTone) => void;
  hide: () => void;
}

let seq = 0;
let timer: ReturnType<typeof setTimeout> | null = null;

export const useToast = create<ToastState>((set) => ({
  message: null,
  show: (text, tone = "ok") => {
    if (!text) return;
    seq += 1;
    set({ message: { id: seq, tone, text } });
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      set((s) => (s.message?.id === seq ? { message: null } : s));
      timer = null;
    }, 2800);
  },
  hide: () => {
    if (timer) { clearTimeout(timer); timer = null; }
    set({ message: null });
  },
}));

/** Convenience for non-React code paths. */
export function notify(text: string, tone: ToastTone = "ok"): void {
  useToast.getState().show(text, tone);
}
