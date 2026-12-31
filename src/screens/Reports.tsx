import { useMemo, useState } from "react";
import { useI18n } from "@/i18n";
import { kg, num, money, pct } from "@/lib/format";
import { exportExcel, exportPdf } from "@/lib/export";
import FilterBar, { useFilterOptions } from "@/components/FilterBar";
import ShareButton from "@/components/ShareButton";
import { emptyFilter, filterInventory, filterValueCount, filterVouchers, isFilterActive } from "@/domain/filters";
import type { FilterSet } from "@/domain/filters";
import { Card, Kpi, Btn, Field, Select, Empty, Skeleton } from "@/components/ui";
import VirtualTable from "@/components/VirtualTable";
import {
  IconReports, IconExcel, IconPdf, IconReceipt, IconPackagePlus, IconTruck, IconPercent,
  IconTrendUp, IconWallet, IconAlert,
} from "@/components/icons";
import { useData } from "@/store/data";

const VIRTUAL_MIN = 120;

export default function Reports() {
  const { t, locale } = useI18n();
  const ready = useData((s) => s.ready);
  const vouchers = useData((s) => s.vouchers);
  const qtyByVoucher = useData((s) => s.qtyByVoucher);
  const linesByVoucher = useData((s) => s.linesByVoucher);
  const inventory = useData((s) => s.inventory);
  const items = useData((s) => s.items);
  const [year, setYear] = useState(new Date().getFullYear());
  const [month, setMonth] = useState(new Date().getMonth() + 1);
  const [filter, setFilter] = useState<FilterSet>(emptyFilter());

  const itemMap = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  // Memoise the line flattening: the store arrays are stable, so this only
  // recomputes when vouchers/lines actually change (not on every render).
  const allLines = useMemo(
    () => vouchers.flatMap((v) => linesByVoucher[v.id] ?? []),
    [vouchers, linesByVoucher],
  );
  const { itemOptions, sizeOptions, packageOptions } = useFilterOptions(items, allLines);

  // Apply the three multi-select filters at line level: KPIs, the monthly
  // trend and the detail table all reflect exactly the selected item/size/
  // package values (KPIs no longer shift silently when a filter is applied).
  const filtered = useMemo(
    () => filterVouchers(vouchers, linesByVoucher, qtyByVoucher, filter),
    [vouchers, linesByVoucher, qtyByVoucher, filter],
  );
  const fVouchers = filtered.vouchers;
  const fQty = filtered.qtyByVoucher;

  // Aggregate everything in one pass per year (was O(months × vouchers × lines)).
  const { monthly, byMonth } = useMemo(() => {
    const months = Array.from({ length: 12 }, (_, i) => ({ m: i + 1, r: 0, p: 0, d: 0 }));
    for (const v of fVouchers) {
      if (v.status !== "posted") continue;
      if (!v.date.startsWith(String(year))) continue;
      const idx = Number(v.date.slice(5, 7)) - 1;
      if (idx < 0 || idx > 11) continue;
      const q = fQty[v.id] ?? 0;
      if (v.type === "receipt") months[idx].r += q;
      else if (v.type === "packing") months[idx].p += q;
      else months[idx].d += q;
    }
    const map = new Map(months.map((x) => [x.m, x]));
    return { monthly: months, byMonth: map };
  }, [fVouchers, fQty, year]);

  const cur = byMonth.get(month) ?? { m: month, r: 0, p: 0, d: 0 };
  const maxV = Math.max(1, ...monthly.map((m) => Math.max(m.r, m.p, m.d)));

  const stockValue = useMemo(
    () => filterInventory(inventory, filter).reduce((s, r) => s + (r.qty > 0 ? r.qty * r.avgCost : 0), 0),
    [inventory, filter],
  );
  const negative = useMemo(() => filterInventory(inventory, filter).filter((r) => r.qty < 0), [inventory, filter]);

  // One detail row per matching voucher line so the item/size/package filters
  // are visible and the Excel/PDF exports carry the same columns.
  const detailRows = useMemo(() => {
    const prefix = `${year}-${String(month).padStart(2, "0")}`;
    const rows: {
      Number: string; Type: string; Date: string; Item: string; Size: string; Package: string;
      QtyKg: number; Status: string; _key: string;
    }[] = [];
    for (const v of fVouchers) {
      if (!v.date.startsWith(prefix) || v.status !== "posted") continue;
      const matched = filtered.linesByVoucher[v.id] ?? [];
      const src = isFilterActive(filter) ? matched : (linesByVoucher[v.id] ?? []);
      for (const l of src) {
        rows.push({
          Number: v.number, Type: v.type, Date: v.date,
          Item: itemMap.get(l.itemId)?.name ?? l.itemId, Size: l.size, Package: l.packageType,
          QtyKg: Math.round(l.qty * 100) / 100, Status: v.status, _key: l.id,
        });
      }
    }
    rows.sort((a, b) => a.Date.localeCompare(b.Date) || a.Number.localeCompare(b.Number));
    return rows;
  }, [fVouchers, filtered.linesByVoucher, linesByVoucher, itemMap, year, month, filter]);

  const exportRows = useMemo(
    () => detailRows.map(({ _key, ...rest }) => { void _key; return rest; }),
    [detailRows],
  );

  const months = Array.from({ length: 12 }, (_, i) => i + 1);
  const activeFilters = filterValueCount(filter) > 0;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="flex items-center gap-2 text-lg font-bold text-slate-800 dark:text-slate-100">
          <IconReports size={18} className="text-teal-500" />
          {t("reports_title")}
        </h1>
        <div className="flex gap-2">
          <Field label={t("reports_year")}>
            <Select value={year} onChange={(e) => setYear(Number(e.target.value))}>
              {[2025, 2026, 2027].map((y) => <option key={y} value={y}>{y}</option>)}
            </Select>
          </Field>
          <Field label={t("reports_month")}>
            <Select value={month} onChange={(e) => setMonth(Number(e.target.value))}>
              {months.map((m) => <option key={m} value={m}>{m}</option>)}
            </Select>
          </Field>
        </div>
      </div>

      <Card>
        <FilterBar
          filter={filter}
          onChange={setFilter}
          itemOptions={itemOptions}
          sizeOptions={sizeOptions}
          packageOptions={packageOptions}
        />
        {activeFilters && (
          <p className="mt-2 text-[11px] text-slate-400">
            {t("filter_results")}: {num(exportRows.length, locale)} · {kg(cur.r + cur.p + cur.d, locale)}
          </p>
        )}
      </Card>

      <div className="stagger grid grid-cols-2 gap-2 sm:grid-cols-3">
        <Kpi tone="teal" icon={<IconReceipt size={18} />} label={t("reports_received")} value={kg(cur.r, locale)} loading={!ready} />
        <Kpi tone="amber" icon={<IconPackagePlus size={18} />} label={t("reports_packed")} value={kg(cur.p, locale)} loading={!ready} />
        <Kpi tone="sky" icon={<IconTruck size={18} />} label={t("reports_disbursed")} value={kg(cur.d, locale)} loading={!ready} />
        <Kpi tone="violet" icon={<IconPercent size={18} />} label={t("reports_packingRate")} value={pct(cur.r ? (cur.p / cur.r) * 100 : 0, locale)} loading={!ready} />
        <Kpi tone="rose" icon={<IconTrendUp size={18} />} label={t("reports_disburseRate")} value={pct(cur.p ? (cur.d / cur.p) * 100 : 0, locale)} loading={!ready} />
        <Kpi tone="teal" icon={<IconWallet size={18} />} label={t("stock_value")} value={money(stockValue, locale)} loading={!ready} />
      </div>

      <Card>
        <h2 className="mb-2 text-sm font-bold text-slate-800 dark:text-slate-100">{t("reports_trend")}</h2>
        <div className="flex h-32 items-end gap-1">
          {monthly.map((m, i) => (
            <div key={m.m} className="flex flex-1 flex-col items-center gap-0.5">
              <div className="flex h-[100px] w-full items-end justify-center gap-0.5">
                <div className="animate-bar w-1.5 rounded-t bg-teal-500 sm:w-2" style={{ height: `${(m.r / maxV) * 100}%`, animationDelay: `${i * 25}ms` }} title={`${t("reports_received")}: ${m.r}`} />
                <div className="animate-bar w-1.5 rounded-t bg-amber-500 sm:w-2" style={{ height: `${(m.p / maxV) * 100}%`, animationDelay: `${i * 25 + 40}ms` }} title={`${t("reports_packed")}: ${m.p}`} />
                <div className="animate-bar w-1.5 rounded-t bg-sky-500 sm:w-2" style={{ height: `${(m.d / maxV) * 100}%`, animationDelay: `${i * 25 + 80}ms` }} title={`${t("reports_disbursed")}: ${m.d}`} />
              </div>
              <span className={`text-[9px] ${m.m === month ? "font-bold text-teal-500" : "text-slate-500"}`}>{m.m}</span>
            </div>
          ))}
        </div>
        <div className="mt-2 flex flex-wrap gap-3 text-[10px] text-slate-400">
          <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-teal-500" />{t("reports_received")}</span>
          <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-amber-500" />{t("reports_packed")}</span>
          <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-sky-500" />{t("reports_disbursed")}</span>
        </div>
      </Card>

      <Card>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-slate-800 dark:text-slate-100">{t("report_detail")}</h2>
          <div className="flex flex-wrap gap-2">
            <Btn variant="teal" size="sm" icon={<IconExcel />} onClick={() => { void exportExcel(`report-${year}-${month}.xlsx`, [{ name: "Detail", rows: exportRows }]); }}>Excel</Btn>
            <Btn variant="ghost" size="sm" icon={<IconPdf />} onClick={() => { void exportPdf(
              `report-${year}-${month}.pdf`,
              t("report_detail"),
              Object.keys(exportRows[0] ?? { Number: "" }),
              exportRows.map((r) => Object.values(r)),
              { subtitle: `${t("entry_date")}: ${year}-${String(month).padStart(2, "0")}` },
            ); }}>PDF</Btn>
            <ShareButton
              size="sm"
              label={t("share_report")}
              action={() => exportExcel(`report-${year}-${month}.xlsx`, [{ name: "Detail", rows: exportRows }], { title: `${t("report_detail")} ${year}-${String(month).padStart(2, "0")}` })}
            />
          </div>
        </div>
        {!ready ? <Skeleton rows={4} /> : detailRows.length === 0 ? <Empty text={t("empty")} /> : detailRows.length > VIRTUAL_MIN ? (
          // A busy month can hold thousands of vouchers: window the rows so the
          // DOM stays small (the Excel/PDF buttons above still export everything).
          <VirtualTable
            rows={detailRows}
            rowKey={(r) => r._key}
            rowHeight={34}
            height="56vh"
            caption={`${t("report_rows")}: ${num(detailRows.length, locale)}`}
            columns={[
              { key: "n", header: t("entry_number"), width: "1fr", render: (r) => <span className="font-semibold text-slate-700 dark:text-slate-200">{r.Number}</span> },
              { key: "d", header: t("entry_date"), width: "0.9fr", render: (r) => <span className="text-slate-400">{r.Date}</span> },
              { key: "i", header: t("entry_item"), width: "1.4fr", render: (r) => <span className="text-slate-700 dark:text-slate-200">{r.Item}</span> },
              { key: "s", header: t("entry_size"), width: "0.7fr", render: (r) => <span className="text-slate-400">{r.Size}</span> },
              { key: "p", header: t("entry_package"), width: "0.7fr", render: (r) => <span className="text-slate-400">{r.Package}</span> },
              { key: "q", header: t("entry_qty"), width: "0.8fr", align: "end", render: (r) => <span className="text-slate-600 dark:text-slate-300">{kg(r.QtyKg, locale)}</span> },
              { key: "st", header: t("entry_docStatus"), width: "0.7fr", render: (r) => <span className="text-slate-400">{r.Status}</span> },
            ]}
          />
        ) : (
          <div className="scrollbar-thin overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-slate-500">
                  <th className="py-1 text-start">{t("entry_number")}</th>
                  <th className="py-1 text-start">{t("entry_date")}</th>
                  <th className="py-1 text-start">{t("entry_item")}</th>
                  <th className="py-1 text-start">{t("entry_size")}</th>
                  <th className="py-1 text-start">{t("entry_package")}</th>
                  <th className="py-1 text-start">{t("entry_qty")}</th>
                  <th className="py-1 text-start">{t("entry_docStatus")}</th>
                </tr>
              </thead>
              <tbody>
                {detailRows.map((r) => (
                  <tr key={r._key} className="border-t border-slate-200/80 transition-colors hover:bg-slate-50 dark:border-slate-700/50 dark:hover:bg-slate-800/40">
                    <td className="py-1.5 text-slate-700 dark:text-slate-200">{r.Number}</td>
                    <td className="py-1.5 text-slate-400">{r.Date}</td>
                    <td className="py-1.5 text-slate-600 dark:text-slate-300">{r.Item}</td>
                    <td className="py-1.5 text-slate-400">{r.Size}</td>
                    <td className="py-1.5 text-slate-400">{r.Package}</td>
                    <td className="py-1.5 tabular-nums text-slate-600 dark:text-slate-300">{kg(r.QtyKg, locale)}</td>
                    <td className="py-1.5 text-slate-400">{r.Status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card>
        <h2 className="mb-2 flex items-center gap-1.5 text-sm font-bold text-slate-800 dark:text-slate-100">
          {negative.length > 0 && <IconAlert size={15} className="text-red-500" />}
          {t("stock_negative")}
          {negative.length > 0 && <span className="text-xs font-normal text-slate-400">({num(negative.length, locale)})</span>}
        </h2>
        {negative.length === 0 ? <Empty text={t("empty")} /> : (
          <div className="space-y-1">
            {negative.map((r) => (
              <div key={r.key} className="flex items-center justify-between rounded-lg bg-red-500/10 px-2.5 py-1.5 text-xs text-red-600 dark:text-red-300">
                <span>{r.batchNo} · {itemMap.get(r.itemId)?.name ?? r.itemId}</span><span className="tabular-nums">{kg(r.qty, locale)}</span>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
