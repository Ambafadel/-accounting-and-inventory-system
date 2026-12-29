// Scale benchmark: generates ~2 years of activity (720 daily slots × 5 vouchers
// × 3 lines ≈ 10,800 vouchers / 10,800 lines) and measures the operations the
// UI performs on every navigation, plus the post/derived path. Fails when a
// measured operation exceeds its budget, so perf regressions are caught like
// any other test.
import "fake-indexeddb/auto";
import { db } from "../src/db/schema";
import { seedIfEmpty } from "../src/lib/seed";
import { applyReceipt } from "../src/domain/balances";
import { rebuildDerived } from "../src/domain/derived";
import { uid, todayISO } from "../src/lib/format";
import type { Voucher, VoucherLine } from "../src/types";

let failures = 0;
const BUDGET: Record<string, number> = { load: 3000, derived: 1500, post: 1200 };

async function time<T>(label: string, fn: () => Promise<T>): Promise<T> {
  const t0 = performance.now();
  const result = await fn();
  const ms = performance.now() - t0;
  const budget = BUDGET[label] ?? 2000;
  const ok = ms <= budget;
  console.log(`${ok ? "PASS" : "FAIL"} ${label}: ${ms.toFixed(0)} ms (budget ${budget} ms)`);
  if (!ok) failures++;
  return result;
}

