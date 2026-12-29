import { db } from "@/db/schema";
import { hashPin, randomSalt } from "@/domain/security";
import { applyReceipt, applyPacking, applyDisbursement } from "@/domain/balances";
import { rebuildDerived } from "@/domain/derived";
import type { User, Voucher, VoucherLine } from "@/types";

// Demo data for first-run / preview. Real deployment imports via Excel.
export async function seedIfEmpty(): Promise<void> {
  const [users, facilities] = await Promise.all([db.users.count(), db.facilities.count()]);
  if (users > 0 && facilities > 0) return;

  const facility = {
    id: "fac-1",
    name: "لؤلؤة المهرة",
    country: "اليمن",
    governorate: "المهرة",
    district: "سيحوت",
    phone: "05-000000",
    operationDate: "2026-12-30",
    logoText: "لؤلؤة المهرة",
    description: "منشأة متخصصة في استلام وتغليف وتصدير الأسماك والأحياء البحرية — المهرة، اليمن.",
    updatedAt: Date.now(),
  };
  await db.facilities.put(facility);

  const mkUser = async (username: string, displayName: string, role: User["role"], pin: string): Promise<User> => {
    const salt = randomSalt();
    return {
      id: "u-" + username,
      username,
      displayName,
      role,
      pinSalt: salt,
      pinHash: await hashPin(pin, salt),
      locale: "ar",
      active: true,
      createdAt: Date.now(),
    };
  };
  await db.users.bulkPut([
    await mkUser("admin", "مدير النظام", "admin", "1234"),
    await mkUser("store", "مدير المخزن", "store_manager", "1234"),
    await mkUser("accountant", "المحاسب", "accountant", "1234"),
    await mkUser("entry", "مسؤول إدخال", "data_entry", "1234"),
    await mkUser("auditor", "المراجع", "auditor", "1234"),
  ]);

  await db.sizes.bulkPut([
    { id: "sz-l", label: "كبير" },
    { id: "sz-m", label: "متوسط" },
    { id: "sz-s", label: "صغير" },
  ]);
  await db.packages.bulkPut([
    { id: "pk-box", label: "صندوق" },
    { id: "pk-carton", label: "كارتون" },
    { id: "pk-bag", label: "كيس" },
  ]);
  await db.warehouses.bulkPut([
    { id: "wh-1", name: "المستودع الرئيسي", location: "قاعة أ" },
    { id: "wh-2", name: "مستودع التجميد", location: "غرفة -18°" },
  ]);
  await db.parties.bulkPut([
    { id: "sup-1", kind: "supplier", name: "صيادو سيحوت", phone: "712000000", balance: 0, createdAt: Date.now() },
    { id: "cus-1", kind: "customer", name: "سوق المهرة المركزي", phone: "712000001", balance: 0, createdAt: Date.now() },
  ]);
  await db.items.bulkPut([
    { id: "it-1", code: "SKU-001", name: "شعور (أسماك)", barcode: "6221000000011", unit: "kg", createdAt: Date.now() },
    { id: "it-2", code: "SKU-002", name: "حبار", barcode: "6221000000028", unit: "kg", createdAt: Date.now() },
    { id: "it-3", code: "SKU-003", name: "جمبري", barcode: "6221000000035", unit: "kg", createdAt: Date.now() },
  ]);

  const today = new Date().toISOString().slice(0, 10);
  const receipt: Voucher = {
    id: "v-r1", type: "receipt", number: "RCV-0001", date: today, status: "posted",
    partyId: "sup-1", source: "صيد محلي", warehouseId: "wh-1", location: "قاعة أ",
    batchNo: "LOT-100", qualityStatus: "passed", taxPct: 0, invoiceNo: "INV-1",
    createdBy: "u-admin", createdAt: Date.now(), updatedAt: Date.now(),
  };
  const receiptLines: VoucherLine[] = [
    { id: "vl-r1", voucherId: "v-r1", itemId: "it-1", size: "كبير", packageType: "صندوق", qty: 500, unitCost: 2500, batchNo: "LOT-100", qualityStatus: "passed" },
    { id: "vl-r2", voucherId: "v-r1", itemId: "it-3", size: "متوسط", packageType: "كارتون", qty: 200, unitCost: 4500, batchNo: "LOT-101", qualityStatus: "passed" },
  ];
  await db.vouchers.put(receipt);
  await db.voucherLines.bulkPut(receiptLines);
  await applyReceipt(receipt, receiptLines);

  const packing: Voucher = {
    id: "v-p1", type: "packing", number: "PCK-0001", date: today, status: "posted",
    warehouseId: "wh-1", location: "قاعة أ", outBatchNo: "OUT-200", lossQty: 5,
    packingCost: 15000, laborCost: 8000, transportCost: 5000,
    createdBy: "u-admin", createdAt: Date.now(), updatedAt: Date.now(),
  };
  const packingLines: VoucherLine[] = [
    { id: "vl-p1", voucherId: "v-p1", itemId: "it-1", size: "كبير", packageType: "صندوق", qty: 300, batchNo: "OUT-200" },
  ];
  await db.vouchers.put(packing);
  await db.voucherLines.bulkPut(packingLines);
  await db.packingLinks.put({ id: "lk-1", packingVoucherId: "v-p1", receiptVoucherId: "v-r1", receiptLineId: "vl-r1", qty: 300 });
  await applyPacking(packing, packingLines, [{ receiptVoucherId: "v-r1", receiptLineId: "vl-r1", batchNo: "LOT-100", qty: 300 }]);

  const disb: Voucher = {
    id: "v-d1", type: "disbursement", number: "DSB-0001", date: today, status: "posted",
    partyId: "cus-1", warehouseId: "wh-1", location: "قاعة أ", disbursementType: "fresh",
    unitSalePrice: 3200, createdBy: "u-admin", createdAt: Date.now(), updatedAt: Date.now(),
  };
  const disbLines: VoucherLine[] = [
    { id: "vl-d1", voucherId: "v-d1", itemId: "it-1", size: "كبير", packageType: "صندوق", qty: 120, unitSalePrice: 3200, batchNo: "OUT-200" },
  ];
  await db.vouchers.put(disb);
  await db.voucherLines.bulkPut(disbLines);
  await applyDisbursement(disb, disbLines);

  // Batches with expiry + cold-room temperature so FEFO / alerts tabs are
  // populated on first run (a real deployment imports these via Excel).
  const soon = new Date(Date.now() + 12 * 86400000).toISOString().slice(0, 10);
  const later = new Date(Date.now() + 180 * 86400000).toISOString().slice(0, 10);
  const past = new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10);
  await db.batches.bulkPut([
    { id: "bt-1", batchNo: "LOT-100", itemId: "it-1", size: "كبير", packageType: "صندوق", warehouseId: "wh-1", location: "قاعة أ", receivedQty: 500, remainingQty: 200, expiryDate: later, receivedAt: Date.now(), qualityStatus: "passed" },
    { id: "bt-2", batchNo: "OUT-200", itemId: "it-1", size: "كبير", packageType: "صندوق", warehouseId: "wh-2", location: "غرفة -18°", stage: "packed", receivedQty: 300, remainingQty: 180, expiryDate: soon, receivedAt: Date.now(), temperature: -12, qualityStatus: "passed" },
    { id: "bt-3", batchNo: "LOT-101", itemId: "it-3", size: "متوسط", packageType: "كارتون", warehouseId: "wh-1", location: "قاعة أ", receivedQty: 200, remainingQty: 200, expiryDate: past, receivedAt: Date.now(), qualityStatus: "passed" },
  ]);

  await db.periods.put({ id: "2026-12", label: "2026-12", closed: false });
  await db.settings.put({
    id: "singleton", locale: "ar", theme: "dark", facilityId: "fac-1",
    deviceId: "dev-demo", autoBackup: true,
  });

  await rebuildDerived();
}
