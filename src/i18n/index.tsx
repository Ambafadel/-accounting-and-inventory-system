import React, { createContext, useContext, useEffect, useState, useCallback } from "react";
import { ar } from "./ar";
import { en } from "./en";
import type { Locale } from "@/types";
import { useSession } from "@/store/session";

type Dict = Record<string, string>;
const dicts: Record<Locale, Dict> = { ar, en };

interface I18nCtx {
  locale: Locale;
  setLocale: (l: Locale) => void;
  t: (key: string, vars?: Record<string, string | number>) => string;
}

const Ctx = createContext<I18nCtx | null>(null);

export function I18nProvider({ children, initial }: { children: React.ReactNode; initial?: Locale }) {
  const [locale, setLocaleState] = useState<Locale>(initial ?? "ar");

  useEffect(() => {
    const dir = locale === "ar" ? "rtl" : "ltr";
    document.documentElement.lang = locale;
    document.documentElement.dir = dir;
  }, [locale]);

  // The session store is the single source of truth for the locale; react to
  // instant switches triggered from the top bar or on login.
  useEffect(() => {
    const unsub = useSession.subscribe((state, prev) => {
      if (state.locale !== prev.locale) setLocaleState(state.locale);
    });
    return unsub;
  }, []);

  const setLocale = useCallback((l: Locale) => {
    setLocaleState(l);
    try { localStorage.setItem("lulua_locale", l); } catch { /* storage unavailable */ }
    useSession.getState().setLocale(l);
  }, []);

  const t = useCallback(
    (key: string, vars?: Record<string, string | number>) => {
      let str = dicts[locale][key] ?? dicts.en[key] ?? key;
      if (vars) {
        for (const [k, v] of Object.entries(vars)) {
          str = str.replace(new RegExp(`\\{${k}\\}`, "g"), String(v));
        }
      }
      return str;
    },
    [locale],
  );

  return <Ctx.Provider value={{ locale, setLocale, t }}>{children}</Ctx.Provider>;
}

export function useI18n(): I18nCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error("useI18n must be used within I18nProvider");
  return c;
}

/**
 * Translate outside React (PDF/Excel exporters, domain code, tests).
 * Uses the session store's current locale, falling back to Arabic.
 */
export function translate(key: string, locale: Locale | undefined, vars?: Record<string, string | number>): string {
  const l = locale ?? useSession.getState().locale ?? "ar";
  let str = dicts[l][key] ?? dicts.en[key] ?? key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      str = str.replace(new RegExp(`\\{${k}\\}`, "g"), String(v));
    }
  }
  return str;
}
