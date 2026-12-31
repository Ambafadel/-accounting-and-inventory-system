// Editing / cancelling an already-saved voucher (تعديل السندات في حال الإدخال
// الخاطئ).
//
// Invariants:
//  * a posted voucher affects inventory exactly once — so an edit REVERSES the
//    old effect (compensating stock movements, never erasing history) and then
//    applies the new effect, all inside one read-write transaction;
//  * drafts never touch inventory: editing/removing one is a plain replace;
//  * the voucher number, id and createdAt are preserved on edit so documents
//    keep their identity (and any packing link pointing at a receipt still
//    resolves);
//  * closed accounting periods block edits on both the old and the new date;
//  * every action writes an audit row and queues a sync event.

import type { PackingReceiptLink, Voucher, VoucherLine } from "@/types";
import { db } from "@/db/schema";
import { inventoryKey } from "./inventoryKey";
import { applyReceipt, applyPacking, applyDisbursement } from "./balances";
import { rebuildDerived } from "./derived";
import { enqueue } from "./sync";
import { canModifyVoucher } from "./closure";
import { randomId, uid } from "@/lib/format";

export class VoucherEditError extends Error {
  constructor(public code: "notFound" | "closed" | "invalid" | "type", message: string) {
    super(message);
  }
}

/** Compensating stock movement written when an effect is reversed. */
async function recordReversal(v: Voucher, key: string, delta: number, balanceAfter: number): Promise<void> {
  const [itemId, size, packageType, warehouseId, location, batchNo] = key.split("\u0000");
  const mv = {
    id: randomId(), voucherId: v.id, type: v.type, itemId, size, packageType, warehouseId,
    location, batchNo, delta, balanceAfter, at: Date.now(), note: "reversal",
  };
  await db.movements.add(mv);
  await enqueue("stock_movements", mv.id, "upsert", mv);
}

/** The raw-inventory key a receipt line booked into (mirrors applyReceipt). */
function receiptLineKey(v: Voucher, l: VoucherLine): string {
  return inventoryKey({
    itemId: l.itemId, size: l.size, packageType: l.packageType,
    warehouseId: v.warehouseId ?? "main", location: v.location ?? "default",
    batchNo: l.batchNo ?? v.batchNo ?? "NA", stage: "raw",
  });
}

function packedLineKey(v: Voucher, l: VoucherLine): string {
  return inventoryKey({
    itemId: l.itemId, size: l.size, packageType: l.packageType,
    warehouseId: v.warehouseId ?? "main", location: v.location ?? "default",
    batchNo: v.outBatchNo ?? l.batchNo ?? v.batchNo ?? "PKG", stage: "packed",
  });
}

/**
 * Undo the stock effect of a posted voucher. Each affected row gets a
 * compensating movement (so the ledger keeps the full story) and the balance
 * returns to what it was before the voucher was posted.
 */
export async function reverseVoucherEffect(v: Voucher): Promise<void> {
  if (v.status !== "posted") return;
  const lines = await db.voucherLines.where("voucherId").equals(v.id).toArray();

  if (v.type === "receipt") {
    for (const l of lines) {
      const key = receiptLineKey(v, l);
      const row = await db.inventory.get(key);
      if (!row) continue;
      const qty = row.qty - l.qty;
      await db.inventory.put({ ...row, qty, updatedAt: Date.now() });
      await recordReversal(v, key, -l.qty, qty);
    }
    return;
  }

  if (v.type === "packing") {
    // 1) give the raw quantity back to the linked receipt lines
    const links = await db.packingLinks.where("packingVoucherId").equals(v.id).toArray();
    for (const lnk of links) {
      let src: VoucherLine | undefined = lnk.receiptLineId ? await db.voucherLines.get(lnk.receiptLineId) : undefined;
      const receipt = src
        ? await db.vouchers.get(src.voucherId)
        : await db.vouchers.get(lnk.receiptVoucherId);
      if (!src && receipt) {
        const rl = await db.voucherLines.where("voucherId").equals(receipt.id).toArray();
        src = rl.find((x) => (x.batchNo ?? receipt.batchNo) === batchNoOf(lnk)) ?? rl[0];
      }
      if (!src) continue;
      const key = inventoryKey({
        itemId: src.itemId, size: src.size, packageType: src.packageType,
        warehouseId: receipt?.warehouseId ?? v.warehouseId ?? "main",
        location: receipt?.location ?? v.location ?? "default",
        batchNo: src.batchNo ?? receipt?.batchNo ?? batchNoOf(lnk), stage: "raw",
      });
      const row = await db.inventory.get(key);
      if (!row) continue;
      const qty = row.qty + lnk.qty;
      await db.inventory.put({ ...row, qty, updatedAt: Date.now() });
      await recordReversal(v, key, lnk.qty, qty);
    }
    // 2) remove the packed quantity this voucher produced
    for (const l of lines) {
      const key = packedLineKey(v, l);
      const row = await db.inventory.get(key);
      if (!row) continue;
      const qty = row.qty - l.qty;
      await db.inventory.put({ ...row, qty, updatedAt: Date.now() });
      await recordReversal(v, key, -l.qty, qty);
    }
    return;
  }

  // Disbursement: the stock it consumed goes back (packed first, raw fallback).
  for (const l of lines) {
    const packedKey = packedLineKey(v, l);
    const rawKey = receiptLineKey(v, l);
    let key = packedKey;
    let row = await db.inventory.get(packedKey);
    if (!row) { key = rawKey; row = await db.inventory.get(rawKey); }
    if (!row) {
      // A disbursement on a non-existent row created a negative balance; the
      // row therefore exists — if it does not, nothing to reverse.
      continue;
    }
    const qty = row.qty + l.qty;
    await db.inventory.put({ ...row, qty, updatedAt: Date.now() });
    await recordReversal(v, key, l.qty, qty);
  }
}

