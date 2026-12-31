import { create } from "zustand";
import type { Locale, Role, ThemeMode, User } from "@/types";
import { clearBinding as clearBiometricBinding } from "@/lib/biometric";

function safeGet(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
function safeSet(key: string, value: string): void {
  try { localStorage.setItem(key, value); } catch { /* storage unavailable */ }
}

interface SessionState {
  currentUser: User | null;
  locked: boolean;
  locale: Locale;
  theme: ThemeMode;
  pendingSync: number;
  roles: Record<Role, string>; // role -> localized label (filled at runtime)
  login: (u: User) => void;
  logout: () => void;
  lock: () => void;
  unlock: () => void;
  setLocale: (l: Locale) => void;
  setTheme: (t: ThemeMode) => void;
  setPendingSync: (n: number) => void;
}

export const useSession = create<SessionState>((set) => ({
  currentUser: null,
  locked: false,
  locale: (safeGet("lulua_locale") as Locale) || "ar",
  theme: (safeGet("lulua_theme") as ThemeMode) || "dark",
  pendingSync: 0,
  roles: {
    admin: "admin",
    store_manager: "store_manager",
    accountant: "accountant",
    data_entry: "data_entry",
    auditor: "auditor",
  },
  // Remember the signed-in user so the app reopens on the same user (PIN
  // re-entry still required after lock / cold start).
  login: (u) => {
    set({ currentUser: u, locked: false });
    safeSet("lulua_last_user", u.id);
    if (u.locale) safeSet("lulua_locale", u.locale);
  },
  logout: () => {
    set({ currentUser: null, locked: true });
    safeSet("lulua_last_user", "");
    // A deliberate sign-out also drops the fingerprint binding: the next user
    // signs in with their own PIN and becomes the profile biometrics unlocks.
    try { clearBiometricBinding(); } catch { /* storage unavailable */ }
  },
  lock: () => set({ locked: true }),
  unlock: () => set({ locked: false }),
  setLocale: (l) => { set({ locale: l }); safeSet("lulua_locale", l); },
  setTheme: (t) => { set({ theme: t }); safeSet("lulua_theme", t); },
  setPendingSync: (n) => set({ pendingSync: n }),
}));

export function lastUserId(): string | null {
  return safeGet("lulua_last_user");
}

// Role-based permission check (UI gating). Server must re-enforce in production.
export function can(role: Role | undefined, action: "entry" | "post" | "admin" | "audit" | "accounting"): boolean {
  if (!role) return false;
  const map: Record<Role, string[]> = {
    admin: ["entry", "post", "admin", "audit", "accounting"],
    store_manager: ["entry", "post", "audit"],
    accountant: ["post", "accounting", "audit"],
    data_entry: ["entry"],
    auditor: ["audit"],
  };
  return map[role]?.includes(action) ?? false;
}
