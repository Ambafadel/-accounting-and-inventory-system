import type { InventoryBalance, StockMovement, Voucher, VoucherLine } from "@/types";
import { db } from "@/db/schema";
import { inventoryKey } from "./inventoryKey";
import { randomId } from "@/lib/format";
import { enqueue } from "./sync";
import { rebuildDerived } from "./derived";

function lineCost(l: VoucherLine): number {
  return (l.unitCost ?? 0) + (l.extraUnitCost ?? 0);
}

// Apply (or re-apply) a receipt voucher to inventory. Uses weighted-average cost.
export async function applyReceipt(v: Voucher, lines: VoucherLine[]): Promise<void> {
  await db.transaction("rw", db.inventory, db.movements, db.outbox, async () => {
    for (const l of lines) {
      const key = inventoryKey({
        itemId: l.itemId,
        size: l.size,
        packageType: l.packageType,
        warehouseId: v.warehouseId ?? "main",
        location: v.location ?? "default",
        batchNo: l.batchNo ?? v.batchNo ?? "NA",
        stage: "raw",
      });
      const existing = await db.inventory.get(key);
      const addedCost = lineCost(l);
      let avgCost = addedCost;
      let qty = l.qty;
      if (existing) {
        const totalCost = existing.qty * existing.avgCost + l.qty * addedCost;
        qty = existing.qty + l.qty;
        avgCost = qty > 0 ? totalCost / qty : addedCost;
      }
      const balance: InventoryBalance = {
        key,
        itemId: l.itemId,
        size: l.size,
        packageType: l.packageType,
        warehouseId: v.warehouseId ?? "main",
        location: v.location ?? "default",
        batchNo: l.batchNo ?? v.batchNo ?? "NA",
        stage: "raw",
        qty,
        avgCost,
        qualityStatus: l.qualityStatus ?? "passed",
        updatedAt: Date.now(),
      };
      await db.inventory.put(balance);
      await recordMovement(v, l, l.qty, qty, key);
    }
  });
  await rebuildDerived();
}

// Packing converts raw stock into packed (envelope) stock. It draws from the
// linked receipts (via packing_receipt_links) and writes the packed inventory
// under the packing voucher's own output batch. Source rows are resolved from
// the linked RECEIPT line (not from the packed line) because size/package may
// legitimately differ before vs. after packing.
export async function applyPacking(
  v: Voucher,
  lines: VoucherLine[],
  links: { receiptVoucherId: string; receiptLineId?: string; batchNo: string; qty: number }[],
): Promise<void> {
  await db.transaction("rw", db.inventory, db.movements, db.outbox, db.vouchers, db.voucherLines, async () => {
    // 1) consume raw stock from the source receipt batches (negative movement)
    const consumed = new Map<string, { qty: number; line?: VoucherLine; vId: string }>();
    for (const lnk of links) {
      let src: VoucherLine | undefined;
      let receipt: Voucher | undefined;
      if (lnk.receiptLineId) {
        src = await db.voucherLines.get(lnk.receiptLineId);
        if (src) receipt = await db.vouchers.get(src.voucherId);
      }
      if (!src) {
        // fall back to the first line of the referenced receipt matching the batch
        const rv = await db.vouchers.get(lnk.receiptVoucherId);
        receipt = rv;
        if (rv) {
          const rl = await db.voucherLines.where("voucherId").equals(rv.id).toArray();
          src = rl.find((x) => (x.batchNo ?? rv.batchNo) === lnk.batchNo) ?? rl[0];
        }
      }
      if (!src) continue;
      const key = inventoryKey({
        itemId: src.itemId,
        size: src.size,
        packageType: src.packageType,
        warehouseId: receipt?.warehouseId ?? v.warehouseId ?? "main",
        location: receipt?.location ?? v.location ?? "default",
        batchNo: src.batchNo ?? lnk.batchNo,
        stage: "raw",
      });
      const prev = consumed.get(key);
      consumed.set(key, { qty: (prev?.qty ?? 0) + lnk.qty, line: src, vId: lnk.receiptVoucherId });
    }
    for (const [key, entry] of consumed) {
      const existing = await db.inventory.get(key);
      if (!existing) continue;
      const newQty = existing.qty - entry.qty;
      await db.inventory.put({ ...existing, qty: newQty, updatedAt: Date.now() });
      await recordMovement(v, entry.line, -entry.qty, newQty, key);
    }
    // 2) emit packed stock under the packing batch
    for (const l of lines) {
      const key = inventoryKey({
        itemId: l.itemId,
        size: l.size,
        packageType: l.packageType,
        warehouseId: v.warehouseId ?? "main",
        location: v.location ?? "default",
        batchNo: v.outBatchNo ?? l.batchNo ?? v.batchNo ?? "PKG",
        stage: "packed",
      });
      const existing = await db.inventory.get(key);
      const qty = l.qty;
      const extra = (v.packingCost ?? 0) + (v.laborCost ?? 0) + (v.transportCost ?? 0);
      const cost = lineCost(l) || (existing?.avgCost ?? 0) + (qty > 0 ? extra / qty : 0);
      let avgCost = cost;
      let totalQty = qty;
      if (existing) {
        const totalCost = existing.qty * existing.avgCost + qty * cost;
        totalQty = existing.qty + qty;
        avgCost = totalQty > 0 ? totalCost / totalQty : cost;
      }
      await db.inventory.put({
        key,
        itemId: l.itemId,
        size: l.size,
        packageType: l.packageType,
        warehouseId: v.warehouseId ?? "main",
        location: v.location ?? "default",
        batchNo: v.outBatchNo ?? l.batchNo ?? v.batchNo ?? "PKG",
        stage: "packed",
        qty: totalQty,
        avgCost,
        qualityStatus: l.qualityStatus ?? "passed",
        updatedAt: Date.now(),
      });
      await recordMovement(v, l, qty, totalQty, key);
    }
  });
  await rebuildDerived();
}

