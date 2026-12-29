import type { Locale } from "@/types";

const arNum = new Intl.NumberFormat("ar-YE", { maximumFractionDigits: 2 });
const enNum = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

export function num(value: number, locale: Locale = "ar"): string {
  if (!isFinite(value)) return "—";
  return (locale === "ar" ? arNum : enNum).format(value);
}

export function money(value: number, locale: Locale = "ar"): string {
  return num(value, locale) + (locale === "ar" ? " ر.ي" : " YER");
}

export function pct(value: number, locale: Locale = "ar"): string {
  return num(value, locale) + "%";
}

export function kg(value: number, locale: Locale = "ar"): string {
  return num(value, locale) + (locale === "ar" ? " كغ" : " kg");
}

export function date(iso: string | number, locale: Locale = "ar"): string {
  const d = typeof iso === "number" ? new Date(iso) : new Date(iso);
  if (isNaN(d.getTime())) return "—";
  return d.toLocaleDateString(locale === "ar" ? "ar-YE" : "en-GB", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
}

export function datetime(ms: number, locale: Locale = "ar"): string {
  return new Date(ms).toLocaleString(locale === "ar" ? "ar-YE" : "en-GB", {
    dateStyle: "short",
    timeStyle: "short",
  });
}

// UUID v4 with a fallback for older Android WebViews (Capacitor) where
// crypto.randomUUID is unavailable on insecure origins.
export function randomId(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  const bytes = new Uint8Array(16);
  if (c && typeof c.getRandomValues === "function") c.getRandomValues(bytes);
  else for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0"));
  return `${hex.slice(0, 4).join("")}-${hex.slice(4, 6).join("")}-${hex.slice(6, 8).join("")}-${hex.slice(8, 10).join("")}-${hex.slice(10, 16).join("")}`;
}

export function uid(prefix = ""): string {
  return prefix + randomId();
}

export function todayISO(): string {
  return new Date().toISOString().slice(0, 10);
}
