import { useEffect, useRef, useState } from "react";
import { useI18n } from "@/i18n";
import { useSession, lastUserId } from "@/store/session";
import { db } from "@/db/schema";
import { verifyPin } from "@/domain/security";
import { Input, Btn, Field, Card, Toast } from "@/components/ui";
import BrandMark from "@/components/BrandMark";
import { useData } from "@/store/data";
import { IconLock, IconUsers, IconKey, IconLanguages } from "@/components/icons";
import type { Facility, User } from "@/types";

// Sign-in is PIN-only by design: the app never opens with the device
// fingerprint / face / pattern even on phones that support it. The PIN is
// verified against the salted SHA-256 hash stored for the selected user, and
// can be changed from Settings → Users after signing in.
export default function Auth() {
  const { t, locale, setLocale } = useI18n();
  const { currentUser, locked, login, unlock } = useSession();
  const [users, setUsers] = useState<User[]>([]);
  const [selected, setSelected] = useState("");
  const [pin, setPin] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [facility, setFacility] = useState<Facility | null>(null);
  const storeFacility = useData((s) => s.facility);
  const pinRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    db.users.toArray().then((u) => {
      const active = u.filter((x) => x.active);
      setUsers(active);
      // Cold start: pre-select the user who signed in last on this device so
      // PIN entry lands on the right profile.
      const last = lastUserId();
      if (last && active.some((x) => x.id === last)) setSelected((cur) => cur || last);
    });
    db.facilities.toArray().then((f) => setFacility(f[0] ?? null));
  }, []);

  // The facility brand (logo + name) is what the login card shows.
  const brand = storeFacility ?? facility;

  // When the screen is locked we already know who was signed in: preselect
  // that user so unlocking is just the PIN.
  useEffect(() => {
    if (locked && currentUser) setSelected(currentUser.id);
  }, [locked, currentUser]);

  useEffect(() => {
    if (!selected && users.length === 1) setSelected(users[0].id);
  }, [users, selected]);

  const submit = async () => {
    if (busy) return;
    const u = users.find((x) => x.id === selected);
    if (!u) { setError(t("msg_error")); return; }
    setBusy(true);
    const ok = await verifyPin(pin, u.pinSalt, u.pinHash);
    setBusy(false);
    if (!ok) { setError(t("msg_error")); setPin(""); pinRef.current?.focus(); return; }
    setError("");
    login(u);
    setLocale(u.locale ?? locale);
    if (locked && currentUser) unlock();
  };

  return (
    <div className="flex min-h-[70vh] items-center justify-center">
      <Card className="animate-enter-up w-full max-w-sm">
        <div className="mb-4 flex flex-col items-center gap-1.5 text-center">
          <BrandMark facility={brand} size="lg" className="animate-pop shadow-lg" />
          <h1 className="text-lg font-bold text-slate-800 dark:text-slate-100">{brand?.name || t("appName")}</h1>
          {brand?.description && (
            <p className="line-clamp-2 max-w-72 text-[11px] leading-snug text-slate-500 dark:text-slate-400">{brand.description}</p>
          )}
          <p className="flex items-center gap-1 text-xs text-slate-400">
            <IconLock size={12} /> {t("login")} · {t("version")}
          </p>
        </div>
        <div className="space-y-3">
          <Field label={t("user")}>
            <div className="relative">
              <IconUsers size={15} className="pointer-events-none absolute inset-y-0 start-2.5 my-auto text-slate-400" />
              <select
                value={selected}
                onChange={(e) => { setSelected(e.target.value); setPin(""); setError(""); }}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 ps-8 text-sm text-slate-800 outline-none transition-colors focus:border-teal-500 focus:ring-2 focus:ring-teal-500/20 dark:border-slate-600/70 dark:bg-slate-900/60 dark:text-slate-100"
              >
                <option value="">—</option>
                {users.map((u) => (
                  <option key={u.id} value={u.id}>{u.displayName} ({u.role})</option>
                ))}
              </select>
            </div>
          </Field>
          <Field label={t("pin")}>
            <div className="relative">
              <IconKey size={15} className="pointer-events-none absolute inset-y-0 start-2.5 my-auto text-slate-400" />
              <Input
                ref={pinRef}
                type="password" inputMode="numeric" autoComplete="off" value={pin}
                onChange={(e) => { setPin(e.target.value); setError(""); }}
                onKeyDown={(e) => e.key === "Enter" && submit()}
                placeholder={t("enterPin")}
                className={`ps-8 ${error ? "border-red-500 focus:border-red-500 focus:ring-red-500/20" : ""}`}
              />
            </div>
          </Field>
          {error && (
            <div className="animate-pop">
              <Toast tone="err">{error}</Toast>
            </div>
          )}
          <Btn onClick={submit} className="w-full" loading={busy} icon={<IconLock />}>{t("unlock")}</Btn>
          <button
            onClick={() => setLocale(locale === "ar" ? "en" : "ar")}
            className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-slate-100 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
          >
            <IconLanguages size={14} />
            {locale === "ar" ? "English" : "العربية"}
          </button>
        </div>
      </Card>
    </div>
  );
}