async function main() {
  if (!globalThis.crypto?.subtle) {
    const { webcrypto } = await import("node:crypto");
    (globalThis as any).crypto = webcrypto;
  }

  await seedIfEmpty();

  const items = await db.items.toArray();
  const warehouses = await db.warehouses.toArray();
  const start = new Date();
  start.setDate(start.getDate() - (24 * 30));

  const vouchers: Voucher[] = [];
  const lines: VoucherLine[] = [];
  let seq = 100;
  const DAYS = 24 * 30; // 720 daily slots
  for (let m = 0; m < DAYS; m++) {
    const d = new Date(start);
    d.setDate(start.getDate() + m);
    const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    for (let i = 0; i < 5; i++) {
      const type = (m + i) % 3 === 0 ? "receipt" : (m + i) % 3 === 1 ? "packing" : "disbursement";
      const item = items[(m * 5 + i) % items.length];
      const wh = warehouses[(m + i) % warehouses.length];
      for (let k = 0; k < 3; k++) {
        const id = uid("v-b-");
        seq++;
        const v: Voucher = {
          id, type, number: `${type === "receipt" ? "RCV" : type === "packing" ? "PCK" : "DSB"}-${String(seq).padStart(6, "0")}`,
          date, status: "posted", warehouseId: wh.id, location: wh.location,
          batchNo: type === "receipt" ? `BL-${m}-${i}-${k}` : undefined,
          outBatchNo: type === "packing" ? `BO-${m}-${i}-${k}` : undefined,
          createdBy: "u-admin", createdAt: d.getTime() + i * 1000 + k, updatedAt: d.getTime() + i * 1000 + k,
        };
        const line: VoucherLine = {
          id: uid("vl-b-"), voucherId: id, itemId: item.id, size: "كبير", packageType: "صندوق",
          qty: 20 + k * 15, unitCost: type === "receipt" ? 2500 + k * 30 : undefined,
          batchNo: type === "receipt" ? `BL-${m}-${i}-${k}` : `BO-${m}-${i}-${k}`,
        };
        vouchers.push(v);
        lines.push(line);
      }
    }
  }

  const insertT0 = performance.now();
  const CH = 1000;
  for (let i = 0; i < vouchers.length; i += CH) {
    await db.transaction("rw", db.vouchers, db.voucherLines, async () => {
      await db.vouchers.bulkPut(vouchers.slice(i, i + CH));
      await db.voucherLines.bulkPut(lines.slice(i, i + CH));
    });
  }
  console.log(`INFO inserted ${vouchers.length} vouchers / ${lines.length} lines in ${(performance.now() - insertT0).toFixed(0)} ms`);
  console.log(`INFO totals: vouchers=${await db.vouchers.count()} lines=${await db.voucherLines.count()}`);

  // Exactly what useData.load() does on app start.
  const loaded = await time("load", async () => {
    const [v, l, inv, it, parties, wh, batches, alerts] = await Promise.all([
      db.vouchers.toArray(), db.voucherLines.toArray(), db.inventory.toArray(),
      db.items.toArray(), db.parties.toArray(), db.warehouses.toArray(),
      db.batches.toArray(), db.alerts.toArray(),
    ]);
    const byV = new Map<string, number>();
    for (const x of l) byV.set(x.voucherId, (byV.get(x.voucherId) ?? 0) + 1);
    return { vouchers: v, lines: l, inv: inv.length, items: it.length, parties: parties.length, wh: wh.length, batches: batches.length, alerts: alerts.length, byV: byV.size };
  });

  // Derived rebuild runs after every post.
  await time("derived", async () => { await rebuildDerived(); });

  // A typical post: voucher + lines + balances + derived + outbox.
  await time("post", async () => {
    const now = Date.now();
    const v: Voucher = {
      id: uid("v-bench-"), type: "receipt", number: "RCV-BENCH", date: todayISO(), status: "posted",
      warehouseId: "wh-1", location: "قاعة أ", batchNo: "LOT-BENCH", createdBy: "u-admin", createdAt: now, updatedAt: now,
    };
    const vl: VoucherLine = { id: uid("vl-"), voucherId: v.id, itemId: "it-1", size: "كبير", packageType: "صندوق", qty: 25, unitCost: 2600, batchNo: "LOT-BENCH" };
    await db.vouchers.put(v);
    await db.voucherLines.bulkPut([vl]);
    await applyReceipt(v, [vl]);
  });

  // UI-side work: the loops the Summary/Reports screens run on each render.
  const uiT0 = performance.now();
  const qtyByVoucher: Record<string, number> = {};
  for (const l of loaded.lines) qtyByVoucher[l.voucherId] = (qtyByVoucher[l.voucherId] ?? 0) + l.qty;
  const idxMs = performance.now() - uiT0;

  const searchT0 = performance.now();
  const needle = "bl-500";
  const hits = loaded.lines.filter((l) => (l.batchNo ?? "").toLowerCase().includes(needle)).length;
  const searchMs = performance.now() - searchT0;

  const reportT0 = performance.now();
  const year = new Date().getFullYear();
  const monthly = Array.from({ length: 12 }, () => ({ r: 0, p: 0, d: 0 }));
  for (const v of loaded.vouchers) {
    if (v.status !== "posted" || !v.date.startsWith(String(year))) continue;
    const i = Number(v.date.slice(5, 7)) - 1;
    const q = qtyByVoucher[v.id] ?? 0;
    if (v.type === "receipt") monthly[i].r += q; else if (v.type === "packing") monthly[i].p += q; else monthly[i].d += q;
  }
  const reportMs = performance.now() - reportT0;
  console.log(`INFO ui: index ${loaded.lines.length} lines ${idxMs.toFixed(1)} ms · search ${searchMs.toFixed(1)} ms (${hits} hits) · yearly report ${reportMs.toFixed(1)} ms`);
  const uiOk = idxMs < 300 && searchMs < 300 && reportMs < 300;
  console.log(`${uiOk ? "PASS" : "FAIL"} ui-side work < 300 ms`);
  if (!uiOk) failures++;

  const inv = await db.inventory.toArray();
  console.log(`INFO inventory rows: ${inv.length}, negative: ${inv.filter((r) => r.qty < 0).length}`);

  console.log(failures === 0 ? "\nBENCHMARK PASSED" : `\n${failures} BENCHMARK FAILURE(S)`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => { console.error("BENCH ERROR", e); process.exit(2); });
