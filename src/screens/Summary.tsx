import { useDeferredValue, useMemo, useState } from "react";
import { useI18n } from "@/i18n";
import ScanModal from "@/components/ScanModal";
import VirtualTable from "@/components/VirtualTable";
import FilterBar, { useFilterOptions } from "@/components/FilterBar";
import ShareButton from "@/components/ShareButton";
import { kg, num } from "@/lib/format";
import { exportExcel, exportPdf } from "@/lib/export";
import type { ShareOutcome } from "@/lib/share";
import { notify } from "@/lib/toast";
import { emptyFilter, filterInventory, filterValueCount } from "@/domain/filters";
import type { FilterSet } from "@/domain/filters";
import { Card, Btn, Input, Kpi, Empty, Skeleton } from "@/components/ui";
import { IconSearch, IconExcel, IconPdf, IconPackage, IconPackageOpen, IconBoxes, IconRows, IconScan } from "@/components/icons";
import { useData } from "@/store/data";

const PAGE = 50;
// Above this many filtered rows the table switches to windowed rendering.
const VIRTUAL_MIN = 120;

export default function Summary() {
  const { t, locale } = useI18n();
  const ready = useData((s) => s.ready);
  const inventory = useData((s) => s.inventory);
  const items = useData((s) => s.items);
  const [q, setQ] = useState("");
  const [onlyStock, setOnlyStock] = useState(false);
  const [filter, setFilter] = useState<FilterSet>(emptyFilter());
  const [limit, setLimit] = useState(PAGE);
  const [scanOpen, setScanOpen] = useState(false);

  // Search input stays instant; the heavy filter runs against the deferred
  // value so typing never blocks on large inventories.
  const needle = useDeferredValue(q.trim().toLowerCase());

  const itemMap = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  const { itemOptions, sizeOptions, packageOptions } = useFilterOptions(items, inventory);

  const rows = useMemo(() => {
    return filterInventory(inventory, filter)
      .filter((r) => (onlyStock ? r.qty > 0 : true))
      .filter((r) => {
        if (!needle) return true;
        const it = itemMap.get(r.itemId);
        return (
          !!it && (it.name.toLowerCase().includes(needle) || it.code.toLowerCase().includes(needle) || (it.barcode ?? "").includes(needle)) ||
          r.batchNo.toLowerCase().includes(needle)
        );
      })
      .sort((a, b) => Math.abs(b.qty) - Math.abs(a.qty));
  }, [inventory, needle, onlyStock, itemMap, filter]);

  const totals = useMemo(() => {
    let packed = 0, raw = 0;
    for (const r of rows) {
      if (r.stage === "packed") packed += r.qty; else raw += r.qty;
    }
    return { packed, raw };
  }, [rows]);

  const visible = rows.slice(0, limit);

  const excelRows = useMemo(() => rows.map((r) => ({
    Item: itemMap.get(r.itemId)?.name ?? r.itemId,
    Code: itemMap.get(r.itemId)?.code ?? "",
    Size: r.size, Package: r.packageType, Warehouse: r.warehouseId,
    Location: r.location, Batch: r.batchNo, Stage: r.stage, QtyKg: r.qty, AvgCost: Math.round(r.avgCost),
  })), [rows, itemMap]);

  const reportOutcome = (res: ShareOutcome) => {
    const tone = res.status === "shared" || res.status === "saved" ? "ok" : res.status === "cancelled" ? "warn" : "err";
    const key = res.status === "shared" ? "share_ok" : res.status === "saved" ? "share_saved" : res.status === "cancelled" ? "share_cancelled" : res.status === "unavailable" ? "share_unavailable" : "share_failed";
    notify(t(key), tone);
  };

  const filterCount = filterValueCount(filter);

  return (
    <div className="space-y-4">
      <h1 className="flex items-center gap-2 text-lg font-bold text-slate-800 dark:text-slate-100">
        <IconScan size={18} className="text-teal-500" />
        {t("summary_title")}
      </h1>

      <Card>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-48 flex-1">
            <IconSearch size={16} className="pointer-events-none absolute inset-y-0 start-2.5 my-auto text-slate-400" />
            <Input
              value={q} onChange={(e) => { setQ(e.target.value); setLimit(PAGE); }}
              placeholder={t("summary_barcode")} className="ps-8 pe-10"
            />
            <button
              onClick={() => setScanOpen(true)}
              title={t("summary_scan")} aria-label={t("summary_scan")}
              className="absolute inset-y-1 end-1 flex w-8 items-center justify-center rounded-lg text-teal-600 transition-colors hover:bg-teal-500/10 dark:text-teal-300"
            >
              <IconScan size={17} />
            </button>
          </div>
          <label className="flex cursor-pointer items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
            <input type="checkbox" className="accent-teal-600" checked={onlyStock} onChange={(e) => setOnlyStock(e.target.checked)} />
            {t("summary_onlyWithStock")}
          </label>
          <Btn variant="teal" icon={<IconExcel />} onClick={async () => reportOutcome(await exportExcel("summary.xlsx", [{ name: "Summary", rows: excelRows }]))}>Excel</Btn>
          <Btn variant="ghost" icon={<IconPdf />} onClick={async () => reportOutcome(await exportPdf(
            "summary.pdf",
            t("summary_title"),
            Object.keys(excelRows[0] ?? { Item: "" }),
            excelRows.map((r) => Object.values(r)),
            { subtitle: filterCount > 0 ? `${t("filter_active")}: ${num(filterCount, locale)}` : undefined },
          ))}>PDF</Btn>
          <ShareButton
            label={t("share_summary")}
            action={async () => exportExcel(`summary-${new Date().toISOString().slice(0, 10)}.xlsx`, [{ name: "Summary", rows: excelRows }], { title: t("summary_title") })}
          />
        </div>
        <div className="mt-3 border-t border-slate-200/70 pt-3 dark:border-slate-700/50">
          <FilterBar
            filter={filter}
            onChange={(f) => { setFilter(f); setLimit(PAGE); }}
            itemOptions={itemOptions}
            sizeOptions={sizeOptions}
            packageOptions={packageOptions}
          />
          {filterCount > 0 && (
            <p className="mt-2 text-[11px] text-slate-400">
              {t("filter_results")}: {num(rows.length, locale)} / {num(inventory.length, locale)}
            </p>
          )}
        </div>
      </Card>

      <div className="stagger grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Kpi tone="teal" icon={<IconPackage size={18} />} label={t("summary_totalPacked")} value={kg(totals.packed, locale)} loading={!ready} />
        <Kpi tone="sky" icon={<IconPackageOpen size={18} />} label={t("summary_rawStock")} value={kg(totals.raw, locale)} loading={!ready} />
        <Kpi tone="violet" icon={<IconBoxes size={18} />} label={t("summary_remaining")} value={kg(totals.packed + totals.raw, locale)} loading={!ready} />
        <Kpi tone="amber" icon={<IconRows size={18} />} label={t("report_rows")} value={num(rows.length, locale)} loading={!ready} />
      </div>

      <Card>
        {!ready ? <Skeleton rows={6} /> : rows.length === 0 ? <Empty text={t("empty")} icon={<IconSearch size={22} />} /> : rows.length > VIRTUAL_MIN ? (
          // Windowed rendering for large inventories: the DOM holds ~30 rows
          // regardless of dataset size (the «عرض المزيد» pager is for small sets).
          <VirtualTable
            rows={rows}
            rowKey={(r) => r.key}
            rowHeight={36}
            height="62vh"
            caption={`${t("report_rows")}: ${num(rows.length, locale)}`}
            columns={[
              { key: "item", header: t("entry_item"), width: "1.6fr", render: (r) => <span className="font-semibold text-slate-700 dark:text-slate-200">{itemMap.get(r.itemId)?.name ?? r.itemId}</span> },
              { key: "size", header: t("entry_size"), width: "0.8fr", render: (r) => <span className="text-slate-400">{r.size}</span> },
              { key: "pkg", header: t("entry_package"), width: "0.8fr", render: (r) => <span className="text-slate-400">{r.packageType}</span> },
              { key: "batch", header: t("entry_batch"), width: "0.9fr", render: (r) => <span className="text-slate-400">{r.batchNo}</span> },
              { key: "qty", header: t("entry_qty"), width: "0.8fr", align: "end", render: (r) => <span className={r.qty < 0 ? "font-semibold text-red-500" : "text-slate-700 dark:text-slate-200"}>{kg(r.qty, locale)}</span> },
              { key: "cost", header: t("entry_unitCost"), width: "0.7fr", align: "end", render: (r) => <span className="text-slate-400">{num(r.avgCost, locale)}</span> },
            ]}
          />
        ) : (
          <>
            <div className="scrollbar-thin overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-slate-500">
                    <th className="py-1 text-start">{t("entry_item")}</th>
                    <th className="py-1 text-start">{t("entry_size")}</th>
                    <th className="py-1 text-start">{t("entry_package")}</th>
                    <th className="py-1 text-start">{t("entry_batch")}</th>
                    <th className="py-1 text-start">{t("entry_qty")}</th>
                    <th className="py-1 text-start">{t("entry_unitCost")}</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((r) => (
                    <tr key={r.key} className="border-t border-slate-200/80 transition-colors hover:bg-slate-50 dark:border-slate-700/50 dark:hover:bg-slate-800/40">
                      <td className="py-1.5 font-semibold text-slate-700 dark:text-slate-200">{itemMap.get(r.itemId)?.name ?? r.itemId}</td>
                      <td className="py-1.5 text-slate-400">{r.size}</td>
                      <td className="py-1.5 text-slate-400">{r.packageType}</td>
                      <td className="py-1.5 text-slate-400">{r.batchNo}</td>
                      <td className={`py-1.5 tabular-nums ${r.qty < 0 ? "text-red-500" : "text-slate-700 dark:text-slate-200"}`}>{kg(r.qty, locale)}</td>
                      <td className="py-1.5 text-slate-400 tabular-nums">{num(r.avgCost, locale)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {rows.length > visible.length && (
              <div className="mt-3 text-center">
                <Btn variant="soft" size="sm" onClick={() => setLimit((n) => n + PAGE)}>
                  {t("showMore")} · {num(rows.length - visible.length, locale)}
                </Btn>
              </div>
            )}
          </>
        )}
      </Card>

      <ScanModal
        open={scanOpen}
        onClose={() => setScanOpen(false)}
        onDetected={(v) => { setQ(v); setLimit(PAGE); }}
      />
    </div>
  );
}
