import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useI18n } from "@/i18n";
import { useSession, can } from "@/store/session";
import { db } from "@/db/schema";
import { uid, num, money, date, datetime, kg } from "@/lib/format";
import { hashPin, randomSalt, maskToken, verifyPin } from "@/domain/security";
import { enqueue, pendingCount, syncCycle, syncConfig, outboxSummary, pullRemote, retryErrors } from "@/domain/sync";
import { closePeriod, reopenPeriod } from "@/domain/closure";
import { exportExcel, downloadJson } from "@/lib/export";
import { importWorkbook, applyImport, importedTotal, type ImportApplyResult, type ImportMapping } from "@/lib/importExcel";
import ShareButton from "@/components/ShareButton";
import { shareText } from "@/lib/share";
import { Card, Tabs, Btn, Field, Input, Select, Badge, Empty, Kpi, Toast, Skeleton } from "@/components/ui";
import {
  IconSettings, IconWarehouse, IconUsers, IconCalculator, IconDatabase, IconCloud, IconSave, IconUserPlus,
  IconKey, IconUpload, IconDownload, IconRefresh, IconClock, IconLock, IconCircleCheck, IconAlert, IconExcel,
  IconImagePlus, IconTrash, IconRocket, IconFingerprint, IconGauge, IconCloudDownload, IconWifi, IconWifiOff,
  IconTimer, IconZap, IconActivity, IconCpu, IconX,
} from "@/components/icons";
import { refreshHot, refreshReference, setFacility, refreshFacility, useData } from "@/store/data";
import * as bio from "@/lib/biometric";
import { processLogoFile } from "@/lib/logo";
import BrandMark from "@/components/BrandMark";
import { usePwa } from "@/lib/pwa";
import { usePerf, startFps, resetPerf, memoryInfo, domNodeCount, perfReport, rateLcp, rateCls, rateInp, rateFps, type Rating } from "@/lib/perf";
import type { AccountingPeriod, AppSettings, Facility, JournalEntry, Party, User, Role } from "@/types";

