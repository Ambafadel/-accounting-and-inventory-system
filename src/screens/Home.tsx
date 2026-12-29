import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useI18n } from "@/i18n";
import { db } from "@/db/schema";
import { kg, num, date, todayISO } from "@/lib/format";
import { Card, Kpi, Btn, Badge, Empty } from "@/components/ui";
import type { AlertItem, InventoryBalance, Voucher } from "@/types";

export default function Home() {
  const { t, locale } = useI18n();
  const navigate = useNavigate();
  const [vouchers, setVouchers] = useState<Voucher[]>([]);
  const [inventory, setInventory] = useState<InventoryBalance[]>([]);
  const [alerts, setAlerts] = useState<AlertItem[]>([]);

  useEffect(() => {
    Promise.all([
      db.vouchers.orderBy("createdAt").reverse().limit(8).toArray(),
      db.inventory.toArray(),
      db.alerts.orderBy("at").reverse().limit(10).toArray(),
    ]).then(([v, i, a]) => { setVouchers(v); setInventory(i); setAlerts(a); });
  }, []);

  const today = todayISO();
  const todayV = vouchers.filter((v) => v.date === today);
  const [lineTotals, setLineTotals] = useState<Record<string, number>>({});
  useEffect(() => {
    db.voucherLines.toArray().then((lines) => {
      const m: Record<string, number> = {};
      for (const l of lines) m[l.voucherId] = (m[l.voucherId] ?? 0) + l.qty;
      setLineTotals(m);
    });
  }, []);

  const kgToday = (type: string) =>
    todayV.filter((v) => v.type === type).reduce((s, v) => s + (lineTotals[v.id] ?? 0), 0);

  const packed = inventory.filter((i) => i.stage === "packed").reduce((s, i) => s + i.qty, 0);
  const raw = inventory.filter((i) => i.stage !== "packed").reduce((s, i) => s + i.qty, 0);
  const reserved = inventory.filter((i) => i.qualityStatus === "reserved").reduce((s, i) => s + i.qty, 0);
  const drafts = vouchers.filter((v) => v.status === "draft").length;
  const unpacked = vouchers.filter((v) => v.type === "receipt" && v.status === "posted").length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-lg font-bold text-slate-800 dark:text-slate-100">{t("home_welcome")}</h1>
          <p className="text-xs text-slate-400">{date(today, locale)} · {t("version")}</p>
        </div>
        <Btn variant="teal" onClick={() => navigate("/entry")}>{t("home_addReceipt")}</Btn>
      </div>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Kpi label={t("home_receiptToday")} value={kg(kgToday("receipt"), locale)} />
        <Kpi label={t("home_packingToday")} value={kg(kgToday("packing"), locale)} />
        <Kpi label={t("home_disburseToday")} value={kg(kgToday("disbursement"), locale)} />
        <Kpi label={t("home_vouchersToday")} value={num(todayV.length, locale)} />
        <Kpi label={t("home_envelopeAvailable")} value={kg(packed, locale)} />
        <Kpi label={t("home_rawAvailable")} value={kg(raw, locale)} />
        <Kpi label={t("home_unpacked")} value={num(unpacked, locale)} />
        <Kpi label={t("home_reserved")} value={kg(reserved, locale)} />
      </div>

      <Card>
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-sm font-bold text-slate-800 dark:text-slate-100">{t("home_alerts")}</h2>
          <Badge tone={alerts.length ? "warn" : "ok"}>{alerts.length}</Badge>
        </div>
        {alerts.length === 0 ? <Empty text={t("empty")} /> : (
          <ul className="space-y-1.5">
            {alerts.map((a) => (
              <li key={a.id} className="flex items-center gap-2 rounded-lg bg-slate-800/60 px-2.5 py-1.5 text-xs bg-slate-100 dark:bg-slate-800/60">
                <span>{a.severity === "critical" ? "🔴" : a.severity === "warning" ? "🟡" : "🔵"}</span>
                <span className="flex-1 text-slate-700 dark:text-slate-200">{a.title}</span>
                <span className="text-slate-500">{date(a.at, locale)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card>
        <h2 className="mb-2 text-sm font-bold text-slate-800 dark:text-slate-100">{t("home_quickActions")}</h2>
        <div className="grid grid-cols-3 gap-2">
          <Btn onClick={() => navigate("/entry?type=receipt")}>{t("home_addReceipt")}</Btn>
          <Btn onClick={() => navigate("/entry?type=packing")}>{t("home_addPacking")}</Btn>
          <Btn onClick={() => navigate("/entry?type=disbursement")}>{t("home_addDisbursement")}</Btn>
        </div>
        <p className="mt-2 text-[11px] text-slate-500">{t("home_drafts")}: {drafts} · {t("home_startHint")}</p>
      </Card>

      <Card>
        <h2 className="mb-2 text-sm font-bold text-slate-800 dark:text-slate-100">{t("home_recent")}</h2>
        {vouchers.length === 0 ? <Empty text={t("empty")} /> : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-start text-slate-500">
                  <th className="py-1 text-start">{t("entry_number")}</th>
                  <th className="py-1 text-start">{t("entry_date")}</th>
                  <th className="py-1 text-start">{t("entry_qty")}</th>
                  <th className="py-1 text-start">{t("entry_docStatus")}</th>
                </tr>
              </thead>
              <tbody>
                {vouchers.map((v) => (
                  <tr key={v.id} className="border-t border-slate-700/50">
                    <td className="py-1.5 font-semibold text-slate-700 dark:text-slate-200">{v.number}</td>
                    <td className="py-1.5 text-slate-400">{date(v.date, locale)}</td>
                    <td className="py-1.5 text-slate-600 dark:text-slate-300">{kg(lineTotals[v.id] ?? 0, locale)}</td>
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
