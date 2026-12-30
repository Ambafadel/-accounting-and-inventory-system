import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useI18n } from "@/i18n";
import { useSession, can } from "@/store/session";
import { Modal, Btn, Field, Input, Badge, Toast, SeverityIcon } from "@/components/ui";
import { IconCheck, IconPencil, IconReceipt, IconShield } from "@/components/icons";
import { kg, num, date } from "@/lib/format";
import { applyAlertFix, loadAlertContext, type AlertContext } from "@/domain/alertActions";
import type { AlertItem } from "@/types";

// ---------------------------------------------------------------------------
// «فتح التنبيه لتعديله أو تصحيحه» — opened from the Home alarm panel (and the
// Control exceptions tab). It decodes the alert back to its source record and
// offers the correction that actually clears the alert:
//
//   negative stock  → correct the on-hand qty (writes a count adjustment)
//   reserved stock  → release the hold (quality → passed)
//   expiring/expired→ set the batch expiry date
//   freezer temp    → record the corrected temperature
//   unposted draft  → jump straight to the draft voucher in Entry
// ---------------------------------------------------------------------------

const alertKindKey = (kind: AlertItem["kind"]): string => {
  switch (kind) {
    case "negative": return "alert_kind_negative";
    case "reserved": return "alert_kind_reserved";
    case "expired": return "alert_kind_expired";
    case "expiry_near": return "alert_kind_expiry_near";
    case "temperature": return "alert_kind_temperature";
    case "unposted": return "alert_kind_unposted";
    default: return "alerts";
  }
};

