import "fake-indexeddb/auto";
import { db } from "../src/db/schema";
import { seedIfEmpty } from "../src/lib/seed";
import { parseKey, inventoryKey } from "../src/domain/inventoryKey";
import { computeFifoDraws, validatePackingLinks } from "../src/domain/fifo";
import { applyReceipt, applyPacking, applyDisbursement } from "../src/domain/balances";
import { verifyPin } from "../src/domain/security";
import { pendingCount, processOutbox } from "../src/domain/sync";
import { closePeriod, reopenPeriod, canModifyVoucher } from "../src/domain/closure";
import { uid, todayISO } from "../src/lib/format";
import type { Voucher, VoucherLine } from "../src/types";

let failures = 0;
const check = (name: string, cond: boolean, extra = "") => {
  if (cond) console.log("PASS", name);
  else { failures++; console.log("FAIL", name, extra); }
};

async function main() {
  if (!globalThis.crypto?.subtle) {
    const { webcrypto } = await import("node:crypto");
    (globalThis as any).crypto = webcrypto;
  }
  if (!(globalThis as any).crypto.randomUUID && globalThis.crypto) {
    (globalThis.crypto as any).randomUUID = () => uid("mv-");
  }

  await seedIfEmpty();
  check("seed: users", (await db.users.count()) === 5);
  check("seed: facility", (await db.facilities.count()) === 1);
  check("seed: vouchers", (await db.vouchers.count()) === 3, String(await db.vouchers.count()));

  const admin = (await db.users.get("u-admin"))!;
  check("security: pin verify ok", await verifyPin("1234", admin.pinSalt, admin.pinHash));
  check("security: pin verify bad", !(await verifyPin("9999", admin.pinSalt, admin.pinHash)));

  const k = { itemId: "it-1", size: "كبير", packageType: "صندوق", warehouseId: "wh-1", location: "A-1", batchNo: "B-2026" };
  const parsed = parseKey(inventoryKey(k));
  check("key roundtrip", parsed.itemId === k.itemId && parsed.batchNo === k.batchNo && parsed.location === k.location, JSON.stringify(parsed));
  const parsedPacked = parseKey(inventoryKey({ ...k, stage: "packed" }));
  check("key: stage defaults to raw / carries packed", parsed.stage === "raw" && parsedPacked.stage === "packed", `${parsed.stage}/${parsedPacked.stage}`);

  const inv = await db.inventory.toArray();
  check("seed: inventory has rows", inv.length > 0, `got ${inv.length}`);
  check("seed: inventory keys well-formed", inv.every((r) => r.key.split("\u0000").length === 7));
  check("seed: stages present", inv.some((r) => r.stage === "raw") && inv.some((r) => r.stage === "packed"), JSON.stringify(inv.map((r) => [r.batchNo, r.stage])));

  const allLines = await db.voucherLines.toArray();
  const rcv = (await db.vouchers.toArray()).find((v) => v.type === "receipt")!;
  const rcvLines = allLines.filter((l) => l.voucherId === rcv.id);
  check("seed: receipt has lines", rcvLines.length > 0, String(rcvLines.length));
  const first = rcvLines[0];
  console.log("  first receipt line:", JSON.stringify({ itemId: first.itemId, size: first.size, pkg: first.packageType, batchNo: first.batchNo, qty: first.qty, unitCost: first.unitCost }));

  const draws = await computeFifoDraws({
    itemId: first.itemId, size: first.size, packageType: first.packageType,
    warehouseId: rcv.warehouseId ?? "wh-1", location: rcv.location ?? "default", neededQty: 1,
  });
  check("fifo: draws found", draws.length > 0, JSON.stringify(draws).slice(0, 300));
  check("fifo: <= 5 receipts", new Set(draws.map((d) => d.receiptVoucherId)).size <= 5);
  check("fifo: draws are receipt-backed", draws.every((d) => !!d.receiptVoucherId && d.qty > 0));

  const before = await db.inventory.toArray();
  const rawBefore = before
    .filter((r) => r.itemId === first.itemId && r.batchNo === first.batchNo && r.packageType === first.packageType)
    .reduce((s, r) => s + r.qty, 0);
  check("seed: source raw batch exists", rawBefore > 0, String(rawBefore));

  const now = Date.now();
  const pv: Voucher = {
    id: uid("v-pck-"), number: "PCK-T1", type: "packing", status: "posted", date: todayISO(),
    warehouseId: rcv.warehouseId ?? "wh-1", location: rcv.location ?? "default", outBatchNo: "PK-T1",
    createdBy: "u-admin", createdAt: now, updatedAt: now,
  };
  const plines: VoucherLine[] = [{
    id: uid("vl-"), voucherId: pv.id, itemId: first.itemId, size: first.size, packageType: first.packageType,
    qty: 1, unitCost: first.unitCost ?? 10, batchNo: "PK-T1",
  }];

  const badLinks = Array.from({ length: 6 }, (_, i) => ({ id: `lk-${i}`, packingVoucherId: pv.id, receiptVoucherId: rcv.id, qty: 0.01 }));
  check("links: >5 rejected", !(await validatePackingLinks(rcvLines, badLinks)).ok);
  const linkCheck = await validatePackingLinks(rcvLines, [{ id: "lk-x", packingVoucherId: pv.id, receiptVoucherId: rcv.id, qty: 1 }]);
  check("links: valid link accepted", linkCheck.ok, JSON.stringify(linkCheck));

  await db.vouchers.put(pv);
  await db.voucherLines.bulkPut(plines);
  await applyPacking(pv, plines, [{ receiptVoucherId: rcv.id, receiptLineId: first.id, batchNo: first.batchNo!, qty: 1 }]);

  const afterPacking = await db.inventory.toArray();
  const rawAfter = afterPacking
    .filter((r) => r.itemId === first.itemId && r.batchNo === first.batchNo && r.packageType === first.packageType)
    .reduce((s, r) => s + r.qty, 0);
  const packedRow = afterPacking.find((r) => r.batchNo === "PK-T1");
  check("packing: raw stock -1", Math.abs(rawBefore - rawAfter - 1) < 1e-6, `${rawBefore} -> ${rawAfter}`);
  check("packing: packed batch created", !!packedRow && Math.abs((packedRow?.qty ?? 0) - 1) < 1e-6, JSON.stringify(packedRow));
  check("packing: packed row has stage=packed", packedRow?.stage === "packed", String(packedRow?.stage));

  const dv: Voucher = {
    id: uid("v-dsb-"), number: "DSB-T1", type: "disbursement", status: "posted", date: todayISO(),
    warehouseId: rcv.warehouseId ?? "wh-1", location: rcv.location ?? "default",
    createdBy: "u-admin", createdAt: now, updatedAt: now,
  };
  const dlines: VoucherLine[] = [{
    id: uid("vl-"), voucherId: dv.id, itemId: first.itemId, size: first.size, packageType: first.packageType,
    qty: 0.5, batchNo: "PK-T1", unitSalePrice: 100,
  }];
  await db.vouchers.put(dv);
  await db.voucherLines.bulkPut(dlines);
  await applyDisbursement(dv, dlines);
  const afterDisb = await db.inventory.toArray();
  const packedAfter = afterDisb.filter((r) => r.batchNo === "PK-T1").reduce((s, r) => s + r.qty, 0);
  check("disbursement: packed stock -0.5", Math.abs(1 - packedAfter - 0.5) < 1e-6, `1 -> ${packedAfter}`);

  check("movements recorded", (await db.movements.count()) >= 4, String(await db.movements.count()));
  const pc = await pendingCount();
  check("outbox enqueued", pc > 0, String(pc));
  const syncRes = await processOutbox();
  check("sync simulated ok", syncRes.failed === 0, JSON.stringify(syncRes));

  // derived read models: batches + alerts rebuilt from source of truth
  check("derived: batches built", (await db.batches.count()) >= 3, String(await db.batches.count()));
  const alertList = await db.alerts.toArray();
  check("derived: alerts built", alertList.length > 0, JSON.stringify(alertList.map((a) => a.kind)));
  check("derived: expiry alerts present", alertList.some((a) => a.kind === "expiry_near") && alertList.some((a) => a.kind === "expired"), JSON.stringify(alertList.map((a) => a.kind)));
  check("derived: batch expiry preserved", (await db.batches.toArray()).some((b) => !!b.expiryDate));

  // draft then post: draft must not touch inventory until posted
  const invBeforeDraft = (await db.inventory.toArray()).reduce((s, r) => s + (r.itemId === "it-2" ? r.qty : 0), 0);
  const draftV: Voucher = {
    id: uid("v-drf-"), number: "RCV-DRF", type: "receipt", status: "draft", date: todayISO(),
    warehouseId: "wh-1", location: "قاعة أ", batchNo: "LOT-DRF", createdBy: "u-admin", createdAt: now, updatedAt: now,
  };
  const draftLines: VoucherLine[] = [{ id: uid("vl-"), voucherId: draftV.id, itemId: "it-2", size: "متوسط", packageType: "كيس", qty: 10, unitCost: 100, batchNo: "LOT-DRF" }];
  await db.vouchers.put(draftV);
  await db.voucherLines.bulkPut(draftLines);
  const invAfterDraft = (await db.inventory.toArray()).reduce((s, r) => s + (r.itemId === "it-2" ? r.qty : 0), 0);
  check("draft: does not change inventory", Math.abs(invAfterDraft - invBeforeDraft) < 1e-9, `${invBeforeDraft} -> ${invAfterDraft}`);
  await db.vouchers.put({ ...draftV, status: "posted", updatedAt: Date.now() });
  await applyReceipt({ ...draftV, status: "posted" }, draftLines);
  const invAfterPost = (await db.inventory.toArray()).reduce((s, r) => s + (r.itemId === "it-2" ? r.qty : 0), 0);
  check("draft: posting adds stock", Math.abs(invAfterPost - invBeforeDraft - 10) < 1e-6, `${invBeforeDraft} -> ${invAfterPost}`);

  // closure governance
  const label = todayISO().slice(0, 7);
  await closePeriod(label, "u-admin");
  check("period closed", !!(await db.periods.get(label))?.closed);
  check("closed period blocks edits", !(await canModifyVoucher(dv)).ok);
  let threw = false;
  try { await reopenPeriod(label, "   ", "u-admin"); } catch { threw = true; }
  check("reopen requires reason", threw);
  await reopenPeriod(label, "تصحيح قيد", "u-admin");
  check("reopen works", !(await db.periods.get(label))!.closed);
  check("open period allows edits", (await canModifyVoucher(dv)).ok);

  console.log(failures === 0 ? "\nALL SMOKE TESTS PASSED" : `\n${failures} FAILURE(S)`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => { console.error("SMOKE ERROR", e); process.exit(2); });
