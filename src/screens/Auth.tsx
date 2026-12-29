import { useEffect, useState } from "react";
import { useI18n } from "@/i18n";
import { useSession } from "@/store/session";
import { db } from "@/db/schema";
import { verifyPin } from "@/domain/security";
import { Input, Btn, Field, Card } from "@/components/ui";
import type { User } from "@/types";

export default function Auth() {
  const { t, locale, setLocale } = useI18n();
  const { currentUser, locked, login, unlock } = useSession();
  const [users, setUsers] = useState<User[]>([]);
  const [selected, setSelected] = useState("");
  const [pin, setPin] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    db.users.toArray().then((u) => setUsers(u.filter((x) => x.active)));
  }, []);

  // When the screen is locked we already know who was signed in: preselect
  // that user so unlocking is just the PIN.
  useEffect(() => {
    if (locked && currentUser) setSelected(currentUser.id);
  }, [locked, currentUser]);

  useEffect(() => {
    if (!selected && users.length === 1) setSelected(users[0].id);
  }, [users, selected]);

  const submit = async () => {
    const u = users.find((x) => x.id === selected);
    if (!u) { setError(t("msg_error")); return; }
    const ok = await verifyPin(pin, u.pinSalt, u.pinHash);
    if (!ok) { setError(t("msg_error")); return; }
    login(u);
    setLocale(u.locale ?? locale);
    if (locked && currentUser) unlock();
  };

  return (
    <div className="flex min-h-[70vh] items-center justify-center">
      <Card className="w-full max-w-sm">
        <div className="mb-4 flex flex-col items-center gap-1">
          <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-teal-600 text-2xl font-black text-white">ل</span>
          <h1 className="text-lg font-bold text-slate-800 dark:text-slate-100">{t("appName")}</h1>
          <p className="text-xs text-slate-400">{t("login")} · {t("version")}</p>
        </div>
        <div className="space-y-3">
          <Field label={t("user")}>
            <select
              value={selected}
              onChange={(e) => setSelected(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm text-slate-800 outline-none focus:border-teal-500 dark:border-slate-600/70 dark:bg-slate-900/60 dark:text-slate-100"
            >
              <option value="">—</option>
              {users.map((u) => (
                <option key={u.id} value={u.id}>{u.displayName} ({u.role})</option>
              ))}
            </select>
          </Field>
          <Field label={t("pin")}>
            <Input
              type="password" inputMode="numeric" value={pin}
              onChange={(e) => setPin(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && submit()}
              placeholder={t("enterPin")}
            />
          </Field>
          {error && <p className="text-xs text-red-400">{error}</p>}
          <Btn onClick={submit} className="w-full">{t("unlock")}</Btn>
          <button
            onClick={() => setLocale(locale === "ar" ? "en" : "ar")}
            className="w-full rounded-xl bg-slate-100 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
          >
            {locale === "ar" ? "English" : "العربية"}
          </button>
          <p className="text-center text-[10px] text-slate-500">PIN تجريبي: 1234 لجميع المستخدمين</p>
        </div>
      </Card>
    </div>
  );
}
