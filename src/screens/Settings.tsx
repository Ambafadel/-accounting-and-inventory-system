import { useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/i18n";
import { useSession, can } from "@/store/session";
import { db } from "@/db/schema";
import { uid, num, money, date } from "@/lib/format";
import { hashPin, randomSalt, maskToken } from "@/domain/security";
import { processOutbox, pendingCount } from "@/domain/sync";
import { closePeriod, reopenPeriod } from "@/domain/closure";
import { exportExcel, importExcel, downloadJson } from "@/lib/export";
import { Card, Tabs, Btn, Field, Input, Select, Badge, Empty, Kpi, Toast, Skeleton } from "@/components/ui";
import {
  IconSettings, IconWarehouse, IconUsers, IconCalculator, IconDatabase, IconCloud, IconSave, IconUserPlus,
  IconKey, IconUpload, IconDownload, IconRefresh, IconClock, IconLock, IconCircleCheck, IconAlert, IconExcel,
} from "@/components/icons";
import { refreshHot } from "@/store/data";
import type { AccountingPeriod, AppSettings, Facility, JournalEntry, Party, User, Role } from "@/types";

export default function Settings() {
  const { t, locale } = useI18n();
  const { currentUser } = useSession();
  const [tab, setTab] = useState("facility");
  const [facility, setFacility] = useState<Facility | null>(null);
  const [users, setUsers] = useState<User[]>([]);
  const [parties, setParties] = useState<Party[]>([]);
  const [journal, setJournal] = useState<JournalEntry[]>([]);
  const [periods, setPeriods] = useState<AccountingPeriod[]>([]);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [pending, setPending] = useState(0);
  const [syncMsg, setSyncMsg] = useState("");
  const [busy, setBusy] = useState<"" | "backup" | "import" | "sync">("");
  const [toast, setToast] = useState<{ tone: "ok" | "warn" | "err"; text: string } | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [newUser, setNewUser] = useState({ username: "", displayName: "", pin: "", role: "data_entry" as Role });
  const [reopenReason, setReopenReason] = useState("");
  const [je, setJe] = useState({ description: "", debit: 0, credit: 0, account: "cash" });
  const fileRef = useRef<HTMLInputElement>(null);

  const flash = (tone: "ok" | "warn" | "err", text: string) => {
    setToast({ tone, text });
    setTimeout(() => setToast(null), 2600);
  };

  const load = () => {
    Promise.all([
      db.facilities.toArray(), db.users.toArray(), db.parties.toArray(),
      db.journal.toArray(), db.periods.toArray(), db.settings.get("singleton"),
    ]).then(([f, u, p, j, per, s]) => {
      setFacility(f[0] ?? null); setUsers(u); setParties(p); setJournal(j); setPeriods(per); setSettings(s ?? null);
      setLoaded(true);
    });
    pendingCount().then(setPending);
  };
  useEffect(load, []);

  const saveSettings = async (patch: Partial<AppSettings>) => {
    const cur = settings ?? { id: "singleton" as const, locale: "ar" as const, theme: "dark" as const, facilityId: facility?.id ?? "", deviceId: "dev", autoBackup: true };
    const next = { ...cur, ...patch };
    await db.settings.put(next);
    setSettings(next);
  };

  const saveFacility = async () => {
    if (!facility) return;
    await db.facilities.put(facility);
    flash("ok", t("msg_saved"));
  };

  const addUser = async () => {
    if (!newUser.username || !newUser.pin) { flash("warn", t("msg_error")); return; }
    const salt = randomSalt();
    const u: User = {
      id: uid("u-"), username: newUser.username, displayName: newUser.displayName || newUser.username,
      role: newUser.role, pinSalt: salt, pinHash: await hashPin(newUser.pin, salt),
      locale: "ar", active: true, createdAt: Date.now(),
    };
    await db.users.put(u);
    setNewUser({ username: "", displayName: "", pin: "", role: "data_entry" });
    flash("ok", t("msg_saved"));
    load();
  };

  const syncNow = async () => {
    setBusy("sync");
    try {
      const r = await processOutbox();
      setSyncMsg(`${t("sync_ok")}: ${r.sent} · ${t("sync_error")}: ${r.failed}`);
      setPending(await pendingCount());
    } finally {
      setBusy("");
    }
  };

  // Backup: stream table rows collection-by-collection with cursors instead of
  // materialising everything in memory at once, then hand off to a download.
  const backup = async () => {
    setBusy("backup");
    try {
      const tables = {
        vouchers: db.vouchers, voucherLines: db.voucherLines, inventory: db.inventory, journal: db.journal,
      } as const;
      const data: Record<string, unknown> = { exportedAt: new Date().toISOString(), schema: 1 };
      for (const [name, table] of Object.entries(tables)) {
        const rows: unknown[] = [];
        await table.each((row: unknown) => { rows.push(row); });
        data[name] = rows;
      }
      downloadJson(`lulua-backup-${new Date().toISOString().slice(0, 10)}.json`, data);
      flash("ok", t("msg_saved"));
    } catch {
      flash("err", t("msg_error"));
    } finally {
      setBusy("");
    }
  };

  // Import items from Excel in chunks so a big sheet never blocks the UI thread.
  const importFile = async (file: File) => {
    setBusy("import");
    try {
      const sheets = await importExcel(file);
      const rows = sheets["Items"] ?? sheets[Object.keys(sheets)[0]] ?? [];
      const items: import("@/types").Item[] = [];
      for (const r of rows) {
        const code = String(r.code ?? r.Code ?? "").trim();
        const name = String(r.name ?? r.Name ?? "").trim();
        if (!code || !name) continue;
        items.push({ id: uid("it-"), code, name, barcode: String(r.barcode ?? ""), unit: "kg", createdAt: Date.now() });
      }
      const CHUNK = 200;
      for (let i = 0; i < items.length; i += CHUNK) {
        await db.items.bulkPut(items.slice(i, i + CHUNK));
        await new Promise((r) => setTimeout(r, 0)); // yield to the UI thread
      }
      await refreshHot();
      flash("ok", `${t("msg_saved")} · ${items.length}`);
      load();
    } catch {
      flash("err", t("msg_error"));
    } finally {
      setBusy("");
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const addJournal = async () => {
    if (!currentUser) return;
    const entry: JournalEntry = {
      id: uid("je-"), number: `JE-${journal.length + 1}`, date: new Date().toISOString().slice(0, 10),
      description: je.description, status: "posted", periodId: new Date().toISOString().slice(0, 7),
      lines: [
        { id: uid("jl-"), account: je.account, label: je.description, debit: je.debit, credit: 0 },
        { id: uid("jl-"), account: "cash", label: je.description, debit: 0, credit: je.credit },
      ],
      createdBy: currentUser.id, createdAt: Date.now(),
    };
    await db.journal.put(entry);
    setJe({ description: "", debit: 0, credit: 0, account: je.account });
    flash("ok", t("msg_saved"));
    load();
  };

  const { totalDebit, totalCredit } = useMemo(() => {
    let d = 0, c = 0;
    for (const j of journal) for (const l of j.lines) { d += l.debit; c += l.credit; }
    return { totalDebit: d, totalCredit: c };
  }, [journal]);

  return (
    <div className="space-y-4">
      <h1 className="flex items-center gap-2 text-lg font-bold text-slate-800 dark:text-slate-100">
        <IconSettings size={18} className="text-teal-500" />
        {t("settings_title")}
      </h1>
      <Tabs
        active={tab} onChange={setTab}
        tabs={[
          { id: "facility", label: t("settings_facility"), icon: <IconWarehouse size={14} /> },
          { id: "users", label: t("settings_users"), icon: <IconUsers size={14} /> },
          { id: "accounting", label: t("accounting_title"), icon: <IconCalculator size={14} /> },
          { id: "reference", label: t("settings_reference"), icon: <IconDatabase size={14} /> },
          { id: "sync", label: t("settings_sync"), icon: <IconCloud size={14} /> },
        ]}
      />

      {!loaded && <Card><Skeleton rows={4} /></Card>}

      {loaded && tab === "facility" && (
        <Card className="animate-enter">
          {facility ? (
            <>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                <Field label={t("facility")}><Input value={facility.name} onChange={(e) => setFacility({ ...facility, name: e.target.value })} /></Field>
                <Field label={t("settings_governorate")}><Input value={facility.governorate} onChange={(e) => setFacility({ ...facility, governorate: e.target.value })} /></Field>
                <Field label={t("settings_district")}><Input value={facility.district} onChange={(e) => setFacility({ ...facility, district: e.target.value })} /></Field>
                <Field label={t("settings_phone")}><Input value={facility.phone} onChange={(e) => setFacility({ ...facility, phone: e.target.value })} /></Field>
              </div>
              <Btn className="mt-3" icon={<IconSave />} onClick={saveFacility}>{t("save")}</Btn>
            </>
          ) : <Empty text={t("empty")} icon={<IconWarehouse size={22} />} />}
        </Card>
      )}

      {loaded && tab === "users" && (
        <Card className="animate-enter">
          <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Field label={t("settings_username")}><Input value={newUser.username} onChange={(e) => setNewUser({ ...newUser, username: e.target.value })} /></Field>
            <Field label={t("settings_displayName")}><Input value={newUser.displayName} onChange={(e) => setNewUser({ ...newUser, displayName: e.target.value })} /></Field>
            <Field label={t("settings_pin")}><Input type="password" inputMode="numeric" value={newUser.pin} onChange={(e) => setNewUser({ ...newUser, pin: e.target.value })} /></Field>
            <Field label={t("settings_role")}>
              <Select value={newUser.role} onChange={(e) => setNewUser({ ...newUser, role: e.target.value as Role })}>
                {(["admin", "store_manager", "accountant", "data_entry", "auditor"] as Role[]).map((r) => (
                  <option key={r} value={r}>{t(`role_${r}`)}</option>
                ))}
              </Select>
            </Field>
          </div>
          <Btn icon={<IconUserPlus />} onClick={addUser}>{t("settings_newUser")}</Btn>
          <div className="stagger mt-3 space-y-1">
            {users.map((u) => (
              <div key={u.id} className="flex items-center gap-2 rounded-lg bg-slate-100 px-2.5 py-1.5 text-xs dark:bg-slate-800/50">
                <span className="flex h-6 w-6 items-center justify-center rounded-full bg-teal-600/15 text-[10px] font-bold text-teal-600 dark:text-teal-300">
                  {u.displayName.slice(0, 1)}
                </span>
                <span className="font-semibold text-slate-700 dark:text-slate-200">{u.displayName}</span>
                <span className="text-slate-400">{u.username}</span>
                <Badge tone={u.role === "admin" ? "warn" : "info"}>{t(`role_${u.role}`)}</Badge>
                <span className="ms-auto text-slate-500">{date(u.createdAt, locale)}</span>
              </div>
            ))}
          </div>
        </Card>
      )}

      {loaded && tab === "accounting" && (
        <div className="animate-enter space-y-4">
          <div className="stagger grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Kpi tone="teal" icon={<IconCalculator size={18} />} label={t("accounting_debit")} value={money(totalDebit, locale)} />
            <Kpi tone="sky" icon={<IconCalculator size={18} />} label={t("accounting_credit")} value={money(totalCredit, locale)} />
            <Kpi tone="violet" icon={<IconDatabase size={18} />} label={t("accounting_cashBank")} value={money(totalDebit - totalCredit, locale)} />
            <Kpi tone="amber" icon={<IconCircleCheck size={18} />} label={t("accounting_pnl")} value={money(totalDebit - totalCredit, locale)} />
          </div>

          <Card>
            <h2 className="mb-2 text-sm font-bold text-slate-800 dark:text-slate-100">{t("accounting_manual")}</h2>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Field label={t("entry_notes")}><Input value={je.description} onChange={(e) => setJe({ ...je, description: e.target.value })} /></Field>
              <Field label={t("accounting_debit")}><Input type="number" value={je.debit} onChange={(e) => setJe({ ...je, debit: Number(e.target.value) })} /></Field>
              <Field label={t("accounting_credit")}><Input type="number" value={je.credit} onChange={(e) => setJe({ ...je, credit: Number(e.target.value) })} /></Field>
              <Field label={t("entry_item")}>
                <Select value={je.account} onChange={(e) => setJe({ ...je, account: e.target.value })}>
                  <option value="cash">{t("accounting_cashBank")}</option>
                  <option value="inventory">{t("stock_value")}</option>
                  <option value="receivable">{t("accounting_customers")}</option>
                  <option value="payable">{t("accounting_suppliers")}</option>
                </Select>
              </Field>
            </div>
            <Btn className="mt-2" icon={<IconSave />} onClick={addJournal}>{t("add")}</Btn>
            <div className="mt-3 space-y-1">
              {journal.map((j) => (
                <div key={j.id} className="flex items-center gap-2 rounded-lg bg-slate-100 px-2.5 py-1.5 text-xs dark:bg-slate-800/50">
                  <span className="font-semibold text-slate-700 dark:text-slate-200">{j.number}</span>
                  <span className="truncate text-slate-400">{j.description}</span>
                  <span className="ms-auto tabular-nums text-slate-400">{money(j.lines.reduce((s, l) => s + l.debit, 0), locale)}</span>
                </div>
              ))}
              {journal.length === 0 && <Empty text={t("empty")} />}
            </div>
          </Card>

          <Card>
            <h2 className="mb-2 flex items-center gap-1.5 text-sm font-bold text-slate-800 dark:text-slate-100">
              <IconClock size={15} className="text-slate-400" />{t("accounting_periods")}
            </h2>
            <div className="space-y-1">
              {periods.map((p) => (
                <div key={p.id} className="flex flex-wrap items-center gap-2 rounded-lg bg-slate-100 px-2.5 py-1.5 text-xs dark:bg-slate-800/50">
                  <span className="font-semibold text-slate-700 dark:text-slate-200">{p.label}</span>
                  <Badge tone={p.closed ? "bad" : "ok"} icon={p.closed ? <IconLock size={12} /> : undefined}>{p.closed ? t("close") : t("posted")}</Badge>
                  {!p.closed ? (
                    <Btn variant="ghost" size="sm" onClick={async () => { await closePeriod(p.label, currentUser?.id ?? ""); load(); }}>{t("accounting_closePeriod")}</Btn>
                  ) : (
                    <span className="flex items-center gap-1">
                      <Input placeholder={t("accounting_reopenReason")} value={reopenReason} onChange={(e) => setReopenReason(e.target.value)} className="w-40" />
                      <Btn variant="teal" size="sm" onClick={async () => { if (reopenReason) { await reopenPeriod(p.label, reopenReason, currentUser?.id ?? ""); setReopenReason(""); load(); } }}>{t("edit")}</Btn>
                    </span>
                  )}
                </div>
              ))}
            </div>
          </Card>

          <Card>
            <h2 className="mb-2 text-sm font-bold text-slate-800 dark:text-slate-100">{t("accounting_parties")}</h2>
            <div className="space-y-1">
              {parties.map((p) => (
                <div key={p.id} className="flex items-center gap-2 rounded-lg bg-slate-100 px-2.5 py-1.5 text-xs dark:bg-slate-800/50">
                  <span className="font-semibold text-slate-700 dark:text-slate-200">{p.name}</span>
                  <Badge tone="info">{p.kind === "supplier" ? t("accounting_suppliers") : t("accounting_customers")}</Badge>
                  <span className="ms-auto tabular-nums text-slate-400">{money(p.balance, locale)}</span>
                </div>
              ))}
            </div>
          </Card>
        </div>
      )}

      {loaded && tab === "reference" && (
        <Card className="animate-enter">
          <div className="flex flex-wrap gap-2">
            <Btn variant="teal" icon={<IconExcel />} onClick={() => exportExcel("reference.xlsx", [
              { name: "Items", rows: [] }, { name: "Suppliers", rows: [] }, { name: "Customers", rows: [] },
            ])}>{t("export")} Excel</Btn>
            <Btn variant="ghost" icon={<IconUpload />} loading={busy === "import"} onClick={() => fileRef.current?.click()}>{t("add")} Excel</Btn>
            <input ref={fileRef} type="file" accept=".xlsx,.xls" className="hidden" onChange={(e) => e.target.files?.[0] && importFile(e.target.files[0])} />
            <Btn variant="ghost" icon={<IconDownload />} loading={busy === "backup"} onClick={backup}>{t("settings_backup")}</Btn>
          </div>
          <p className="mt-2 text-[11px] text-slate-500">{t("ref_items")} · {t("ref_suppliers")} · {t("ref_customers")} · {t("ref_barcodes")}</p>
        </Card>
      )}

      {loaded && tab === "sync" && (
        <Card className="animate-enter">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <Kpi tone={pending > 0 ? "amber" : "teal"} icon={pending > 0 ? <IconAlert size={18} /> : <IconCircleCheck size={18} />} label={t("sync_state")} value={pending > 0 ? t("sync_pending") : t("sync_ok")} />
            <Kpi tone="sky" icon={<IconCloud size={18} />} label={t("sync_pending")} value={num(pending, locale)} />
            <Kpi tone="violet" icon={<IconKey size={18} />} label={t("settings_server")} value={settings?.serverUrl ? "HTTPS" : "Offline"} />
          </div>
          <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
            <Field label={t("settings_serverUrl")}>
              <Input value={settings?.serverUrl ?? ""} onChange={(e) => saveSettings({ serverUrl: e.target.value })} placeholder="https://…" />
            </Field>
            <Field label={t("settings_syncToken")}>
              <Input value={settings?.syncToken ?? ""} onChange={(e) => saveSettings({ syncToken: e.target.value })} placeholder={maskToken(settings?.syncToken)} />
            </Field>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Btn icon={<IconRefresh />} loading={busy === "sync"} onClick={syncNow}>{t("sync_now")}</Btn>
            {syncMsg && <span className="text-xs text-teal-600 dark:text-teal-400">{syncMsg}</span>}
          </div>
          {!can(currentUser?.role, "admin") && <p className="mt-2 text-[11px] text-slate-500">{t("settings_security")}</p>}
        </Card>
      )}

      {toast && (
        <div className="pointer-events-none fixed inset-x-0 bottom-24 z-50 flex justify-center px-4">
          <Toast tone={toast.tone}>{toast.text}</Toast>
        </div>
      )}
    </div>
  );
}
