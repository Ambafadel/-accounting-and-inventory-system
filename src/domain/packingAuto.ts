import type { Voucher, VoucherLine } from "@/types";
import { db } from "@/db/schema";
import { inventoryKey } from "./inventoryKey";

// ---------------------------------------------------------------------------
// Auto-link of *unpacked / partly packed* receipts to a new packing voucher
// «عن طريق المفتاح» — by the inventory key.
//
// The raw inventory ledger is the source of truth for «what is still raw»
// (a posted receipt adds raw stock under its key; a posted packing consumes
// raw stock from the same key). So for every posted receipt line we compute
// its raw key:
//
//   item · size · package · receipt.warehouse · receipt.location · batch (raw)
//
// and distribute the raw balance of that key across the receipt lines that
// share it, oldest first (FIFO). A line with `remaining > 0` is «لم يُغلف أو
// لم يُغلف بالكامل». `autoLinkDraws()` then allocates those remaining
// quantities to the packing lines whose key (item/size/package + the packing
// voucher's warehouse) matches, up to the 5-link cap of the packing voucher.
// ---------------------------------------------------------------------------

export interface UnpackedReceiptLine {
  voucher: Voucher;
  line: VoucherLine;
  /** Raw inventory key of the receipt line (the link is made by this key). */
  key: string;
  /** Quantity booked by the receipt line. */
  received: number;
  /** Quantity still raw (not packed) for this line. */
  remaining: number;
  /** 0..1 — share of the line already packed. */
  packedRatio: number;
  warehouseId: string;
  location: string;
  batchNo: string;
}

/** The raw inventory key a receipt line books its stock into (mirrors applyReceipt). */
export function receiptLineKey(receipt: Voucher, line: VoucherLine): string {
  return inventoryKey({
    itemId: line.itemId,
    size: line.size,
    packageType: line.packageType,
    warehouseId: receipt.warehouseId ?? "main",
    location: receipt.location ?? "default",
    batchNo: line.batchNo ?? receipt.batchNo ?? "NA",
    stage: "raw",
  });
}

/**
 * Pure allocation: distribute the raw balance of each key across the receipt
 * lines that book into it, FIFO (oldest receipt first). Returns one entry per
 * posted receipt line (including fully packed ones, with remaining 0).
 */
export function allocateUnpacked(
  receipts: Voucher[],
  receiptLines: VoucherLine[],
  rawRows: { key: string; qty: number; stage?: string }[],
): UnpackedReceiptLine[] {
  const postedReceipts = receipts
    .filter((v) => v.type === "receipt" && v.status === "posted")
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0) || a.number.localeCompare(b.number));
  const byId = new Map(postedReceipts.map((v) => [v.id, v]));
  const order = new Map<string, number>();
  postedReceipts.forEach((v, i) => order.set(v.id, i));

  const rawByKey = new Map<string, number>();
  for (const r of rawRows) {
    if (r.stage && r.stage !== "raw") continue;
    if (!(r.qty > 0)) continue;
    rawByKey.set(r.key, (rawByKey.get(r.key) ?? 0) + r.qty);
  }

  // Lines of posted receipts, FIFO order (voucher order, then line order).
  const eligible = receiptLines
    .map((l, i) => ({ l, i }))
    .filter(({ l }) => byId.has(l.voucherId) && l.qty > 0)
    .sort((a, b) => (order.get(a.l.voucherId)! - order.get(b.l.voucherId)!) || a.i - b.i)
    .map(({ l }) => l);

  const groupByKey = new Map<string, VoucherLine[]>();
  for (const l of eligible) {
    const v = byId.get(l.voucherId)!;
    const key = receiptLineKey(v, l);
    const arr = groupByKey.get(key);
    if (arr) arr.push(l); else groupByKey.set(key, [l]);
  }

  const remainingByLine = new Map<string, number>();
  for (const [key, group] of groupByKey) {
    let pool = rawByKey.get(key) ?? 0;
    for (const l of group) {
      const take = Math.max(0, Math.min(l.qty, pool));
      remainingByLine.set(l.id, take);
      pool -= take;
    }
  }

  return eligible.map((l) => {
    const v = byId.get(l.voucherId)!;
    const remaining = remainingByLine.get(l.id) ?? 0;
    return {
      voucher: v,
      line: l,
      key: receiptLineKey(v, l),
      received: l.qty,
      remaining,
      packedRatio: l.qty > 0 ? (l.qty - remaining) / l.qty : 0,
      warehouseId: v.warehouseId ?? "main",
      location: v.location ?? "default",
      batchNo: l.batchNo ?? v.batchNo ?? "NA",
    };
  });
}