// Disbursement reduces packed/available stock (negative movement).
export async function applyDisbursement(v: Voucher, lines: VoucherLine[]): Promise<void> {
  await db.transaction("rw", db.inventory, db.movements, db.outbox, async () => {
    for (const l of lines) {
      // Disbursements normally ship packed stock; if no packed row exists for
      // the batch we fall back to the raw row so legacy/seed data still works.
      let key = inventoryKey({
        itemId: l.itemId,
        size: l.size,
        packageType: l.packageType,
        warehouseId: v.warehouseId ?? "main",
        location: v.location ?? "default",
        batchNo: l.batchNo ?? v.batchNo ?? "NA",
        stage: "packed",
      });
      let existing = await db.inventory.get(key);
      if (!existing) {
        const rawKey = inventoryKey({
          itemId: l.itemId,
          size: l.size,
          packageType: l.packageType,
          warehouseId: v.warehouseId ?? "main",
          location: v.location ?? "default",
          batchNo: l.batchNo ?? v.batchNo ?? "NA",
          stage: "raw",
        });
        const rawRow = await db.inventory.get(rawKey);
        if (rawRow) { key = rawKey; existing = rawRow; }
      }
      const newQty = (existing?.qty ?? 0) - l.qty;
      if (existing) {
        await db.inventory.put({ ...existing, qty: newQty, updatedAt: Date.now() });
      } else {
        // Allow negative only as an exception (tracked via quality/exceptions tab)
        await db.inventory.put({
          key,
          itemId: l.itemId,
          size: l.size,
          packageType: l.packageType,
          warehouseId: v.warehouseId ?? "main",
          location: v.location ?? "default",
          batchNo: l.batchNo ?? v.batchNo ?? "NA",
          stage: "packed",
          qty: newQty,
          avgCost: lineCost(l),
          qualityStatus: l.qualityStatus ?? "passed",
          updatedAt: Date.now(),
        });
      }
      await recordMovement(v, l, -l.qty, newQty, key);
    }
  });
  await rebuildDerived();
}

async function recordMovement(
  v: Voucher,
  l: VoucherLine | undefined,
  delta: number,
  balanceAfter: number,
  key: string,
) {
  const p = parseKeySafe(key);
  const m: StockMovement = {
    id: randomId(),
    voucherId: v.id,
    type: v.type,
    itemId: p.itemId,
    size: p.size,
    packageType: p.packageType,
    warehouseId: p.warehouseId,
    location: p.location,
    batchNo: p.batchNo,
    delta,
    balanceAfter,
    at: Date.now(),
    note: l?.notes,
  };
  await db.movements.add(m);
  await enqueue("stock_movements", m.id, "upsert", m);
}

function parseKeySafe(key: string) {
  const [itemId, size, packageType, warehouseId, location, batchNo] = key.split("\u0000");
  return { itemId, size, packageType, warehouseId, location, batchNo };
}
