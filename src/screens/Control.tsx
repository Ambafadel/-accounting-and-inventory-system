import { useEffect, useMemo, useState } from "react";
import { useI18n } from "@/i18n";
import { db } from "@/db/schema";
import { kg, num, date } from "@/lib/format";
import { Card, Tabs, Badge, Empty, Btn, Input, Field, SeverityIcon, Toast } from "@/components/ui";
import AlertFixModal from "@/components/AlertFixModal";
import ShareButton from "@/components/ShareButton";
import {
  IconShield, IconClipboardCheck, IconHistory, IconLayers, IconSnowflake, IconAlert, IconCheckCheck,
} from "@/components/icons";
import { exportPdf } from "@/lib/export";
import type { AlertItem } from "@/types";
import { useSession, can } from "@/store/session";
import { uid } from "@/lib/format";
import { enqueue } from "@/domain/sync";
import { refreshHot, useData } from "@/store/data";
import { closeVoucherApprovalLimit } from "@/domain/closure";
import { rebuildDerived } from "@/domain/derived";
import type { StockMovement } from "@/types";

// Approval threshold (kg) above which a count difference needs a supervisor.
const COUNT_APPROVAL_LIMIT_KG = 100;

export default function Control() {
  const { t, locale } = useI18n();
  const [tab, setTab] = useState("ledger");
  const inventory = useData((s) => s.inventory);
  const batches = useData((s) => s.batches);
  const items = useData((s) => s.items);
  const alerts = useData((s) => s.alerts);
  const [movements, setMovements] = useState<StockMovement[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [blind, setBlind] = useState(false);
  const [unmatchedOnly, setUnmatchedOnly] = useState(false);
  const [msg, setMsg] = useState("");
  const [limit, setLimit] = useState(50);
  const [fixAlert, setFixAlert] = useState<AlertItem | null>(null);
  const { currentUser } = useSession();

  const load = () => {
    db.movements.orderBy("at").reverse().limit(60).toArray().then(setMovements);
  };

  useEffect(() => {
    if (!useData.getState().ready) void useData.getState().load();
    load();
  }, []);

  const itemName = (id: string) => items.find((i) => i.id === id)?.name ?? id;

  const diffs = useMemo(() => {
    return inventory
      .map((r) => ({ row: r, counted: counts[r.key], diff: (counts[r.key] ?? r.qty) - r.qty }))
      .filter((d) => (unmatchedOnly ? d.diff !== 0 : true));
  }, [inventory, counts, unmatchedOnly]);

  const netDiff = diffs.reduce((s, d) => s + d.diff, 0);
  const countedRows = diffs.filter((d) => counts[d.row.key] !== undefined && Math.abs(d.diff) > 1e-9);

  // Approve the count sheet: write an adjustment per count line to the stock
  // ledger, update the on-hand balance and leave an audit trail. Counts above
  // the approval limit are rejected (supervisor approval required).
  const approveCount = async () => {
    if (!currentUser) return;
    if (!can(currentUser.role, "post")) { setMsg(t("msg_error")); return; }
    if (countedRows.length === 0) { setMsg(t("empty")); return; }
    const maxDiff = Math.max(...countedRows.map((d) => Math.abs(d.diff)));
    const approval = await closeVoucherApprovalLimit(maxDiff, COUNT_APPROVAL_LIMIT_KG);
    if (!approval.ok) {
      setMsg(`${t("control_approve")} — ${t("control_summary")} (${num(maxDiff, locale)} kg > ${num(COUNT_APPROVAL_LIMIT_KG, locale)} kg)`);
      return;
    }
    const now = Date.now();
    // One write transaction for the whole count sheet (was one transaction per line).
    await db.transaction("rw", db.inventory, db.movements, db.outbox, db.audit, async () => {
      for (const { row, counted, diff } of countedRows) {
        const target = Number(counted);
        await db.inventory.put({ ...row, qty: target, updatedAt: now });
        const mv = {
          id: uid("mv-"), voucherId: "COUNT", type: "count" as const, itemId: row.itemId, size: row.size,
          packageType: row.packageType, warehouseId: row.warehouseId, location: row.location,
          batchNo: row.batchNo, delta: diff, balanceAfter: target, at: now, note: "inventory count",
        };
        await db.movements.add(mv);
        await enqueue("stock_movements", mv.id, "upsert", mv);
      }
      await db.audit.put({
        id: uid("au-"), at: now, userId: currentUser.id, action: "count", entity: "inventory",
        entityId: "count-sheet", detail: `count adjusted ${countedRows.length} line(s), net ${netDiff}`,
      });
    });
    await rebuildDerived();
    setCounts({});
    setMsg(t("msg_saved"));
    await refreshHot();
    load();
  };

  const fefo = useMemo(
    () => [...batches].filter((b) => b.expiryDate).sort((a, b) => (a.expiryDate ?? "").localeCompare(b.expiryDate ?? "")),
    [batches],
  );

  return (
    <div className="space-y-4">
      <h1 className="flex items-center gap-2 text-lg font-bold text-slate-800 dark:text-slate-100">
        <IconShield size={18} className="text-teal-500" />
        {t("control_title")}
      </h1>
      <Tabs
        active={tab} onChange={setTab}
        tabs={[
          { id: "inventory", label: t("control_inventory"), icon: <IconClipboardCheck size={14} /> },
          { id: "ledger", label: t("control_ledger"), icon: <IconHistory size={14} /> },
          { id: "batches", label: t("control_batches"), icon: <IconLayers size={14} /> },
          { id: "fefo", label: t("control_fefo"), icon: <IconSnowflake size={14} /> },
          { id: "exceptions", label: t("control_exceptions"), icon: <IconAlert size={14} /> },
        ]}
      />

      {tab === "inventory" && (
        <Card>
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
              <input type="checkbox" checked={blind} onChange={(e) => setBlind(e.target.checked)} />
              {t("control_blind")}
            </label>
            <label className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
              <input type="checkbox" checked={unmatchedOnly} onChange={(e) => setUnmatchedOnly(e.target.checked)} />
              {t("control_unmatchedOnly")}
            </label>
            <span className="ms-auto text-xs text-slate-400">
              {t("control_summary")}: {num(diffs.length, locale)} / {num(diffs.filter((d) => d.diff !== 0).length, locale)} / {kg(netDiff, locale)}
            </span>
          </div>
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <Btn icon={<IconCheckCheck />} onClick={approveCount} disabled={countedRows.length === 0}>{t("control_approve")} ({countedRows.length})</Btn>
            <ShareButton
              size="sm"
              variant="ghost"
              label={t("share")}
              action={() => exportPdf(
                `inventory-${new Date().toISOString().slice(0, 10)}.pdf`,
                t("control_inventory"),
                [t("entry_item"), t("entry_batch"), t("entry_size"), t("entry_package"), t("entry_qty")],
                diffs.map((d) => [itemName(d.row.itemId), d.row.batchNo, d.row.size, d.row.packageType, kg(d.row.qty, locale)]),
              )}
            />
            {msg && <Toast tone={msg.includes("—") ? "warn" : "ok"}>{msg}</Toast>}
          </div>
          <div className="space-y-1">
            {diffs.slice(0, limit).map(({ row, counted, diff }) => (
              <div key={row.key} className="animate-enter flex flex-wrap items-center gap-2 rounded-lg bg-slate-100 px-2.5 py-1.5 text-xs transition-colors hover:bg-slate-200/60 dark:bg-slate-800/50 dark:hover:bg-slate-800">
                <span className="min-w-32 flex-1 font-semibold text-slate-700 dark:text-slate-200">
                  {itemName(row.itemId)} · {row.batchNo} · {row.stage === "packed" ? t("summary_packedStock") : t("summary_rawStock")}
                </span>
                {!blind && <span className="text-slate-400">{t("entry_qty")}: {kg(row.qty, locale)}</span>}
                {blind && counted !== undefined && <Badge tone="info">{kg(counted, locale)}</Badge>}
                <Field label={t("control_inventory")}>
                  <Input
                    type="number" className="w-24"
                    value={counted ?? ""}
                    onChange={(e) => setCounts((c) => ({ ...c, [row.key]: Number(e.target.value) }))}
                  />
                </Field>
                {!blind && diff !== 0 && <Badge tone={diff > 0 ? "warn" : "bad"}>{diff > 0 ? "+" : ""}{kg(diff, locale)}</Badge>}
              </div>
            ))}
            {diffs.length === 0 && <Empty text={t("empty")} icon={<IconClipboardCheck size={22} />} />}
            {diffs.length > limit && (
              <div className="pt-2 text-center">
                <Btn variant="soft" size="sm" onClick={() => setLimit((n) => n + 50)}>
                  {t("showMore")} · {num(diffs.length - limit, locale)}
                </Btn>
              </div>
            )}
          </div>
        </Card>
      )}

      {tab === "ledger" && (
        <Card>
          <div className="mb-2 flex justify-end">
            <ShareButton
              size="sm"
              variant="ghost"
              label={t("share")}
              action={() => exportPdf(
                `ledger-${new Date().toISOString().slice(0, 10)}.pdf`,
                t("stock_lastMovements"),
                [t("entry_date"), t("entry_item"), t("entry_batch"), t("entry_qty")],
                movements.map((m) => [date(m.at, locale), itemName(m.itemId), m.batchNo, kg(m.delta, locale)]),
              )}
            />
          </div>
          {movements.length === 0 ? <Empty text={t("empty")} /> : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-slate-500">
                    <th className="py-1 text-start">{t("entry_date")}</th>
                    <th className="py-1 text-start">{t("entry_item")}</th>
                    <th className="py-1 text-start">{t("entry_batch")}</th>
                    <th className="py-1 text-start">{t("entry_qty")}</th>
                    <th className="py-1 text-start">{t("stock_lastMovements")}</th>
                  </tr>
                </thead>
                <tbody>
                  {movements.map((m) => (
                    <tr key={m.id} className="border-t border-slate-200/80 transition-colors hover:bg-slate-50 dark:border-slate-700/50 dark:hover:bg-slate-800/40">
                      <td className="py-1.5 text-slate-400">{date(m.at, locale)}</td>
                      <td className="py-1.5 text-slate-700 dark:text-slate-200">{itemName(m.itemId)}</td>
                      <td className="py-1.5 text-slate-400">{m.batchNo}</td>
                      <td className={`py-1.5 font-semibold ${m.delta >= 0 ? "text-emerald-400" : "text-red-400"}`}>
                        {m.delta >= 0 ? "+" : ""}{kg(m.delta, locale)}
                      </td>
                      <td className="py-1.5 text-slate-400">{kg(m.balanceAfter, locale)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {tab === "batches" && (
        <Card>
          <div className="mb-2 flex justify-end">
            <ShareButton
              size="sm"
              variant="ghost"
              label={t("share")}
              action={() => exportPdf(
                `batches-${new Date().toISOString().slice(0, 10)}.pdf`,
                t("control_batches"),
                [t("entry_batch"), t("entry_item"), t("entry_qty"), t("entry_quality")],
                batches.map((b) => [b.batchNo, itemName(b.itemId), kg(b.remainingQty, locale), b.qualityStatus]),
              )}
            />
          </div>
          {batches.length === 0 ? <Empty text={t("empty")} /> : (
            <div className="space-y-1">
              {batches.map((b) => (
                <div key={b.id} className="animate-enter flex flex-wrap items-center gap-2 rounded-lg bg-slate-100 px-2.5 py-1.5 text-xs transition-colors hover:bg-slate-200/60 dark:bg-slate-800/50 dark:hover:bg-slate-800">
                  <span className="font-semibold text-slate-700 dark:text-slate-200">{b.batchNo}</span>
                  <span className="text-slate-400">{itemName(b.itemId)}</span>
                  <span className="text-slate-400">{kg(b.remainingQty, locale)} / {kg(b.receivedQty, locale)}</span>
                  <Badge tone={b.qualityStatus === "passed" ? "ok" : "warn"}>{b.qualityStatus}</Badge>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {tab === "fefo" && (
        <Card>
          <div className="mb-2 flex justify-end">
            <ShareButton
              size="sm"
              variant="ghost"
              label={t("share")}
              action={() => exportPdf(
                `fefo-${new Date().toISOString().slice(0, 10)}.pdf`,
                t("control_fefo"),
                [t("entry_batch"), t("entry_item"), t("alert_new_expiry")],
                fefo.map((b) => [b.batchNo, itemName(b.itemId), date(b.expiryDate ?? "", locale)]),
              )}
            />
          </div>
          {fefo.length === 0 ? <Empty text={t("empty")} /> : (
            <div className="space-y-1">
              {fefo.map((b) => {
                const days = b.expiryDate ? Math.round((new Date(b.expiryDate).getTime() - Date.now()) / 86400000) : 9999;
                return (
                  <div key={b.id} className="animate-enter flex flex-wrap items-center gap-2 rounded-lg bg-slate-100 px-2.5 py-1.5 text-xs transition-colors hover:bg-slate-200/60 dark:bg-slate-800/50 dark:hover:bg-slate-800">
                    <span className="font-semibold text-slate-700 dark:text-slate-200">{b.batchNo}</span>
                    <span className="text-slate-400">{itemName(b.itemId)}</span>
                    <span className="text-slate-400">{date(b.expiryDate ?? "", locale)}</span>
                    <Badge tone={days < 0 ? "bad" : days < 30 ? "warn" : "ok"}>{num(days, locale)}d</Badge>
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      )}

      {tab === "exceptions" && (
        <Card>
          <div className="mb-2 flex flex-wrap items-center justify-end gap-2">
            <ShareButton
              size="sm"
              label={t("share_report")}
              action={() => exportPdf(
                `exceptions-${new Date().toISOString().slice(0, 10)}.pdf`,
                t("control_exceptions"),
                [t("alerts"), t("entry_docStatus")],
                alerts.map((a) => [a.title, a.detail ?? date(a.at, locale)]),
              )}
            />
          </div>
          {alerts.length === 0 ? <Empty text={t("empty")} /> : (
            <div className="space-y-1">
              {alerts.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  onClick={() => setFixAlert(a)}
                  title={t("alert_action")}
                  className="animate-enter flex w-full items-center gap-2 rounded-lg bg-slate-100 px-2.5 py-1.5 text-start text-xs transition-colors hover:bg-slate-200/60 active:scale-[0.99] dark:bg-slate-800/50 dark:hover:bg-slate-800"
                >
                  <SeverityIcon severity={a.severity} />
                  <span className="flex-1 text-slate-700 dark:text-slate-200">{a.title}</span>
                  <span className="text-slate-500">{a.detail ?? date(a.at, locale)}</span>
                </button>
              ))}
            </div>
          )}
        </Card>
      )}

      <AlertFixModal
        alert={fixAlert}
        open={!!fixAlert}
        onClose={() => setFixAlert(null)}
        onFixed={() => {
          // alerts were rebuilt by the fix: refresh the cached list + local copy
          void refreshHot();
          useData.getState().load();
        }}
      />
    </div>
  );
}
