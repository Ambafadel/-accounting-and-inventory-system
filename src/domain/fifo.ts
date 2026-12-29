import type { PackingReceiptLink, VoucherLine } from "@/types";
import { db } from "@/db/schema";

// FIFO allocation for packing: a packing voucher may draw from up to 5 receipt
// vouchers. We consume the oldest eligible batches first (FEFO would prefer
// earliest expiry; the spec uses FIFO by receipt order for packing draws).

export interface FifoDraw {
  receiptVoucherId: string;
  receiptLineId: string;
  batchNo: string;
  qty: number;
}

// Given a packaging request, auto-fill draws from open receipt lines that match
// size & package, consuming earliest received stock first. Returns at most 5
// distinct receipt vouchers (per spec cap) and respects available raw balance.
export async function computeFifoDraws(params: {
  itemId: string;
  size: string;
  packageType: string;
  warehouseId: string;
  location: string;
  neededQty: number;
}): Promise<FifoDraw[]> {
  const { itemId, size, packageType, warehouseId, neededQty } = params;
  // `location` is deliberately not part of the match: within a warehouse a
  // packing run may pull from several pick faces, and the oldest receipt wins.
  void params.location;
  const lines = await db.voucherLines
    .where("itemId")
    .equals(itemId)
    .filter(
      (l) =>
        l.size === size &&
        l.packageType === packageType &&
        !!l.batchNo &&
        l.qty > 0,
    )
    .toArray();

  // map each receipt line to its voucher (for the 5-receipt cap + ordering)
  const voucherIds = [...new Set(lines.map((l) => l.voucherId))];
  const vouchers = await db.vouchers.bulkGet(voucherIds);
  const voucherById = new Map(vouchers.filter(Boolean).map((v) => [v!.id, v!]));

  const candidates = lines
    .map((l) => ({ line: l, v: voucherById.get(l.voucherId) }))
    .filter((x) => x.v && x.v.type === "receipt" && (x.v.status === "posted" || x.v.status === "draft"))
    // Same-warehouse only: drawing raw stock across warehouses would silently
    // create negative balances in the source store.
    .filter((x) => !warehouseId || !x.v!.warehouseId || x.v!.warehouseId === warehouseId)
    .sort((a, b) => (a.v!.createdAt || 0) - (b.v!.createdAt || 0));

  const draws: FifoDraw[] = [];
  let remaining = neededQty;
  const usedVouchers = new Set<string>();

  for (const c of candidates) {
    if (remaining <= 0) break;
    if (usedVouchers.size >= 5) break; // spec cap: link to up to 5 receipts
    const take = Math.min(remaining, c.line.qty);
    if (take <= 0) continue;
    draws.push({
      receiptVoucherId: c.v!.id,
      receiptLineId: c.line.id,
      batchNo: c.line.batchNo!,
      qty: take,
    });
    usedVouchers.add(c.v!.id);
    remaining -= take;
  }
  return draws;
}

// Validate that a proposed packing link set matches size/package and does not
// exceed the available raw balance of the referenced receipts.
export async function validatePackingLinks(
  lines: VoucherLine[],
  links: PackingReceiptLink[],
): Promise<{ ok: boolean; errors: string[] }> {
  const errors: string[] = [];
  if (links.length > 5) errors.push("تجاوز الحد: يُسمح بربط 5 سندات استلام كحد أقصى");

  const byReceipt = new Map<string, number>();
  for (const l of links) {
    byReceipt.set(l.receiptVoucherId, (byReceipt.get(l.receiptVoucherId) || 0) + l.qty);
  }

  for (const [receiptId, qty] of byReceipt) {
    const receipt = await db.vouchers.get(receiptId);
    if (!receipt || receipt.type !== "receipt") {
      errors.push("سند استلام غير صالح: " + receiptId);
      continue;
    }
    const receiptLines = lines.filter((l) => l.voucherId === receiptId);
    const available = receiptLines.reduce((s, l) => s + l.qty, 0);
    if (qty > available + 1e-9) {
      errors.push("الكمية المربوطة تتجاوز الرصيد الخام لسند " + receipt.number);
    }
  }
  return { ok: errors.length === 0, errors };
}
