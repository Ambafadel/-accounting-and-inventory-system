import { useEffect, useState } from "react";
import { useI18n } from "@/i18n";
import { useSession, can } from "@/store/session";
import { db } from "@/db/schema";
import { uid, num, money, date } from "@/lib/format";
import { hashPin, randomSalt, maskToken } from "@/domain/security";
import { processOutbox, pendingCount } from "@/domain/sync";
import { closePeriod, reopenPeriod } from "@/domain/closure";
import { exportExcel, importExcel, downloadJson } from "@/lib/export";
import { Card, Tabs, Btn, Field, Input, Select, Badge, Empty, Kpi } from "@/components/ui";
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
  const [newUser, setNewUser] = useState({ username: "", displayName: "", pin: "", role: "data_entry" as Role });
  const [reopenReason, setReopenReason] = useState("");
  const [je, setJe] = useState({ description: "", debit: 0, credit: 0, account: "cash" });

  const load = () => {
    Promise.all([
      db.facilities.toArray(), db.users.toArray(), db.parties.toArray(),
      db.journal.toArray(), db.periods.toArray(), db.settings.get("singleton"),
    ]).then(([f, u, p, j, per, s]) => {
      setFacility(f[0] ?? null); setUsers(u); setParties(p); setJournal(j); setPeriods(per); setSettings(s ?? null);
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

  const addUser = async () => {
    if (!newUser.username || !newUser.pin) return;
    const salt = randomSalt();
    const u: User = {
      id: uid("u-"), username: newUser.username, displayName: newUser.displayName || newUser.username,
      role: newUser.role, pinSalt: salt, pinHash: await hashPin(newUser.pin, salt),
      locale: "ar", active: true, createdAt: Date.now(),
    };
    await db.users.put(u);
    setNewUser({ username: "", displayName: "", pin: "", role: "data_entry" });
    load();
  };

  const syncNow = async () => {
    const r = await processOutbox();
    setSyncMsg(`${t("sync_ok")}: ${r.sent} · ${t("sync_error")}: ${r.failed}`);
    setPending(await pendingCount());
  };

  const backup = async () => {
    const data = {
      exportedAt: new Date().toISOString(),
      vouchers: await db.vouchers.toArray(),
      voucherLines: await db.voucherLines.toArray(),
      inventory: await db.inventory.toArray(),
      journal: await db.journal.toArray(),
    };
    downloadJson(`lulua-backup-${new Date().toISOString().slice(0, 10)}.json`, data);
  };

  const importFile = async (file: File) => {
    const sheets = await importExcel(file);
    // Import items from a sheet named "Items" (columns: code,name,barcode)
    const rows = sheets["Items"] ?? sheets[Object.keys(sheets)[0]] ?? [];
    for (const r of rows) {
      const code = String(r.code ?? r.Code ?? "").trim();
      const name = String(r.name ?? r.Name ?? "").trim();
      if (!code || !name) continue;
      await db.items.put({ id: uid("it-"), code, name, barcode: String(r.barcode ?? ""), unit: "kg", createdAt: Date.now() });
    }
    load();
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
    load();
  };

  const totalDebit = journal.reduce((s, j) => s + j.lines.reduce((x, l) => x + l.debit, 0), 0);
  const totalCredit = journal.reduce((s, j) => s + j.lines.reduce((x, l) => x + l.credit, 0), 0);

  return (
    <div className="space-y-4">
      <h1 className="text-lg font-bold text-slate-800 dark:text-slate-100">{t("settings_title")}</h1>
      <Tabs
        active={tab} onChange={setTab}
        tabs={[
          { id: "facility", label: t("settings_facility") },
          { id: "users", label: t("settings_users") },
          { id: "accounting", label: t("accounting_title") },
          { id: "reference", label: t("settings_reference") },
          { id: "sync", label: t("settings_sync") },
        ]}
      />

      {tab === "facility" && facility && (
        <Card>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <Field label={t("facility")}><Input value={facility.name} onChange={(e) => setFacility({ ...facility, name: e.target.value })} /></Field>
            <Field label={t("settings_governorate")}><Input value={facility.governorate} onChange={(e) => setFacility({ ...facility, governorate: e.target.value })} /></Field>
            <Field label={t("settings_district")}><Input value={facility.district} onChange={(e) => setFacility({ ...facility, district: e.target.value })} /></Field>
            <Field label={t("settings_phone")}><Input value={facility.phone} onChange={(e) => setFacility({ ...facility, phone: e.target.value })} /></Field>
          </div>
          <Btn className="mt-3" onClick={async () => { await db.facilities.put(facility); }}>{t("save")}</Btn>
        </Card>
      )}

      {tab === "users" && (
        <Card>
          <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Field label={t("settings_username")}><Input value={newUser.username} onChange={(e) => setNewUser({ ...newUser, username: e.target.value })} /></Field>
            <Field label={t("settings_displayName")}><Input value={newUser.displayName} onChange={(e) => setNewUser({ ...newUser, displayName: e.target.value })} /></Field>
            <Field label={t("settings_pin")}><Input type="password" value={newUser.pin} onChange={(e) => setNewUser({ ...newUser, pin: e.target.value })} /></Field>
            <Field label={t("settings_role")}>
              <Select value={newUser.role} onChange={(e) => setNewUser({ ...newUser, role: e.target.value as Role })}>
                {(["admin", "store_manager", "accountant", "data_entry", "auditor"] as Role[]).map((r) => (
                  <option key={r} value={r}>{t(`role_${r}`)}</option>
                ))}
              </Select>
            </Field>
          </div>
          <Btn onClick={addUser}>{t("settings_newUser")}</Btn>
          <div className="mt-3 space-y-1">
            {users.map((u) => (
              <div key={u.id} className="flex items-center gap-2 rounded-lg bg-slate-800/50 px-2.5 py-1.5 text-xs bg-slate-100 dark:bg-slate-800/50">
                <span className="font-semibold text-slate-700 dark:text-slate-200">{u.displayName}</span>
                <span className="text-slate-400">{u.username}</span>
                <Badge tone={u.role === "admin" ? "warn" : "info"}>{t(`role_${u.role}`)}</Badge>
                <span className="ms-auto text-slate-500">{date(u.createdAt, locale)}</span>
              </div>
            ))}
          </div>
        </Card>
      )}

      {tab === "accounting" && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Kpi label={t("accounting_debit")} value={money(totalDebit, locale)} />
            <Kpi label={t("accounting_credit")} value={money(totalCredit, locale)} />
            <Kpi label={t("accounting_cashBank")} value={money(totalDebit - totalCredit, locale)} />
            <Kpi label={t("accounting_pnl")} value={money(totalDebit - totalCredit, locale)} />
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
            <Btn className="mt-2" onClick={addJournal}>{t("add")}</Btn>
            <div className="mt-3 space-y-1">
              {journal.map((j) => (
                <div key={j.id} className="flex items-center gap-2 rounded-lg bg-slate-800/50 px-2.5 py-1.5 text-xs bg-slate-100 dark:bg-slate-800/50">
                  <span className="font-semibold text-slate-700 dark:text-slate-200">{j.number}</span>
                  <span className="text-slate-400">{j.description}</span>
                  <span className="ms-auto text-slate-400">{money(j.lines.reduce((s, l) => s + l.debit, 0), locale)}</span>
                </div>
              ))}
              {journal.length === 0 && <Empty text={t("empty")} />}
            </div>
          </Card>

          <Card>
            <h2 className="mb-2 text-sm font-bold text-slate-800 dark:text-slate-100">{t("accounting_periods")}</h2>
            <div className="space-y-1">
              {periods.map((p) => (
                <div key={p.id} className="flex flex-wrap items-center gap-2 rounded-lg bg-slate-800/50 px-2.5 py-1.5 text-xs bg-slate-100 dark:bg-slate-800/50">
                  <span className="font-semibold text-slate-700 dark:text-slate-200">{p.label}</span>
                  <Badge tone={p.closed ? "bad" : "ok"}>{p.closed ? t("close") : t("posted")}</Badge>
                  {!p.closed ? (
                    <Btn variant="ghost" onClick={async () => { await closePeriod(p.label, currentUser?.id ?? ""); load(); }}>{t("accounting_closePeriod")}</Btn>
                  ) : (
                    <span className="flex items-center gap-1">
                      <Input placeholder={t("accounting_reopenReason")} value={reopenReason} onChange={(e) => setReopenReason(e.target.value)} className="w-40" />
                      <Btn variant="teal" onClick={async () => { if (reopenReason) { await reopenPeriod(p.label, reopenReason, currentUser?.id ?? ""); setReopenReason(""); load(); } }}>{t("edit")}</Btn>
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
                <div key={p.id} className="flex items-center gap-2 rounded-lg bg-slate-800/50 px-2.5 py-1.5 text-xs bg-slate-100 dark:bg-slate-800/50">
                  <span className="font-semibold text-slate-700 dark:text-slate-200">{p.name}</span>
                  <Badge tone="info">{p.kind === "supplier" ? t("accounting_suppliers") : t("accounting_customers")}</Badge>
                  <span className="ms-auto text-slate-400">{money(p.balance, locale)}</span>
                </div>
              ))}
            </div>
          </Card>
        </div>
      )}

      {tab === "reference" && (
        <Card>
          <div className="flex flex-wrap gap-2">
            <Btn variant="teal" onClick={() => exportExcel("reference.xlsx", [
              { name: "Items", rows: [] }, { name: "Suppliers", rows: [] }, { name: "Customers", rows: [] },
            ])}>{t("export")} Excel</Btn>
            <label className="inline-flex cursor-pointer items-center rounded-xl bg-teal-600 px-3.5 py-2 text-sm font-semibold text-white hover:bg-teal-500">
              {t("add")} Excel
              <input type="file" accept=".xlsx,.xls" className="hidden" onChange={(e) => e.target.files?.[0] && importFile(e.target.files[0])} />
            </label>
            <Btn variant="ghost" onClick={backup}>{t("settings_backup")} ⬇</Btn>
          </div>
          <p className="mt-2 text-[11px] text-slate-500">{t("ref_items")} · {t("ref_suppliers")} · {t("ref_customers")} · {t("ref_barcodes")}</p>
        </Card>
      )}

      {tab === "sync" && (
        <Card>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <Kpi label={t("sync_state")} value={pending > 0 ? t("sync_pending") : t("sync_ok")} />
            <Kpi label={t("sync_pending")} value={num(pending, locale)} />
            <Kpi label={t("settings_server")} value={settings?.serverUrl ? "HTTPS ✓" : "Offline"} />
          </div>
          <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
            <Field label={t("settings_serverUrl")}>
              <Input value={settings?.serverUrl ?? ""} onChange={(e) => saveSettings({ serverUrl: e.target.value })} placeholder="https://…" />
            </Field>
            <Field label={t("settings_syncToken")}>
              <Input value={settings?.syncToken ?? ""} onChange={(e) => saveSettings({ syncToken: e.target.value })} placeholder={maskToken(settings?.syncToken)} />
            </Field>
          </div>
          <div className="mt-3 flex items-center gap-2">
            <Btn onClick={syncNow}>{t("sync_now")}</Btn>
            {syncMsg && <span className="text-xs text-teal-400">{syncMsg}</span>}
          </div>
          {!can(currentUser?.role, "admin") && <p className="mt-2 text-[11px] text-slate-500">{t("settings_security")}</p>}
        </Card>
      )}
    </div>
  );
}