export default function Settings() {
  const { t, locale } = useI18n();
  const { currentUser } = useSession();
  const [params] = useSearchParams();
  const [tab, setTab] = useState(() => {
    const wanted = params.get("tab") ?? "";
    return ["facility", "users", "accounting", "reference", "sync", "app", "perf"].includes(wanted) ? wanted : "facility";
  });
  const [facility, setFacility] = useState<Facility | null>(null);
  const [users, setUsers] = useState<User[]>([]);
  const [parties, setParties] = useState<Party[]>([]);
  const [journal, setJournal] = useState<JournalEntry[]>([]);
  const [periods, setPeriods] = useState<AccountingPeriod[]>([]);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [pending, setPending] = useState(0);
  const [syncMsg, setSyncMsg] = useState("");
  const [busy, setBusy] = useState<"" | "backup" | "import" | "sync" | "logo" | "pull" | "pin">("");
  const [toast, setToast] = useState<{ tone: "ok" | "warn" | "err"; text: string } | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [newUser, setNewUser] = useState({ username: "", displayName: "", pin: "", role: "data_entry" as Role });
  // «تغيير الرقم السري»: the signed-in user (or an admin for another user)
  // proves the current PIN, then sets a new one (re-hashed with a fresh salt).
  const [pinForm, setPinForm] = useState<{ userId: string; current: string; next: string; confirm: string }>({ userId: "", current: "", next: "", confirm: "" });
  const [reopenReason, setReopenReason] = useState("");
  const [je, setJe] = useState({ description: "", debit: 0, credit: 0, account: "cash" });
  const fileRef = useRef<HTMLInputElement>(null);
  const logoRef = useRef<HTMLInputElement>(null);
  // Branding draft: edits stay local until «حفظ», so the home screen only
  // changes when the user commits them.
  const [logoBusy, setLogoBusy] = useState(false);
  const [outbox, setOutbox] = useState({ pending: 0, error: 0, synced: 0 });
  // Result of the last Excel import — shown under the reference-data buttons.
  const [importReport, setImportReport] = useState<{ mapping: ImportMapping; result: ImportApplyResult } | null>(null);
  const [importError, setImportError] = useState("");
  const [syncLast, setSyncLast] = useState<{ at: number; pushed: number; pulled: number; conflicts: number; mode: string } | null>(null);
  // Biometric unlock (Settings → التطبيق والأمان): availability, binding and
  // the user switch. The PIN is never stored or shown; biometrics only unlock
  // the profile that last signed in with the PIN on this device.
  const [bioSupported, setBioSupported] = useState(false);
  const [bioBinding, setBioBinding] = useState(() => bio.loadBinding());
  const [bioEnabled, setBioEnabled] = useState(() => bio.enabled());
  const [bioBusy, setBioBusy] = useState(false);
  const pwaCanInstall = usePwa((s) => s.canInstall);
  const pwaInstalled = usePwa((s) => s.installed);
  const pwaInstall = usePwa((s) => s.promptInstall);
  const pwaUpdateReady = usePwa((s) => s.updateReady);
  const pwaApplyUpdate = usePwa((s) => s.applyUpdate);
  const pwaOfflineReady = usePwa((s) => s.offlineReady);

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
    outboxSummary().then(setOutbox);
  };
  useEffect(load, []);
  useEffect(() => { bio.available().then(setBioSupported); }, []);

  const toggleBiometric = async (on: boolean) => {
    if (bioBusy) return;
    if (on && !currentUser) { flash("warn", t("biometric_needPin")); return; }
    setBioBusy(true);
    try {
      if (on) {
        const r = await bio.register(
          { id: currentUser!.id, username: currentUser!.username, displayName: currentUser!.displayName },
          { reason: t("biometric_registerPrompt"), cancel: t("cancel") },
        );
        if (!r.ok) {
          if (r.error === "cancelled") return;
          flash(r.error === "unsupported" ? "warn" : "err", t(r.error === "unsupported" ? "biometric_notSupported" : "biometric_failed"));
          return;
        }
        bio.setEnabled(true);
        setBioEnabled(true);
        setBioBinding(r.value);
        flash("ok", t("biometric_enabled"));
      } else {
        bio.clearBinding();
        bio.setEnabled(false);
        setBioEnabled(false);
        setBioBinding(null);
        flash("ok", t("biometric_disabled"));
      }
    } finally {
      setBioBusy(false);
    }
  };

  const saveSettings = async (patch: Partial<AppSettings>) => {
    const cur = settings ?? { id: "singleton" as const, locale: "ar" as const, theme: "dark" as const, facilityId: facility?.id ?? "", deviceId: "dev", autoBackup: true };
    const next = { ...cur, ...patch };
    await db.settings.put(next);
    setSettings(next);
  };

  const saveFacility = async () => {
    if (!facility) return;
    const next: Facility = {
      ...facility,
      name: facility.name.trim() || facility.name,
      description: (facility.description ?? "").trim() || undefined,
      updatedAt: Date.now(),
    };
    await db.facilities.put(next);
    setFacility(next); // home screen + top bar re-brand immediately
    // Queue the profile change for the central server (harmless in local mode).
    try {
      await enqueue("facilities", next.id, "upsert", next);
      setOutbox(await outboxSummary());
    } catch { /* outbox is best-effort */ }
    flash("ok", t("msg_saved"));
  };

  // Logo upload: validate → downscale/compress on-device → preview → saved with «حفظ».
  const onLogoFile = async (file: File) => {
    if (!facility) return;
    setLogoBusy(true);
    try {
      const res = await processLogoFile(file);
      if (!res.ok) {
        flash("err", t(res.error === "type" ? "settings_logoBadType" : res.error === "size" ? "settings_logoTooBig" : "msg_error"));
        return;
      }
      setFacilityDraft(res.dataUrl);
      flash("ok", t("settings_logoPicked"));
    } finally {
      setLogoBusy(false);
      if (logoRef.current) logoRef.current.value = "";
    }
  };

  const setFacilityDraft = (logoDataUrl?: string) => {
    setFacility((f) => (f ? { ...f, logoDataUrl } : f));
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
      // «مزامنة الآن» explicitly retries previously failed events too.
      await retryErrors();
      const r = await syncCycle();
      setSyncMsg(
        `${t("sync_ok")} · ${t("sync_push")}: ${r.pushed}${r.failed ? ` (${t("sync_error")}: ${r.failed})` : ""}` +
        (r.mode === "remote" ? ` · ${t("sync_pull")}: ${r.pulled} · ${t("sync_conflicts")}: ${r.conflicts}` : ""),
      );
      if (r.mode === "remote") {
        setSyncLast({ at: r.at, pushed: r.pushed, pulled: r.pulled, conflicts: r.conflicts, mode: r.mode });
        setSettings(await db.settings.get("singleton") ?? null);
        await refreshHot();
        await refreshFacility();
      }
      setPending(await pendingCount());
      setOutbox(await outboxSummary());
    } finally {
      setBusy("");
    }
  };

  // Pull-only: fetch other devices' changes without pushing the local queue.
  const pullNow = async () => {
    setBusy("pull");
    try {
      const r = await pullRemote();
      if (r.error) {
        flash("err", r.error === "not_configured" ? t("sync_needConfig") : `${t("sync_error")}: ${r.error}`);
      } else {
        setSyncMsg(`${t("sync_pull")}: ${r.applied} · ${t("sync_conflicts")}: ${r.conflicts}`);
        setSyncLast({ at: Date.now(), pushed: 0, pulled: r.applied, conflicts: r.conflicts, mode: "remote" });
        if (r.applied > 0) {
          await refreshHot();
          await refreshFacility();
        }
        setSettings(await db.settings.get("singleton") ?? null);
      }
    } finally {
      setBusy("");
    }
  };

  // ---- change PIN (Settings → Users) -------------------------------------
  // The signed-in user changes their own PIN; an admin may also reset another
  // user's PIN without knowing the old one. Either way the stored hash is
  // re-computed with a fresh salt (the plain PIN is never stored).
  const changePin = async () => {
    const targetId = pinForm.userId || currentUser?.id || "";
    const target = users.find((u) => u.id === targetId);
    if (!target) { flash("warn", t("msg_error")); return; }
    const isSelf = !!currentUser && target.id === currentUser.id;
    const nextPin = pinForm.next.trim();
    if (nextPin.length < 4) { flash("warn", t("pin_tooShort")); return; }
    if (nextPin !== pinForm.confirm.trim()) { flash("warn", t("pin_mismatch")); return; }
    setBusy("pin");
    try {
      if (isSelf) {
        // Prove the current PIN before changing it.
        const ok = await verifyPin(pinForm.current, target.pinSalt, target.pinHash);
        if (!ok) { flash("err", t("pin_wrongCurrent")); return; }
      } else if (!can(currentUser?.role, "admin")) {
        flash("err", t("settings_security")); return;
      }
      const salt = randomSalt();
      const updated: User = { ...target, pinSalt: salt, pinHash: await hashPin(nextPin, salt) };
      await db.users.put(updated);
      try {
        await enqueue("users", updated.id, "upsert", updated);
        setOutbox(await outboxSummary());
      } catch { /* outbox is best-effort */ }
      await db.audit.put({
        id: uid("au-"), at: Date.now(), userId: currentUser?.id ?? "system", action: "pin_change",
        entity: "users", entityId: updated.id,
        detail: isSelf ? "changed own PIN" : `admin reset PIN for ${updated.username}`,
      });
      // Keep the in-memory session in step when the signed-in user changed it.
      if (isSelf) useSession.setState({ currentUser: updated });
      setPinForm({ userId: "", current: "", next: "", confirm: "" });
      flash("ok", t("pin_changed"));
      load();
    } catch {
      flash("err", t("msg_error"));
    } finally {
      setBusy("");
    }
  };

  // Reference workbook (items / suppliers / customers / barcodes) — real rows,
  // shared through the OS share sheet on Android or downloaded on the web.
  const referenceExport = async (share: boolean) => {
    const [allItems, allParties] = await Promise.all([db.items.toArray(), db.parties.toArray()]);
    const items = allItems.map((i) => ({ Code: i.code, Name: i.name, Barcode: i.barcode ?? "", Size: i.defaultSize ?? "", Package: i.defaultPackage ?? "", Unit: i.unit }));
    const suppliers = allParties.filter((p) => p.kind === "supplier").map((p) => ({ Name: p.name, Phone: p.phone ?? "", TaxNo: p.taxNo ?? "", Balance: p.balance }));
    const customers = allParties.filter((p) => p.kind === "customer").map((p) => ({ Name: p.name, Phone: p.phone ?? "", TaxNo: p.taxNo ?? "", Balance: p.balance }));
    const barcodes = allItems.filter((i) => i.barcode).map((i) => ({ Barcode: i.barcode, Item: i.name, Code: i.code }));
    const res = await exportExcel("reference.xlsx", [
      { name: "Items", rows: items }, { name: "Suppliers", rows: suppliers },
      { name: "Customers", rows: customers }, { name: "Barcodes", rows: barcodes },
    ], { title: t("settings_reference") });
    if (!share) {
      const key = res.status === "shared" ? "share_ok" : res.status === "saved" ? "share_saved" : res.status === "cancelled" ? "share_cancelled" : res.status === "unavailable" ? "share_unavailable" : "share_failed";
      flash(res.status === "shared" || res.status === "saved" ? "ok" : res.status === "cancelled" ? "warn" : "err", t(key));
    }
    return res;
  };

  // Backup: stream table rows collection-by-collection with cursors instead of
  // materialising everything in memory at once, then hand off to a download.
  const backup = async () => {
    setBusy("backup");
    try {
      const tables = {
        // Facility branding (name/description/logo) and settings travel with
        // the backup so a restore keeps the same identity.
        facilities: db.facilities, settings: db.settings,
        vouchers: db.vouchers, voucherLines: db.voucherLines, inventory: db.inventory, journal: db.journal,
      } as const;
      const data: Record<string, unknown> = { exportedAt: new Date().toISOString(), schema: 1 };
      for (const [name, table] of Object.entries(tables)) {
        const rows: unknown[] = [];
        await table.each((row: unknown) => { rows.push(row); });
        data[name] = rows;
      }
      const res = await downloadJson(`lulua-backup-${new Date().toISOString().slice(0, 10)}.json`, data);
      const key = res.status === "shared" ? "share_ok" : res.status === "saved" ? "msg_saved" : res.status === "cancelled" ? "share_cancelled" : res.status === "unavailable" ? "share_unavailable" : "share_failed";
      flash(res.status === "shared" || res.status === "saved" ? "ok" : res.status === "cancelled" ? "warn" : "err", t(key));
    } catch {
      flash("err", t("msg_error"));
    } finally {
      setBusy("");
    }
  };

  // Import from Excel: parse → map → upsert (items / suppliers / customers),
  // then refresh the shared cache so every screen sees the new rows at once.
  // A report is kept on screen so the user can confirm what was imported.
  const importFile = async (file: File) => {
    setBusy("import");
    setImportError("");
    setImportReport(null);
    try {
      const mapping = await importWorkbook(file);
      if (mapping.rows.length === 0) {
        setImportError(t("import_empty"));
        flash("warn", t("import_empty"));
        return;
      }
      const result = await applyImport(mapping);
      await refreshReference();
      // Stock-sheet imports also write vouchers + inventory: refresh those too
      // so the dashboard/report numbers are current without a reload.
      if (result.vouchersAdded > 0) await refreshHot();
      setImportReport({ mapping, result });
      const total = importedTotal(result);
      flash(result.skipped > 0 && total === 0 ? "warn" : "ok", `${t("import_done")} · ${num(total, locale)}`);
    } catch (e) {
      setImportError(t("import_failed"));
      flash("err", t("import_failed"));
      // Keep the reason in the console for debugging (never shown raw to users).
      console.warn("excel import failed", e);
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
          { id: "app", label: t("settings_app"), icon: <IconFingerprint size={14} /> },
          { id: "perf", label: t("perf_title"), icon: <IconGauge size={14} /> },
        ]}
      />

      {!loaded && <Card><Skeleton rows={4} /></Card>}

      {loaded && tab === "facility" && (
        <div className="animate-enter space-y-4">
          {facility ? (
            <>
              {/* Branding block: what the home screen shows (logo, name, description). */}
              <Card>
                <div className="mb-3 flex items-center justify-between gap-2">
                  <h2 className="text-sm font-bold text-slate-800 dark:text-slate-100">{t("settings_brandPreview")}</h2>
                  <span className="text-[11px] text-slate-400">{t("settings_profile")}</span>
                </div>
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
                  <div className="flex flex-col items-center gap-2">
                    <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">{t("settings_logo")}</span>
                    <BrandMark facility={facility} size="lg" className="shadow-md" />
                    <div className="flex flex-wrap justify-center gap-1.5">
                      <Btn
                        size="sm" variant="ghost" icon={<IconImagePlus />} loading={logoBusy}
                        onClick={() => logoRef.current?.click()}
                      >
                        {facility.logoDataUrl ? t("settings_logoReplace") : t("settings_logoUpload")}
                      </Btn>
                      {facility.logoDataUrl && (
                        <Btn size="sm" variant="soft" icon={<IconTrash />} onClick={() => setFacilityDraft(undefined)}>
                          {t("settings_logoRemove")}
                        </Btn>
                      )}
                    </div>
                    <input
                      ref={logoRef} type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" className="hidden"
                      onChange={(e) => e.target.files?.[0] && onLogoFile(e.target.files[0])}
                    />
                    <p className="max-w-44 text-center text-[10px] leading-tight text-slate-400">{t("settings_logoHint")}</p>
                  </div>
                  <div className="grid flex-1 grid-cols-1 gap-2 sm:grid-cols-2">
                    <div className="sm:col-span-2">
                      <Field label={t("facility")}>
                        <Input value={facility.name} onChange={(e) => setFacility({ ...facility, name: e.target.value })} />
                      </Field>
                    </div>
                    <div className="sm:col-span-2">
                      <Field label={t("settings_description")} hint={t("settings_descriptionHint")}>
                        <textarea
                          rows={2}
                          value={facility.description ?? ""}
                          onChange={(e) => setFacility({ ...facility, description: e.target.value })}
                          placeholder={t("settings_descriptionHint")}
                          className="w-full resize-y rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm text-slate-800 outline-none transition-colors duration-150 placeholder:text-slate-400 focus:border-teal-500 focus:ring-2 focus:ring-teal-500/20 dark:border-slate-600/70 dark:bg-slate-900/60 dark:text-slate-100 dark:placeholder:text-slate-500"
                        />
                      </Field>
                    </div>
                    <Field label={t("settings_logoTextLabel")}>
                      <Input value={facility.logoText ?? ""} onChange={(e) => setFacility({ ...facility, logoText: e.target.value })} placeholder="لؤلؤة المهرة" />
                    </Field>
                    <Field label={t("settings_country")}>
                      <Input value={facility.country} onChange={(e) => setFacility({ ...facility, country: e.target.value })} />
                    </Field>
                    <Field label={t("settings_governorate")}><Input value={facility.governorate} onChange={(e) => setFacility({ ...facility, governorate: e.target.value })} /></Field>
                    <Field label={t("settings_district")}><Input value={facility.district} onChange={(e) => setFacility({ ...facility, district: e.target.value })} /></Field>
                    <Field label={t("settings_phone")}><Input value={facility.phone} onChange={(e) => setFacility({ ...facility, phone: e.target.value })} /></Field>
                    <Field label={t("settings_operationDate")}><Input type="date" value={facility.operationDate} onChange={(e) => setFacility({ ...facility, operationDate: e.target.value })} /></Field>
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-200/70 pt-3 dark:border-slate-700/50">
                  <Btn icon={<IconSave />} onClick={saveFacility}>{t("save")}</Btn>
                  <span className="text-[11px] text-slate-400">{t("settings_descriptionHint")}</span>
                </div>
              </Card>
            </>
          ) : <Card><Empty text={t("empty")} icon={<IconWarehouse size={22} />} /></Card>}
        </div>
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
              <div key={u.id} className="flex flex-wrap items-center gap-2 rounded-lg bg-slate-100 px-2.5 py-1.5 text-xs dark:bg-slate-800/50">
                <span className="flex h-6 w-6 items-center justify-center rounded-full bg-teal-600/15 text-[10px] font-bold text-teal-600 dark:text-teal-300">
                  {u.displayName.slice(0, 1)}
                </span>
                <span className="font-semibold text-slate-700 dark:text-slate-200">{u.displayName}</span>
                <span className="text-slate-400">{u.username}</span>
                <Badge tone={u.role === "admin" ? "warn" : "info"}>{t(`role_${u.role}`)}</Badge>
                <span className="text-slate-500">{date(u.createdAt, locale)}</span>
                {(u.id === currentUser?.id || can(currentUser?.role, "admin")) && (
                  <Btn
                    variant="ghost" size="sm" icon={<IconKey />} className="ms-auto"
                    onClick={() => setPinForm({ userId: u.id, current: "", next: "", confirm: "" })}
                  >
                    {t("pin_change")}
                  </Btn>
                )}
              </div>
            ))}
          </div>
        </Card>
      )}

      {loaded && tab === "users" && (
        <Card className="animate-enter">
          <h2 className="mb-2 flex items-center gap-1.5 text-sm font-bold text-slate-800 dark:text-slate-100">
            <IconKey size={15} className="text-teal-500" />{t("pin_change")}
          </h2>
          {(() => {
            const targetId = pinForm.userId || currentUser?.id || "";
            const target = users.find((u) => u.id === targetId);
            const isSelf = !!currentUser && target?.id === currentUser.id;
            const admin = can(currentUser?.role, "admin");
            if (!target) return <Empty text={t("empty")} />;
            if (!isSelf && !admin) {
              return <p className="text-[11px] text-slate-500">{t("pin_changeOwnOnly")}</p>;
            }
            return (
              <>
                <div className="mb-2 flex flex-wrap items-center gap-2 text-xs">
                  <span className="text-slate-500">{t("pin_forUser")}:</span>
                  <Select
                    value={targetId}
                    onChange={(e) => setPinForm({ userId: e.target.value, current: "", next: "", confirm: "" })}
                    className="w-auto"
                  >
                    {users
                      .filter((u) => u.id === currentUser?.id || admin)
                      .map((u) => (
                        <option key={u.id} value={u.id}>{u.displayName} ({u.username})</option>
                      ))}
                  </Select>
                  {!isSelf && <Badge tone="warn">{t("pin_adminReset")}</Badge>}
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  {isSelf && (
                    <Field label={t("pin_current")}>
                      <Input
                        name="pin-current" type="password" inputMode="numeric" autoComplete="current-password"
                        value={pinForm.current}
                        onChange={(e) => setPinForm({ ...pinForm, current: e.target.value })}
                      />
                    </Field>
                  )}
                  <Field label={t("pin_new")} hint={t("pin_hint")}>
                    <Input
                      name="pin-new" type="password" inputMode="numeric" autoComplete="new-password"
                      value={pinForm.next}
                      onChange={(e) => setPinForm({ ...pinForm, next: e.target.value })}
                    />
                  </Field>
                  <Field label={t("pin_confirm")}>
                    <Input
                      name="pin-confirm" type="password" inputMode="numeric" autoComplete="new-password"
                      value={pinForm.confirm}
                      onChange={(e) => setPinForm({ ...pinForm, confirm: e.target.value })}
                      onKeyDown={(e) => e.key === "Enter" && changePin()}
                    />
                  </Field>
                </div>
                <Btn className="mt-2" icon={<IconKey />} loading={busy === "pin"} onClick={changePin}>{t("pin_change")}</Btn>
              </>
            );
          })()}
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
        <div className="animate-enter space-y-4">
          <Card>
            <div className="flex flex-wrap gap-2">
              <Btn variant="teal" icon={<IconExcel />} onClick={() => { void referenceExport(false); }}>{t("export")} Excel</Btn>
              <Btn variant="ghost" icon={<IconUpload />} loading={busy === "import"} onClick={() => fileRef.current?.click()}>{t("import_excel")}</Btn>
              <input
                ref={fileRef} type="file" accept=".xlsx,.xls,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,text/csv"
                className="hidden" onChange={(e) => e.target.files?.[0] && importFile(e.target.files[0])}
              />
              <Btn variant="ghost" icon={<IconDownload />} loading={busy === "backup"} onClick={backup}>{t("settings_backup")}</Btn>
              <ShareButton
                label={t("share")}
                action={async () => referenceExport(true)}
              />
            </div>
            <p className="mt-2 text-[11px] text-slate-500">{t("ref_items")} · {t("ref_suppliers")} · {t("ref_customers")} · {t("ref_barcodes")}</p>
            <p className="mt-1 text-[11px] text-slate-400">{t("import_hint")}</p>
          </Card>

          {importError && (
            <Card className="border-rose-500/30">
              <p className="flex items-center gap-1.5 text-xs font-semibold text-rose-600 dark:text-rose-300">
                <IconAlert size={14} />{importError}
              </p>
            </Card>
          )}

          {importReport && (
            <Card>
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <h2 className="flex items-center gap-1.5 text-sm font-bold text-slate-800 dark:text-slate-100">
                  <IconCircleCheck size={15} className="text-teal-500" />{t("import_done")}
                </h2>
                <Btn variant="ghost" size="sm" icon={<IconX />} onClick={() => setImportReport(null)}>{t("close")}</Btn>
              </div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <Kpi tone="teal" label={t("import_items")} value={num(importReport.result.itemsAdded, locale)} sub={`+ ${num(importReport.result.itemsUpdated, locale)} ${t("import_updated")}`} />
                <Kpi tone="sky" label={t("ref_suppliers")} value={num(importReport.result.suppliersAdded, locale)} sub={`+ ${num(importReport.result.suppliersUpdated, locale)} ${t("import_updated")}`} />
                <Kpi tone="violet" label={t("ref_customers")} value={num(importReport.result.customersAdded, locale)} sub={`+ ${num(importReport.result.customersUpdated, locale)} ${t("import_updated")}`} />
                <Kpi tone={importReport.result.skipped > 0 ? "amber" : "teal"} label={t("import_skipped")} value={num(importReport.result.skipped, locale)} />
                {importReport.result.vouchersAdded > 0 && (
                  <>
                    <Kpi tone="teal" label={t("import_vouchers")} value={num(importReport.result.vouchersAdded, locale)} sub={importReport.result.voucherNumbers.slice(0, 3).join(" · ")} />
                    <Kpi tone="amber" label={t("import_qty")} value={kg(importReport.result.qtyImported, locale)} />
                  </>
                )}
              </div>
              <p className="mt-3 text-[11px] text-slate-500">
                {t("import_sheets")}: {importReport.mapping.sheets.join(" · ") || "—"}
              </p>
              {importReport.mapping.skippedSheets.length > 0 && (
                <p className="mt-1 text-[11px] text-amber-600 dark:text-amber-300">
                  {t("import_skippedSheets")}: {importReport.mapping.skippedSheets.join(" · ")}
                </p>
              )}
              {importReport.result.itemsAdded + importReport.result.itemsUpdated > 0 && (
                <p className="mt-2 text-[11px] text-teal-600 dark:text-teal-400">{t("import_visibleHint")}</p>
              )}
              {importReport.result.vouchersAdded > 0 && (
                <p className="mt-2 text-[11px] text-teal-600 dark:text-teal-400">{t("import_stockHint")}</p>
              )}
            </Card>
          )}
        </div>
      )}

      {loaded && tab === "sync" && (() => {
        const remote = !!syncConfig(settings);
        return (
          <Card className="animate-enter">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Kpi tone={pending > 0 ? "amber" : "teal"} icon={pending > 0 ? <IconAlert size={18} /> : <IconCircleCheck size={18} />} label={t("sync_state")} value={pending > 0 ? t("sync_pending") : t("sync_ok")} />
              <Kpi tone="sky" icon={<IconCloud size={18} />} label={t("sync_pending")} value={num(pending, locale)} />
              <Kpi tone={remote ? "teal" : "violet"} icon={remote ? <IconWifi size={18} /> : <IconWifiOff size={18} />} label={t("sync_mode")} value={remote ? t("sync_mode_real") : t("sync_mode_local")} />
              <Kpi tone="violet" icon={<IconClock size={18} />} label={t("sync_last")} value={settings?.lastSyncAt ? datetime(settings.lastSyncAt, locale) : t("sync_never")} />
            </div>
            <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
              <Field label={t("settings_serverUrl")} hint={t("sync_modeHint")}>
                <Input value={settings?.serverUrl ?? ""} onChange={(e) => saveSettings({ serverUrl: e.target.value })} placeholder="https://…" />
              </Field>
              <Field label={t("settings_syncToken")}>
                <Input value={settings?.syncToken ?? ""} onChange={(e) => saveSettings({ syncToken: e.target.value })} placeholder={maskToken(settings?.syncToken)} />
              </Field>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Btn icon={<IconRefresh />} loading={busy === "sync"} onClick={syncNow}>{t("sync_now")}</Btn>
              <Btn variant="ghost" icon={<IconCloudDownload />} loading={busy === "pull"} disabled={!remote} onClick={pullNow}>{t("sync_pull")}</Btn>
              {syncMsg && <span className="text-xs text-teal-600 dark:text-teal-400">{syncMsg}</span>}
            </div>
            <div className="mt-3 grid grid-cols-3 gap-2 text-center text-[11px] text-slate-500">
              <div className="rounded-lg bg-slate-100 px-2 py-1.5 dark:bg-slate-800/50">
                <div className="font-semibold text-slate-700 tabular-nums dark:text-slate-200">{num(outbox.pending, locale)}</div>{t("sync_pending")}
              </div>
              <div className="rounded-lg bg-slate-100 px-2 py-1.5 dark:bg-slate-800/50">
                <div className="font-semibold text-slate-700 tabular-nums dark:text-slate-200">{num(outbox.error, locale)}</div>{t("sync_error")}
              </div>
              <div className="rounded-lg bg-slate-100 px-2 py-1.5 dark:bg-slate-800/50">
                <div className="font-semibold text-slate-700 tabular-nums dark:text-slate-200">{num(outbox.synced, locale)}</div>{t("sync_ok")}
              </div>
            </div>
            {syncLast && (
              <p className="mt-2 text-[11px] text-slate-500">
                {t("sync_last")}: {datetime(syncLast.at, locale)} · {t("sync_push")}: {num(syncLast.pushed, locale)} · {t("sync_pull")}: {num(syncLast.pulled, locale)} · {t("sync_conflicts")}: {num(syncLast.conflicts, locale)}
              </p>
            )}
            {remote && settings?.syncCursor && (
              <p className="mt-1 truncate text-[10px] text-slate-400">cursor: {settings.syncCursor}</p>
            )}
            {!can(currentUser?.role, "admin") && <p className="mt-2 text-[11px] text-slate-500">{t("settings_security")}</p>}
          </Card>
        );
      })()}

      {loaded && tab === "app" && (
        <div className="animate-enter space-y-4">
          {/* Progressive web app: install + versioned update + offline state */}
          <Card>
            <h2 className="mb-2 flex items-center gap-1.5 text-sm font-bold text-slate-800 dark:text-slate-100">
              <IconRocket size={15} className="text-teal-500" />{t("install_app")}
            </h2>
            <div className="flex flex-wrap items-center gap-2">
              {pwaInstalled ? (
                <Badge tone="ok" icon={<IconCircleCheck size={12} />}>{t("install_done")}</Badge>
              ) : pwaCanInstall ? (
                <Btn icon={<IconRocket />} onClick={() => void pwaInstall()}>{t("install_app")}</Btn>
              ) : (
                <Badge tone="muted">{t("install_appHint")}</Badge>
              )}
              <Badge tone={pwaOfflineReady ? "ok" : "warn"} icon={pwaOfflineReady ? <IconCircleCheck size={12} /> : <IconAlert size={12} />}>
                {pwaOfflineReady ? t("offline_ready") : t("offline_notReady")}
              </Badge>
              {pwaUpdateReady && (
                <Btn variant="teal" icon={<IconRefresh />} onClick={pwaApplyUpdate}>{t("update_reload")}</Btn>
              )}
            </div>
            <p className="mt-2 text-[11px] text-slate-500">{t("install_iosHint")}</p>
          </Card>

          {/* Security: fingerprint unlock (on/off) + PIN change */}
          <Card>
            <h2 className="mb-2 flex items-center gap-1.5 text-sm font-bold text-slate-800 dark:text-slate-100">
              <IconFingerprint size={15} className="text-teal-500" />{t("settings_security")}
            </h2>
            <div className="flex flex-wrap items-center gap-2">
              {bioSupported ? (
                <>
                  <label
                    className={`flex cursor-pointer items-center gap-2 rounded-xl border px-2.5 py-1.5 text-xs transition-colors ${
                      bioEnabled
                        ? "border-teal-500/50 bg-teal-500/10 text-teal-700 dark:text-teal-300"
                        : "border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-700/60 dark:bg-slate-800/40 dark:text-slate-300"
                    }`}
                  >
                    <input
                      type="checkbox"
                      className="h-4 w-4 accent-teal-600"
                      checked={bioEnabled}
                      disabled={bioBusy}
                      onChange={(e) => { void toggleBiometric(e.target.checked); }}
                    />
                    <span className="font-semibold">{t("biometric_setup")}</span>
                  </label>
                  {bioEnabled && bioBinding && (
                    <Badge tone="ok" icon={<IconCircleCheck size={12} />}>
                      {t("biometric_enabled")} · {bioBinding.displayName || bioBinding.username}
                    </Badge>
                  )}
                  {bioEnabled && !bioBinding && (
                    <Badge tone="info">{t("biometric_afterLogin")}</Badge>
                  )}
                </>
              ) : (
                <Badge tone="muted" icon={<IconAlert size={12} />}>{t("biometric_notSupported")}</Badge>
              )}
            </div>
            <p className="mt-2 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">{t("biometric_hint")}</p>
            <div className="mt-3 border-t border-slate-200/70 pt-3 dark:border-slate-700/50">
              <p className="mb-2 text-xs leading-relaxed text-slate-600 dark:text-slate-300">{t("pin_securityNote")}</p>
              <Btn variant="ghost" icon={<IconKey />} onClick={() => { setTab("users"); setPinForm({ userId: currentUser?.id ?? "", current: "", next: "", confirm: "" }); }}>
                {t("pin_change")}
              </Btn>
            </div>
          </Card>
        </div>
      )}

      {loaded && tab === "perf" && (
        <PerfPanel />
      )}

      {toast && (
        <div className="pointer-events-none fixed inset-x-0 bottom-24 z-50 flex justify-center px-4">
          <Toast tone={toast.tone}>{toast.text}</Toast>
        </div>
      )}
    </div>
  );
}