export default function AlertFixModal({
  alert,
  open,
  onClose,
  onFixed,
}: {
  alert: AlertItem | null;
  open: boolean;
  onClose: () => void;
  /** Called after a successful correction (so the caller can refresh). */
  onFixed?: () => void;
}) {
  const { t, locale } = useI18n();
  const navigate = useNavigate();
  const { currentUser } = useSession();
  const [ctx, setCtx] = useState<AlertContext | null>(null);
  const [loading, setLoading] = useState(false);
  const [qty, setQty] = useState("");
  const [expiry, setExpiry] = useState("");
  const [temp, setTemp] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "warn" | "err"; text: string } | null>(null);

  useEffect(() => {
    if (!open || !alert) { setCtx(null); setMsg(null); return; }
    let live = true;
    setLoading(true);
    setMsg(null);
    loadAlertContext(alert)
      .then((c) => {
        if (!live) return;
        setCtx(c);
        setQty(c.inventory ? String(c.inventory.qty) : "");
        const b = c.batches[0];
        setExpiry(b?.expiryDate ?? "");
        setTemp(typeof b?.temperature === "number" ? String(b.temperature) : "");
        setLoading(false);
      })
      .catch(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [open, alert]);

  if (!open || !alert) return null;

  const kind = ctx?.target?.kind ?? alert.kind;
  const inv = ctx?.inventory;
  const batch = ctx?.batches[0];
  const voucher = ctx?.voucher;
  const itemName = ctx?.itemName ?? inv?.itemId ?? batch?.itemId ?? "";

  const canWrite = !!currentUser && (can(currentUser.role, "entry") || can(currentUser.role, "post"));

  const formValid = (() => {
    if (kind === "negative") return qty !== "" && Number.isFinite(Number(qty)) && Number(qty) >= 0;
    if (kind === "expired" || kind === "expiry_near") return /^\d{4}-\d{2}-\d{2}$/.test(expiry);
    if (kind === "temperature") return temp !== "" && Number.isFinite(Number(temp));
    if (kind === "reserved") return true;
    return false;
  })();

  const apply = async () => {
    if (!alert || !currentUser || busy) return;
    if (!canWrite) { setMsg({ tone: "err", text: t("msg_error") }); return; }
    if (!formValid) { setMsg({ tone: "warn", text: t("alert_fix_hint") }); return; }
    setBusy(true);
    try {
      const res = await applyAlertFix(
        alert,
        kind === "negative" ? { qty: Number(qty) }
          : kind === "temperature" ? { temperature: Number(temp) }
            : (kind === "expired" || kind === "expiry_near") ? { expiryDate: expiry }
              : {},
        currentUser.id,
      );
      if (!res.ok) {
        setMsg({ tone: "err", text: res.reason === "invalid" ? t("alert_fix_hint") : t("alert_no_fix") });
        return;
      }
      if (res.remaining) {
        setMsg({ tone: "warn", text: t("alert_fix_hint") });
      } else {
        setMsg({ tone: "ok", text: t("alert_fixed") });
        onFixed?.();
        setTimeout(() => onClose(), 500);
      }
    } catch {
      setMsg({ tone: "err", text: t("msg_error") });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`${t("alert_action")} — ${t(alertKindKey(kind))}`}
      icon={<SeverityIcon severity={alert.severity} />}
    >
      <div className="space-y-3">
        {/* ---- what the alert is about ---- */}
        <div className="rounded-xl bg-slate-100 p-2.5 text-xs dark:bg-slate-800/60">
          <div className="font-semibold text-slate-700 dark:text-slate-100">{alert.title}</div>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-slate-500">
            <Badge tone={alert.severity === "critical" ? "bad" : alert.severity === "warning" ? "warn" : "info"}>{t(alertKindKey(kind))}</Badge>
            {alert.detail && <span>{alert.detail}</span>}
            {kind !== "unposted" && <span>· {date(alert.at, locale)}</span>}
          </div>
        </div>

        {loading ? (
          <div className="py-4 text-center text-xs text-slate-400">{t("loading")}</div>
        ) : (
          <>
            {/* ---- negative stock: fix the quantity ---- */}
            {kind === "negative" && inv && (
              <>
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                  <span>{itemName}</span>
                  <span>· {inv.batchNo}</span>
                  <span>· {inv.size} · {inv.packageType}</span>
                  <span>· {inv.warehouseId} · {inv.location}</span>
                </div>
                <p className="text-[11px] text-slate-500">{t("alert_fix_hint")}</p>
                <Field label={t("entry_qty")}>
                  <Input type="number" min={0} step="0.01" value={qty} onChange={(e) => setQty(e.target.value)} />
                </Field>
                <div className="flex items-center gap-2 text-[11px] text-slate-500">
                  <span>{t("entry_qty")}:</span>
                  <span className="font-semibold text-red-500">{kg(inv.qty, locale)}</span>
                  <span>→</span>
                  <span className="font-semibold text-emerald-500">{kg(Number(qty) || 0, locale)}</span>
                </div>
                <Btn icon={<IconCheck />} loading={busy} disabled={!canWrite || !formValid} onClick={apply} full>
                  {t("alert_apply")}
                </Btn>
              </>
            )}

            {/* ---- reserved quantity: release the hold ---- */}
            {kind === "reserved" && inv && (
              <>
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                  <span>{itemName}</span>
                  <span>· {inv.batchNo}</span>
                  <span>· {kg(inv.qty, locale)}</span>
                </div>
                <p className="text-[11px] text-slate-500">{t("alert_release_reservation")}</p>
                <Btn icon={<IconCheck />} loading={busy} disabled={!canWrite} onClick={apply} full>
                  {t("alert_apply")}
                </Btn>
              </>
            )}

            {/* ---- expiry alerts: set the batch expiry ---- */}
            {(kind === "expiry_near" || kind === "expired") && batch && (
              <>
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                  <span>{itemName}</span>
                  <span>· {batch.batchNo}</span>
                  <span>· {batch.warehouseId} · {batch.location}</span>
                  <Badge tone={kind === "expired" ? "bad" : "warn"}>
                    {t(kind === "expired" ? "alert_kind_expired" : "alert_kind_expiry_near")}
                  </Badge>
                </div>
                <Field label={t("alert_new_expiry")}>
                  <Input type="date" value={expiry} onChange={(e) => setExpiry(e.target.value)} />
                </Field>
                <p className="text-[11px] text-slate-500">{t("alert_fix_hint")}</p>
                <Btn icon={<IconCheck />} loading={busy} disabled={!canWrite || !formValid} onClick={apply} full>
                  {t("alert_apply")}
                </Btn>
              </>
            )}

            {/* ---- freezer temperature: record the corrected reading ---- */}
            {kind === "temperature" && batch && (
              <>
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                  <span>{itemName}</span>
                  <span>· {batch.batchNo}</span>
                  <span>· {batch.warehouseId} · {batch.location}</span>
                  <Badge tone="warn">{typeof batch.temperature === "number" ? `${num(batch.temperature, locale)}°` : "—"}</Badge>
                </div>
                <Field label={t("alert_new_temp")}>
                  <Input type="number" step="0.1" value={temp} onChange={(e) => setTemp(e.target.value)} />
                </Field>
                <p className="text-[11px] text-slate-500">{t("alert_fix_hint")}</p>
                <Btn icon={<IconCheck />} loading={busy} disabled={!canWrite || !formValid} onClick={apply} full>
                  {t("alert_apply")}
                </Btn>
              </>
            )}

            {/* ---- unposted draft: navigate to the voucher in Entry ---- */}
            {kind === "unposted" && (
              <>
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                  <span>{voucher?.number ?? alert.title}</span>
                  <span>· {voucher?.date ?? ""}</span>
                  <Badge tone="warn">{t("draft")}</Badge>
                </div>
                <p className="text-[11px] text-slate-500">{t("alert_go_entry")}</p>
                <Btn icon={<IconReceipt />} onClick={() => { onClose(); navigate(`/entry?type=${voucher?.type ?? "receipt"}`); }} full>
                  {t("alert_go_entry")}
                </Btn>
              </>
            )}

            {/* ---- unsupported / missing target ---- */}
            {((kind === "negative" && !inv) || ((kind === "expiry_near" || kind === "expired" || kind === "temperature") && !batch) || (kind === "reserved" && !inv)) && (
              <div className="space-y-2">
                <p className="text-xs text-slate-500">{t("alert_no_fix")}</p>
                <Btn variant="ghost" icon={<IconShield />} onClick={() => { onClose(); navigate("/control"); }} full>
                  {t("alert_go_control")}
                </Btn>
              </div>
            )}

            {msg && <Toast tone={msg.tone}>{msg.text}</Toast>}
            {!canWrite && kind !== "unposted" && (
              <p className="text-[11px] text-amber-600 dark:text-amber-400">{t("msg_error")}</p>
            )}
            {kind !== "unposted" && (
              <button
                type="button"
                onClick={() => { onClose(); navigate("/control"); }}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-slate-100 px-2 py-1.5 text-[11px] font-semibold text-slate-600 transition-colors hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
              >
                <IconPencil size={12} />
                {t("alert_go_control")}
              </button>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
