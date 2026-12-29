import { useEffect, useMemo, useState } from "react";
import { useI18n } from "@/i18n";
import { db } from "@/db/schema";
import { kg, num } from "@/lib/format";
import { exportExcel, exportPdf } from "@/lib/export";
import { Card, Btn, Input, Kpi, Empty } from "@/components/ui";
import type { InventoryBalance, Item } from "@/types";

export default function Summary() {
  const { t, locale } = useI18n();
  const [inventory, setInventory] = useState<InventoryBalance[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [q, setQ] = useState("");
  const [onlyStock, setOnlyStock] = useState(false);

  useEffect(() => {
    Promise.all([db.inventory.toArray(), db.items.toArray()]).then(([i, it]) => { setInventory(i); setItems(it); });
  }, []);

  const itemById = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return inventory
      .filter((r) => (onlyStock ? r.qty > 0 : true))
      .filter((r) => {
        if (!needle) return true;
        const it = itemById.get(r.itemId);
        return (
          it?.name.toLowerCase().includes(needle) ||
          it?.code.toLowerCase().includes(needle) ||
          it?.barcode?.includes(needle) ||
          r.batchNo.toLowerCase().includes(needle)
        );
      })
      .sort((a, b) => b.qty - a.qty);
  }, [inventory, q, onlyStock, itemById]);

  const totalPacked = rows.filter((r) => r.stage === "packed").reduce((s, r) => s + r.qty, 0);
  const totalRaw = rows.filter((r) => r.stage !== "packed").reduce((s, r) => s + r.qty, 0);

  const excelRows = rows.map((r) => ({
    Item: itemById.get(r.itemId)?.name ?? r.itemId,
    Code: itemById.get(r.itemId)?.code ?? "",
    Size: r.size, Package: r.packageType, Warehouse: r.warehouseId,
    Location: r.location, Batch: r.batchNo, Stage: r.stage, QtyKg: r.qty, AvgCost: Math.round(r.avgCost),
  }));

  return (
    <div className="space-y-4">
      <h1 className="text-lg font-bold text-slate-800 dark:text-slate-100">{t("summary_title")}</h1>

      <Card>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            value={q} onChange={(e) => setQ(e.target.value)}
            placeholder={t("summary_barcode")} className="min-w-48 flex-1"
          />
          <label className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
            <input type="checkbox" checked={onlyStock} onChange={(e) => setOnlyStock(e.target.checked)} />
            {t("summary_onlyWithStock")}
          </label>
          <Btn variant="teal" onClick={() => exportExcel("summary.xlsx", [{ name: "Summary", rows: excelRows }])}>
            Excel ⬇
          </Btn>
          <Btn variant="ghost" onClick={() => exportPdf("summary.pdf", t("summary_title"), Object.keys(excelRows[0] ?? { Item: "" }), excelRows.map((r) => Object.values(r)))}>
            PDF ⬇
          </Btn>
        </div>
      </Card>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Kpi label={t("summary_totalPacked")} value={kg(totalPacked, locale)} />
        <Kpi label={t("summary_rawStock")} value={kg(totalRaw, locale)} />
        <Kpi label={t("summary_remaining")} value={kg(totalPacked + totalRaw, locale)} />
        <Kpi label={t("report_rows")} value={num(rows.length, locale)} />
      </div>

      <Card>
        {rows.length === 0 ? <Empty text={t("empty")} /> : (
          <div className="overflow-x-auto">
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
                {rows.map((r) => (
                  <tr key={r.key} className="border-t border-slate-700/50">
                    <td className="py-1.5 font-semibold text-slate-700 dark:text-slate-200">{itemById.get(r.itemId)?.name ?? r.itemId}</td>
                    <td className="py-1.5 text-slate-400">{r.size}</td>
                    <td className="py-1.5 text-slate-400">{r.packageType}</td>
                    <td className="py-1.5 text-slate-400">{r.batchNo}</td>
                    <td className="py-1.5 text-slate-700 dark:text-slate-200">{kg(r.qty, locale)}</td>
                    <td className="py-1.5 text-slate-400">{num(r.avgCost, locale)}</td>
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