// ---------------------------------------------------------------------------
// Performance panel (tab «لوحة الأداء»): real measurements from this device.
// Renders live FPS while visible, Core Web Vitals collected via
// PerformanceObserver (see src/lib/perf.ts), JS heap (Chromium only) and the
// dataset sizes / cache load time from the shared store.
// ---------------------------------------------------------------------------
function PerfPanel() {
  const { t, locale } = useI18n();
  const perf = usePerf();
  const loadMs = useData((s) => s.loadMs);
  const vouchers = useData((s) => s.vouchers.length);
  const inventory = useData((s) => s.inventory.length);
  const [copied, setCopied] = useState(false);
  const [domNodes, setDomNodes] = useState(0);

  useEffect(() => {
    const stop = startFps();
    const id = setInterval(() => setDomNodes(domNodeCount()), 2000);
    setDomNodes(domNodeCount());
    return () => { stop(); clearInterval(id); };
  }, []);

  const mem = memoryInfo();
  const rateTone = (r: Rating | null) => (r === "good" ? "ok" : r === "warn" ? "warn" : r === "bad" ? "bad" : "muted") as "ok" | "warn" | "bad" | "muted";
  const rateLabel = (r: Rating | null) => (r ? t(`perf_${r}`) : "—");

  const copyReport = async () => {
    const report = perfReport({ ui_load_ms: loadMs, vouchers, inventory_rows: inventory });
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(report);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      } else {
        await downloadJson("perf-report.json", JSON.parse(report));
      }
    } catch { /* clipboard denied — ignore */ }
  };

  const fmt = (v: number | null | undefined, unit: string) => (v == null ? "—" : `${num(v, locale)}${unit}`);

  return (
    <div className="animate-enter space-y-4">
      <div className="stagger grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Kpi tone="teal" icon={<IconGauge size={18} />} label={t("perf_fps")} value={fmt(perf.fps || null, "")} sub={rateLabel(rateFps(perf.fps))} />
        <Kpi tone="sky" icon={<IconTimer size={18} />} label={t("perf_frame")} value={fmt(perf.frameMs || null, " ms")} />
        <Kpi tone="amber" icon={<IconZap size={18} />} label={t("perf_lcp")} value={fmt(perf.lcp, " ms")} sub={rateLabel(rateLcp(perf.lcp))} />
        <Kpi tone="violet" icon={<IconActivity size={18} />} label={t("perf_cls")} value={num(perf.cls, locale)} sub={rateLabel(rateCls(perf.cls))} />
        <Kpi tone="rose" icon={<IconCpu size={18} />} label={t("perf_inp")} value={fmt(perf.inp, " ms")} sub={rateLabel(rateInp(perf.inp))} />
        <Kpi tone="teal" icon={<IconWifi size={18} />} label={t("perf_ttfb")} value={fmt(perf.ttfb, " ms")} />
        <Kpi tone="sky" icon={<IconDatabase size={18} />} label={t("perf_uiLoad")} value={fmt(loadMs || null, " ms")} />
        <Kpi tone="violet" icon={<IconCpu size={18} />} label={t("perf_dom")} value={num(domNodes, locale)} />
      </div>

      <Card>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <div className="rounded-lg bg-slate-100 px-3 py-2 dark:bg-slate-800/50">
            <div className="text-[11px] text-slate-500">{t("perf_records")}</div>
            <div className="text-lg font-bold tabular-nums text-slate-800 dark:text-slate-100">{num(inventory, locale)}</div>
          </div>
          <div className="rounded-lg bg-slate-100 px-3 py-2 dark:bg-slate-800/50">
            <div className="text-[11px] text-slate-500">{t("perf_vouchers")}</div>
            <div className="text-lg font-bold tabular-nums text-slate-800 dark:text-slate-100">{num(vouchers, locale)}</div>
          </div>
          <div className="rounded-lg bg-slate-100 px-3 py-2 dark:bg-slate-800/50">
            <div className="text-[11px] text-slate-500">{t("perf_mem")}</div>
            <div className="text-lg font-bold tabular-nums text-slate-800 dark:text-slate-100">
              {mem ? `${Math.round(mem.used / 1048576)} / ${Math.round(mem.total / 1048576)} MB` : "—"}
            </div>
          </div>
          <div className="rounded-lg bg-slate-100 px-3 py-2 dark:bg-slate-800/50">
            <div className="text-[11px] text-slate-500">{t("perf_nav")}</div>
            <div className="text-lg font-bold tabular-nums text-slate-800 dark:text-slate-100">
              {perf.navs.length ? `${num(perf.navs[0].ms, locale)} ms` : "—"}
            </div>
          </div>
        </div>
        {perf.navs.length > 0 && (
          <div className="mt-2 space-y-1">
            {perf.navs.slice(0, 6).map((n, i) => (
              <div key={`${n.at}-${i}`} className="flex items-center justify-between text-[11px] text-slate-500">
                <span className="truncate">{n.path}</span>
                <span className="tabular-nums">{num(n.ms, locale)} ms</span>
              </div>
            ))}
          </div>
        )}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Btn variant="teal" size="sm" icon={<IconSave />} onClick={copyReport}>{copied ? t("perf_copied") : t("perf_copy")}</Btn>
          <ShareButton
            size="sm"
            variant="ghost"
            label={t("share")}
            action={() => shareText(perfReport({ ui_load_ms: loadMs, vouchers, inventory_rows: inventory }), { title: t("perf_title"), dialogTitle: t("perf_title") })}
          />
          <Btn variant="ghost" size="sm" icon={<IconRefresh />} onClick={resetPerf}>{t("perf_reset")}</Btn>
          <span className="text-[11px] text-slate-400">{t("perf_hint")}</span>
        </div>
        <p className="mt-2 text-[11px] text-slate-400">{t("perf_good")} ≤ 2500ms · {t("perf_warn")} ≤ 4000ms · {t("perf_bad")} &gt; 4000ms</p>
      </Card>
    </div>
  );
}
