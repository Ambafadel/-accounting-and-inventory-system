import { useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { useI18n } from "@/i18n";
import { kg, num, date, todayISO } from "@/lib/format";
import { Card, Kpi, Btn, Badge, Empty, SeverityIcon, Skeleton } from "@/components/ui";
import {
  IconReceipt, IconPackagePlus, IconTruck, IconClipboardList, IconPackageCheck, IconPackageOpen,
  IconInbox, IconSnowflake, IconBell, IconPlus, IconShield, IconSparkles, IconCircleAlert,
} from "@/components/icons";
import { useData } from "@/store/data";

export default function Home() {
  const { t, locale } = useI18n();
  const navigate = useNavigate();
  const ready = useData((s) => s.ready);
  const vouchers = useData((s) => s.vouchers);
  const inventory = useData((s) => s.inventory);
  const alerts = useData((s) => s.alerts);
  const qtyByVoucher = useData((s) => s.qtyByVoucher);

  const today = todayISO();

  // One pass over the (cached) vouchers — no per-render IndexedDB reads.
  const summary = useMemo(() => {
    let receipt = 0, packing = 0, disbursement = 0, count = 0, drafts = 0, receiptsPosted = 0;
    for (const v of vouchers) {
      if (v.date === today) {
        count++;
        const q = qtyByVoucher[v.id] ?? 0;
        if (v.type === "receipt") receipt += q;
        else if (v.type === "packing") packing += q;
        else disbursement += q;
      }
      if (v.status === "draft") drafts++;
      if (v.type === "receipt" && v.status === "posted") receiptsPosted++;
    }
    return { receipt, packing, disbursement, count, drafts, receiptsPosted };
  }, [vouchers, qtyByVoucher, today]);

  const stock = useMemo(() => {
    let packed = 0, raw = 0, reserved = 0;
    for (const i of inventory) {
      if (i.stage === "packed") packed += i.qty; else raw += i.qty;
      if (i.qualityStatus === "reserved") reserved += i.qty;
    }
    return { packed, raw, reserved };
  }, [inventory]);

  // Recent vouchers: sort by createdAt desc, take 8 (cached array → cheap).
  const recent = useMemo(
    () => [...vouchers].sort((a, b) => b.createdAt - a.createdAt).slice(0, 8),
    [vouchers],
  );

  // Alerts sorted newest first, top 6 on dashboard.
  const topAlerts = useMemo(
    () => [...alerts].sort((a, b) => b.at - a.at).slice(0, 6),
    [alerts],
  );

  return (
    <div className="space-y-4">
      <div className="animate-enter-up flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="flex items-center gap-2 text-lg font-bold text-slate-800 dark:text-slate-100">
            <IconSparkles size={18} className="text-teal-500" />
            {t("home_welcome")}
          </h1>
          <p className="ms-0.5 text-xs text-slate-400">{date(today, locale)} · {t("version")}</p>
        </div>
        <Btn variant="teal" icon={<IconPlus />} onClick={() => navigate("/entry")}>{t("home_addReceipt")}</Btn>
      </div>

      <div className="stagger grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Kpi tone="teal" icon={<IconReceipt size={18} />} label={t("home_receiptToday")} value={kg(summary.receipt, locale)} loading={!ready} />
        <Kpi tone="amber" icon={<IconPackagePlus size={18} />} label={t("home_packingToday")} value={kg(summary.packing, locale)} loading={!ready} />
        <Kpi tone="sky" icon={<IconTruck size={18} />} label={t("home_disburseToday")} value={kg(summary.disbursement, locale)} loading={!ready} />
        <Kpi tone="violet" icon={<IconClipboardList size={18} />} label={t("home_vouchersToday")} value={num(summary.count, locale)} loading={!ready} />
        <Kpi tone="teal" icon={<IconPackageCheck size={18} />} label={t("home_envelopeAvailable")} value={kg(stock.packed, locale)} loading={!ready} />
        <Kpi tone="sky" icon={<IconPackageOpen size={18} />} label={t("home_rawAvailable")} value={kg(stock.raw, locale)} loading={!ready} />
        <Kpi tone="amber" icon={<IconInbox size={18} />} label={t("home_unpacked")} value={num(summary.receiptsPosted, locale)} loading={!ready} />
        <Kpi tone="rose" icon={<IconSnowflake size={18} />} label={t("home_reserved")} value={kg(stock.reserved, locale)} loading={!ready} />
      </div>

      <Card className="animate-enter-up">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="flex items-center gap-1.5 text-sm font-bold text-slate-800 dark:text-slate-100">
            <IconBell size={15} className={topAlerts.length ? "text-amber-500" : "text-slate-400"} />
            {t("home_alerts")}
          </h2>
          <Badge tone={topAlerts.length ? "warn" : "ok"} pulse={topAlerts.some((a) => a.severity === "critical")}>{topAlerts.length}</Badge>
        </div>
        {!ready ? <Skeleton rows={2} /> : topAlerts.length === 0 ? (
          <Empty text={t("empty")} icon={<IconShield size={22} />} />
        ) : (
          <ul className="space-y-1.5">
            {topAlerts.map((a) => (
              <li key={a.id} className="animate-enter flex items-center gap-2 rounded-lg bg-slate-100 px-2.5 py-1.5 text-xs transition-colors hover:bg-slate-200/70 dark:bg-slate-800/60 dark:hover:bg-slate-800">
                <SeverityIcon severity={a.severity} />
                <span className="flex-1 text-slate-700 dark:text-slate-200">{a.title}</span>
                <span className="shrink-0 text-slate-500">{a.detail ?? date(a.at, locale)}</span>
              </li>
            ))}
            {alerts.length > topAlerts.length && (
              <li className="pt-1 text-end">
                <button onClick={() => navigate("/control")} className="text-[11px] font-semibold text-teal-600 hover:underline dark:text-teal-400">
                  {t("control_title")} · {alerts.length}
                </button>
              </li>
            )}
          </ul>
        )}
      </Card>

      <Card className="animate-enter-up">
        <h2 className="mb-2 text-sm font-bold text-slate-800 dark:text-slate-100">{t("home_quickActions")}</h2>
        <div className="grid grid-cols-3 gap-2">
          <Btn icon={<IconReceipt />} onClick={() => navigate("/entry?type=receipt")}>{t("home_addReceipt")}</Btn>
          <Btn variant="teal" icon={<IconPackagePlus />} onClick={() => navigate("/entry?type=packing")}>{t("home_addPacking")}</Btn>
          <Btn variant="ghost" icon={<IconTruck />} onClick={() => navigate("/entry?type=disbursement")}>{t("home_addDisbursement")}</Btn>
        </div>
        <p className="mt-2 flex items-center gap-1 text-[11px] text-slate-500">
          {summary.drafts > 0 && <IconCircleAlert size={13} className="text-amber-500" />}
          {t("home_drafts")}: {summary.drafts} · {t("home_startHint")}
        </p>
      </Card>

      <Card className="animate-enter-up">
        <h2 className="mb-2 text-sm font-bold text-slate-800 dark:text-slate-100">{t("home_recent")}</h2>
        {!ready ? <Skeleton rows={4} /> : recent.length === 0 ? <Empty text={t("empty")} /> : (
          <div className="scrollbar-thin overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-slate-500">
                  <th className="py-1 text-start">{t("entry_number")}</th>
                  <th className="py-1 text-start">{t("entry_date")}</th>
                  <th className="py-1 text-start">{t("entry_qty")}</th>
                  <th className="py-1 text-start">{t("entry_docStatus")}</th>
                </tr>
              </thead>
              <tbody>
                {recent.map((v) => (
                  <tr key={v.id} className="border-t border-slate-200/80 transition-colors hover:bg-slate-50 dark:border-slate-700/50 dark:hover:bg-slate-800/40">
                    <td className="py-1.5 font-semibold text-slate-700 dark:text-slate-200">{v.number}</td>
                    <td className="py-1.5 text-slate-400">{date(v.date, locale)}</td>
                    <td className="py-1.5 text-slate-600 tabular-nums dark:text-slate-300">{kg(qtyByVoucher[v.id] ?? 0, locale)}</td>
                    <td className="py-1.5">
                      <Badge tone={v.status === "posted" ? "ok" : v.status === "draft" ? "warn" : "bad"}>{t(v.status)}</Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