export interface VoucherWrite {
  voucher: Voucher;
  lines: VoucherLine[];
  links?: PackingReceiptLink[];
}

/**
 * Replace a saved voucher's header + lines (+ packing links), keeping its
 * identity (id / number / createdAt) and recalculating inventory.
 *
 * `actorId` is recorded in the audit trail. Throws VoucherEditError when the
 * voucher is gone, its period is closed, or it has no lines.
 */
export async function editVoucher(next: VoucherWrite, actorId: string): Promise<Voucher> {
  const { voucher, lines } = next;
  const prev = await db.vouchers.get(voucher.id);
  if (!prev) throw new VoucherEditError("notFound", "voucher not found");
  if (prev.type !== voucher.type) throw new VoucherEditError("type", "type cannot change");
  if (lines.length === 0) throw new VoucherEditError("invalid", "no lines");

  // Both the old and the new date must sit in an open period.
  const oldCheck = await canModifyVoucher(prev);
  if (!oldCheck.ok) throw new VoucherEditError("closed", oldCheck.reason ?? "closed period");
  const newCheck = await canModifyVoucher(voucher);
  if (!newCheck.ok) throw new VoucherEditError("closed", newCheck.reason ?? "closed period");

  const wasPosted = prev.status === "posted";
  const links = next.links ?? [];

  await db.transaction("rw", [db.vouchers, db.voucherLines, db.packingLinks, db.inventory, db.movements, db.outbox], async () => {
      if (wasPosted) await reverseVoucherEffect(prev);

      // Replace the child rows.
      await db.voucherLines.where("voucherId").equals(prev.id).delete();
      if (prev.type === "packing") await db.packingLinks.where("packingVoucherId").equals(prev.id).delete();

      await db.vouchers.put(voucher);
      await db.voucherLines.bulkPut(lines);
      if (voucher.type === "packing" && links.length > 0) await db.packingLinks.bulkPut(links);
    },
  );

  // Re-apply the (new) effect outside the reversal transaction: applyX opens
  // its own transaction and rebuilds the derived batches/alerts at the end.
  if (voucher.status === "posted") {
    if (voucher.type === "receipt") await applyReceipt(voucher, lines);
    if (voucher.type === "packing") {
      const resolved = await Promise.all(links.map(async (l) => {
        let batchNo = batchNoOf(l);
        if (!batchNo && l.receiptLineId) batchNo = (await db.voucherLines.get(l.receiptLineId))?.batchNo ?? "";
        if (!batchNo) batchNo = (await db.vouchers.get(l.receiptVoucherId))?.batchNo ?? "";
        return { receiptVoucherId: l.receiptVoucherId, receiptLineId: l.receiptLineId, batchNo, qty: l.qty };
      }));
      await applyPacking(voucher, lines, resolved);
    }
    if (voucher.type === "disbursement") await applyDisbursement(voucher, lines);
  } else {
    await rebuildDerived();
  }

  await enqueue("vouchers", voucher.id, "upsert", voucher);
  await db.audit.put({
    id: uid("au-"), at: Date.now(), userId: actorId, action: "edit", entity: "vouchers",
    entityId: voucher.id, detail: `edit ${voucher.type} ${voucher.number}${wasPosted ? " (posted → recalculated)" : ""}`,
  });
  return voucher;
}

function batchNoOf(l: PackingReceiptLink): string {
  if (l.key) {
    const parts = l.key.split("\u0000");
    if (parts[5]) return parts[5];
  }
  return "";
}

/**
 * Cancel a posted voucher: its stock effect is reversed and the document is
 * kept (status «ملغى») for the audit trail. Returns the updated voucher.
 */
export async function cancelVoucher(id: string, actorId: string): Promise<Voucher> {
  const v = await db.vouchers.get(id);
  if (!v) throw new VoucherEditError("notFound", "voucher not found");
  const check = await canModifyVoucher(v);
  if (!check.ok) throw new VoucherEditError("closed", check.reason ?? "closed period");
  if (v.status === "cancelled") return v;

  await db.transaction("rw", [db.vouchers, db.voucherLines, db.inventory, db.movements, db.outbox, db.audit], async () => {
    await reverseVoucherEffect(v);
    await db.vouchers.put({ ...v, status: "cancelled", updatedAt: Date.now() });
    await db.audit.put({
      id: uid("au-"), at: Date.now(), userId: actorId, action: "cancel", entity: "vouchers",
      entityId: v.id, detail: `cancel ${v.type} ${v.number}`,
    });
  });
  await rebuildDerived();
  const cancelled: Voucher = { ...v, status: "cancelled", updatedAt: Date.now() };
  await enqueue("vouchers", v.id, "upsert", cancelled);
  return cancelled;
}

/** Delete a DRAFT voucher (never posted → no stock effect to reverse). */
export async function deleteDraftVoucher(id: string, actorId: string): Promise<void> {
  const v = await db.vouchers.get(id);
  if (!v) throw new VoucherEditError("notFound", "voucher not found");
  if (v.status === "posted") throw new VoucherEditError("invalid", "posted vouchers are cancelled, not deleted");
  await db.transaction("rw", [db.vouchers, db.voucherLines, db.packingLinks, db.audit], async () => {
    await db.voucherLines.where("voucherId").equals(id).delete();
    await db.packingLinks.where("packingVoucherId").equals(id).delete();
    await db.vouchers.delete(id);
    await db.audit.put({
      id: uid("au-"), at: Date.now(), userId: actorId, action: "delete_draft", entity: "vouchers",
      entityId: id, detail: `delete draft ${v.type} ${v.number}`,
    });
  });
  await rebuildDerived();
}
