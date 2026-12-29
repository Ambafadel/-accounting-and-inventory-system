import { useEffect, useMemo, useState } from "react";
import { useI18n } from "@/i18n";
import { db } from "@/db/schema";
import { kg, num, money, pct } from "@/lib/format";
import { exportExcel, exportPdf } from "@/lib/export";
import { Card, Kpi, Btn, Field, Select, Empty } from "@/components/ui";
import type { InventoryBalance, Voucher, VoucherLine } from "@/types";

export default function Reports() {
  const { t, locale } = useI18n();
  const [vouchers, setVouchers] = useState<Voucher[]>([]);
  const [lines, setLines] = useState<VoucherLine[]>([]);
  const [inventory, setInventory] = useState<InventoryBalance[]>([]);
  const [year, setYear] = useState(new Date().getFullYear());
  const [month, setMonth] = useState(new Date().getMonth() + 1);

  useEffect(() => {
    Promise.all([db.vouchers.toArray(), db.voucherLines.toArray(), db.inventory.toArray()])
      .then(([v, l, i]) => { setVouchers(v); setLines(l); setInventory(i); });
  }, []);

  const inMonth = useMemo(() => {
    const prefix = `${year}-${String(month).padStart(2, "0")}`;
    return vouchers.filter((v) => v.date.startsWith(prefix) && v.status === "posted");
  }, [vouchers, year, month]);

  const qtyOf = (ids: Set<string>) => lines.filter((l) => ids.has(l.voucherId)).reduce((s, l) => s + l.qty, 0);
  const received = qtyOf(new Set(inMonth.filter((v) => v.type === "receipt").map((v) => v.id)));
  const packed = qtyOf(new Set(inMonth.filter((v) => v.type === "packing").map((v) => v.id)));
  const disbursed = qtyOf(new Set(inMonth.filter((v) => v.type === "disbursement").map((v) => v.id)));

  const stockValue = inventory.reduce((s, r) => s + r.qty * r.avgCost, 0);
  const negative = inventory.filter((r) => r.qty < 0);

  const monthly = useMemo(() => {
    const out: { m: number; r: number; p: number; d: number }[] = [];
    for (let m = 1; m <= 12; m++) {
      const prefix = `${year}-${String(m).padStart(2, "0")}`;
      const vs = vouchers.filter((v) => v.date.startsWith(prefix) && v.status === "posted");
      const ids = (tp: string) => new Set(vs.filter((v) => v.type === tp).map((v) => v.id));
      out.push({
        m,
        r: lines.filter((l) => ids("receipt").has(l.voucherId)).reduce((s, l) => s + l.qty, 0),
        p: lines.filter((l) => ids("packing").has(l.voucherId)).reduce((s, l) => s + l.qty, 0),
        d: lines.filter((l) => ids("disbursement").has(l.voucherId)).reduce((s, l) => s + l.qty, 0),
      });
    }
    return out;
  }, [vouchers, lines, year]);

  const maxV = Math.max(1, ...monthly.map((m) => Math.max(m.r, m.p, m.d)));

  const detailRows = inMonth.map((v) => ({
    Number: v.number, Type: v.type, Date: v.date,
    QtyKg: lines.filter((l) => l.voucherId === v.id).reduce((s, l) => s + l.qty, 0),
    Status: v.status,
  }));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-lg font-bold text-slate-800 dark:text-slate-100">{t("reports_title")}</h1>
        <div className="flex gap-2">
          <Field label={t("reports_year")}>
            <Select value={year} onChange={(e) => setYear(Number(e.target.value))}>
              {[2025, 2026, 2027].map((y) => <option key={y} value={y}>{y}</option>)}
            </Select>
          </Field>
          <Field label={t("reports_month")}>
            <Select value={month} onChange={(e) => setMonth(Number(e.target.value))}>
              {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => <option key={m} value={m}>{m}</option>)}
            </Select>
          </Field>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        <Kpi label={t("reports_received")} value={kg(received, locale)} />
        <Kpi label={t("reports_packed")} value={kg(packed, locale)} />
        <Kpi label={t("reports_disbursed")} value={kg(disbursed, locale)} />
        <Kpi label={t("reports_packingRate")} value={pct(received ? (packed / received) * 100 : 0, locale)} />
        <Kpi label={t("reports_disburseRate")} value={pct(packed ? (disbursed / packed) * 100 : 0, locale)} />
        <Kpi label={t("stock_value")} value={money(stockValue, locale)} />
      </div>

      <Card>
        <h2 className="mb-2 text-sm font-bold text-slate-800 dark:text-slate-100">{t("reports_trend")}</h2>
        <div className="flex h-32 items-end gap-1">
          {monthly.map((m) => (
            <div key={m.m} className="flex flex-1 flex-col items-center gap-0.5">
              <div className="flex w-full items-end justify-center gap-0.5" style={{ height: 100 }}>
                <div className="w-2 rounded-t bg-teal-500" style={{ height: `${(m.r / maxV) * 100}%` }} title={`R ${m.r}`} />
                <div className="w-2 rounded-t bg-amber-500" style={{ height: `${(m.p / maxV) * 100}%` }} title={`P ${m.p}`} />
                <div className="w-2 rounded-t bg-sky-500" style={{ height: `${(m.d / maxV) * 100}%` }} title={`D ${m.d}`} />
              </div>
              <span className="text-[9px] text-slate-500">{m.m}</span>
            </div>
          ))}
        </div>
        <div className="mt-1 flex gap-3 text-[10px] text-slate-400">
          <span>■ {t("reports_received")}</span><span>■ {t("reports_packed")}</span><span>■ {t("reports_disbursed")}</span>
        </div>
      </Card>

      <Card>
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-sm font-bold text-slate-800 dark:text-slate-100">{t("report_detail")}</h2>
          <div className="flex gap-2">
            <Btn variant="teal" onClick={() => exportExcel(`report-${year}-${month}.xlsx`, [{ name: "Detail", rows: detailRows }])}>Excel ⬇</Btn>
            <Btn variant="ghost" onClick={() => exportPdf(`report-${year}-${month}.pdf`, t("report_detail"), Object.keys(detailRows[0] ?? { Number: "" }), detailRows.map((r) => Object.values(r)))}>PDF ⬇</Btn>
          </div>
        </div>
        {detailRows.length === 0 ? <Empty text={t("empty")} /> : (
          <div className="overflow-x-auto">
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
                {detailRows.map((r, i) => (
                  <tr key={i} className="border-t border-slate-700/50">
                    <td className="py-1.5 text-slate-700 dark:text-slate-200">{r.Number}</td>
                    <td className="py-1.5 text-slate-400">{r.Date}</td>
                    <td className="py-1.5 text-slate-600 dark:text-slate-300">{kg(r.QtyKg, locale)}</td>
                    <td className="py-1.5 text-slate-400">{r.Status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card>
        <h2 className="mb-2 text-sm font-bold text-slate-800 dark:text-slate-100">{t("stock_negative")}</h2>
        {negative.length === 0 ? <Empty text={t("empty")} /> : (
          <div className="space-y-1">
            {negative.map((r) => (
              <div key={r.key} className="flex items-center justify-between rounded-lg bg-red-900/30 px-2.5 py-1.5 text-xs text-red-300">
                <span>{r.batchNo} · {r.itemId}</span><span>{kg(r.qty, locale)}</span>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
