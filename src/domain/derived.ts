import { db } from "@/db/schema";
import type { AlertItem, Batch, VoucherLine } from "@/types";

// Derived read models: `batches` (for FEFO / expiry) and `alerts` (exceptions,
// negative stock, unposted drafts, expiring stock). Rebuilt from the source of
// truth (inventory + vouchers) so they can never drift after offline edits.

const EXPIRY_WARN_DAYS = 30;

export async function rebuildDerived(): Promise<void> {
  const [inventory, vouchers, lines] = await Promise.all([
    db.inventory.toArray(),
    db.vouchers.toArray(),
    db.voucherLines.toArray(),
  ]);

  // ---- batches: one row per (item, batch, stage, warehouse) ----
  const voucherById = new Map(vouchers.map((v) => [v.id, v]));
  const lineByVoucher = new Map<string, VoucherLine[]>();
  for (const l of lines) {
    const arr = lineByVoucher.get(l.voucherId) ?? [];
    arr.push(l);
    lineByVoucher.set(l.voucherId, arr);
  }

  const received = new Map<string, { qty: number; at: number }>();
  for (const v of vouchers) {
    if (v.type !== "receipt" || v.status === "cancelled") continue;
    for (const l of lineByVoucher.get(v.id) ?? []) {
      const key = `${l.itemId}|${l.batchNo ?? v.batchNo ?? "NA"}`;
      const prev = received.get(key) ?? { qty: 0, at: v.createdAt };
      received.set(key, { qty: prev.qty + l.qty, at: Math.min(prev.at, v.createdAt) });
    }
  }

  const existingBatches = await db.batches.toArray();
  const expiryByBatch = new Map(existingBatches.map((b) => [`${b.itemId}|${b.batchNo}`, b]));
  const batchRows: Batch[] = [];
  for (const r of inventory) {
    const key = `${r.itemId}|${r.batchNo}`;
    const open = received.get(key);
    const known = expiryByBatch.get(key);
    batchRows.push({
      id: known?.id ?? `bt-${r.itemId}-${r.batchNo}-${r.stage}-${r.warehouseId}`,
      batchNo: r.batchNo,
      itemId: r.itemId,
      size: r.size,
      packageType: r.packageType,
      warehouseId: r.warehouseId,
      location: r.location,
      stage: r.stage,
      receivedQty: open?.qty ?? Math.max(r.qty, 0),
      remainingQty: r.qty,
      expiryDate: known?.expiryDate,
      receivedAt: open?.at ?? r.updatedAt,
      temperature: known?.temperature,
      qualityStatus: r.qualityStatus,
    });
  }
  await db.batches.clear();
  await db.batches.bulkPut(batchRows);

  // ---- alerts ----
  const alerts: AlertItem[] = [];
  const now = Date.now();
  const itemNames = new Map((await db.items.toArray()).map((i) => [i.id, i.name]));

  for (const r of inventory) {
    const name = itemNames.get(r.itemId) ?? r.itemId;
    if (r.qty < -1e-9) {
      alerts.push({
        id: `al-neg-${r.key}`, kind: "negative", severity: "critical",
        title: `مخزون سالب: ${name} · ${r.batchNo}`,
        detail: `${r.qty} kg`, at: now,
      });
    }
    if (r.qualityStatus === "reserved" && r.qty > 0) {
      alerts.push({
        id: `al-res-${r.key}`, kind: "reserved", severity: "info",
        title: `كمية محجوزة: ${name} · ${r.batchNo}`,
        detail: `${r.qty} kg`, at: now,
      });
    }
  }

  for (const b of batchRows) {
    if (!b.expiryDate || b.remainingQty <= 0) continue;
    const days = Math.round((new Date(b.expiryDate).getTime() - now) / 86400000);
    const name = itemNames.get(b.itemId) ?? b.itemId;
    if (days < 0) {
      alerts.push({
        id: `al-exp-${b.id}`, kind: "expired", severity: "critical",
        title: `منتهي الصلاحية: ${name} · ${b.batchNo}`,
        detail: b.expiryDate, at: now,
      });
    } else if (days <= EXPIRY_WARN_DAYS) {
      alerts.push({
        id: `al-expn-${b.id}`, kind: "expiry_near", severity: "warning",
        title: `قرب انتهاء الصلاحية: ${name} · ${b.batchNo}`,
        detail: `${days} يوم`, at: now,
      });
    }
    if (typeof b.temperature === "number" && b.temperature > -18 && b.warehouseId === "wh-2") {
      alerts.push({
        id: `al-tmp-${b.id}`, kind: "temperature", severity: "warning",
        title: `حرارة التجميد: ${name} · ${b.batchNo}`,
        detail: `${b.temperature}°`, at: now,
      });
    }
  }

  for (const v of vouchers) {
    if (v.status === "draft") {
      alerts.push({
        id: `al-unp-${v.id}`, kind: "unposted", severity: "warning",
        title: `سند غير مرحّل: ${v.number}`,
        detail: v.type, at: v.createdAt,
      });
    }
  }

  await db.alerts.clear();
  await db.alerts.bulkPut(alerts);
}