export interface PackingNeed {
  itemId: string;
  size: string;
  packageType: string;
  qty: number;
}

export interface AutoLinkDraw {
  receiptVoucherId: string;
  receiptLineId: string;
  batchNo: string;
  qty: number;
  /** Raw inventory key the qty is drawn from. */
  key: string;
}

export interface AutoLinkResult {
  draws: AutoLinkDraw[];
  /** Total packing qty that could not be covered by unpacked receipts. */
  uncovered: number;
  /** True when the 5-link cap stopped the allocation early. */
  capped: boolean;
}

export const MAX_PACKING_LINKS = 5;

/**
 * Pure allocation of unpacked receipt quantities to packing lines «by key».
 * Matching: item + size + package of the packing line, and (when given) the
 * packing voucher's warehouse; the batch is whatever the raw key carries.
 */
export function autoLinkDraws(
  unpacked: UnpackedReceiptLine[],
  needs: PackingNeed[],
  opts?: { warehouseId?: string; maxLinks?: number },
): AutoLinkResult {
  const maxLinks = opts?.maxLinks ?? MAX_PACKING_LINKS;
  const warehouseId = opts?.warehouseId;

  // Merge adjacent needs sharing the same (item,size,package), preserving order.
  const grouped: PackingNeed[] = [];
  for (const n of needs) {
    if (!n.itemId || !(n.qty > 0)) continue;
    const hit = grouped.find((g) => g.itemId === n.itemId && g.size === n.size && g.packageType === n.packageType);
    if (hit) hit.qty += n.qty;
    else grouped.push({ ...n });
  }

  const remaining = new Map<string, number>();
  for (const u of unpacked) remaining.set(u.line.id, u.remaining);

  const draws: AutoLinkDraw[] = [];
  const drawnLines = new Set<string>();
  let uncovered = 0;
  let capped = false;

  outer: for (const need of grouped) {
    let left = need.qty;
    for (const u of unpacked) {
      if (left <= 1e-9) break;
      if (u.line.itemId !== need.itemId) continue;
      if (u.line.size !== need.size) continue;
      if (u.line.packageType !== need.packageType) continue;
      if (warehouseId && u.warehouseId !== warehouseId) continue;
      const avail = remaining.get(u.line.id) ?? 0;
      if (avail <= 1e-9) continue;
      const take = Math.min(left, avail);
      if (!drawnLines.has(u.line.id) && draws.length >= maxLinks) {
        capped = true;
        break outer;
      }
      const existing = draws.find((d) => d.receiptLineId === u.line.id);
      if (existing) existing.qty += take;
      else {
        draws.push({
          receiptVoucherId: u.voucher.id,
          receiptLineId: u.line.id,
          batchNo: u.batchNo,
          qty: take,
          key: u.key,
        });
        drawnLines.add(u.line.id);
      }
      remaining.set(u.line.id, avail - take);
      left -= take;
    }
    uncovered += Math.max(0, left);
  }

  return { draws, uncovered, capped };
}

/** Load the receipts / lines / raw stock and compute per-line unpacked remainder. */
export async function loadUnpackedReceiptLines(): Promise<UnpackedReceiptLine[]> {
  const [receipts, allLines, inventory] = await Promise.all([
    db.vouchers.where("type").equals("receipt").toArray(),
    db.voucherLines.toArray(),
    db.inventory.toArray(),
  ]);
  const postedIds = new Set(receipts.filter((v) => v.status === "posted").map((v) => v.id));
  const lines = allLines.filter((l) => postedIds.has(l.voucherId));
  const rawRows = inventory
    .filter((r) => r.stage === "raw" && r.qty > 0)
    .map((r) => ({ key: r.key, qty: r.qty, stage: r.stage }));
  return allocateUnpacked(receipts, lines, rawRows).filter((u) => u.remaining > 1e-9);
}

/**
 * DB-backed entry point used by the packing screen: links every packing line
 * to the unpacked / partly packed receipt lines, by key (FIFO).
 */
export async function computeAutoLinks(params: {
  lines: PackingNeed[];
  warehouseId?: string;
  maxLinks?: number;
}): Promise<AutoLinkResult> {
  const needs = params.lines.filter((l) => l.itemId && l.qty > 0);
  if (needs.length === 0) return { draws: [], uncovered: 0, capped: false };
  const unpacked = await loadUnpackedReceiptLines();
  return autoLinkDraws(unpacked, needs, { warehouseId: params.warehouseId, maxLinks: params.maxLinks });
}
