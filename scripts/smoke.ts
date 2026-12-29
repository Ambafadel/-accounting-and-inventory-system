import "fake-indexeddb/auto";
import { db } from "../src/db/schema";
import { seedIfEmpty } from "../src/lib/seed";
import { parseKey, inventoryKey } from "../src/domain/inventoryKey";
import { computeFifoDraws, validatePackingLinks } from "../src/domain/fifo";
import { applyReceipt, applyPacking, applyDisbursement } from "../src/domain/balances";
import { verifyPin } from "../src/domain/security";
import { pendingCount, processOutbox, syncConfig, syncCycle, applyRemoteChanges, pullRemote, outboxSummary, enqueue } from "../src/domain/sync";
import { useData, refreshFacility, setFacility } from "../src/store/data";
import { logoTileText, processLogoFile } from "../src/lib/logo";
import * as bio from "../src/lib/biometric";
import { canScan, getDetector, isNativeScanAvailable } from "../src/lib/barcode";
import { perfReport, rateLcp, rateCls, rateInp, initPerf, resetPerf } from "../src/lib/perf";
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

  // ---------------------------------------------------------------------
  // Facility branding (name / description / logo) shared through the cache
  // ---------------------------------------------------------------------
  const seeded = await refreshFacility();
  check("branding: seed has description", !!seeded?.description && seeded.description.length > 5, String(seeded?.description));
  check("branding: store cache exposes facility", useData.getState().facility?.id === "fac-1", String(useData.getState().facility?.id));
  setFacility({ ...seeded!, name: "منشأة الاختبار", description: "وصف تجريبي", logoDataUrl: "data:image/png;base64,iVBORw0KGgo=", updatedAt: Date.now() });
  check("branding: setFacility propagates", useData.getState().facility?.name === "منشأة الاختبار" && useData.getState().facility?.description === "وصف تجريبي");
  await db.facilities.put(useData.getState().facility!);
  const reloaded = await refreshFacility();
  check("branding: logo data URL persisted", reloaded?.logoDataUrl?.startsWith("data:image/png") === true);
  // restore for later checks / other scripts
  await db.facilities.put(seeded!);
  await refreshFacility();
  check("logo: monogram skips Arabic article", logoTileText("لؤلؤة المهرة") === "لم", logoTileText("لؤلؤة المهرة"));
  check("logo: single word -> 2 chars, article stripped", logoTileText("المهرة") === "مه", logoTileText("المهرة"));
  check("logo: word <= 2 chars kept as-is", logoTileText("ل ل") === "لل" && logoTileText("") === "", logoTileText("ل ل"));
  const logoNoDom = await processLogoFile({ type: "image/png", size: 10 } as unknown as File);
  check("logo: degrades safely without DOM", logoNoDom.ok === false && logoNoDom.error === "unsupported", JSON.stringify(logoNoDom));

  // ---------------------------------------------------------------------
  // Real sync mode: config validation, push with ack, pull with LWW merge
  // ---------------------------------------------------------------------
  const cfgBase = { id: "singleton" as const, locale: "ar" as const, theme: "dark" as const, facilityId: "fac-1", deviceId: "dev", autoBackup: true };
  check("syncConfig: empty -> local mode", syncConfig(cfgBase) === null);
  check("syncConfig: http rejected", syncConfig({ ...cfgBase, serverUrl: "http://example.com", syncToken: "t" }) === null);
  check("syncConfig: https accepted", syncConfig({ ...cfgBase, serverUrl: "https://sync.example.test/", syncToken: "t" })?.base === "https://sync.example.test");
  check("syncConfig: localhost http allowed for dev", syncConfig({ ...cfgBase, serverUrl: "http://localhost:5173", syncToken: "t" }) !== null);

  // Local mode still confirms the queue (offline-first behaviour).
  await enqueue("vouchers", "v-local", "upsert", { id: "v-local" });
  const localRun = await syncCycle();
  check("sync: local mode confirms queue", localRun.mode === "local" && localRun.failed === 0, JSON.stringify(localRun));
  check("sync: local mode empties pending", (await pendingCount()) === 0, String(await pendingCount()));

  // Remote mode with a mock server.
  await db.settings.put({ ...cfgBase, serverUrl: "https://sync.example.test", syncToken: "tok-123" });
  const calls: { url: string; method: string; body?: any; auth?: string }[] = [];
  const realFetch = globalThis.fetch;
  let ackMode: "first-only" | "all" | "fail" = "first-only";
  let pullPayload: any = { cursor: "cur-1", changes: {} };
  (globalThis as any).fetch = async (input: any, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined, auth: headers.Authorization });
    if (ackMode === "fail") return new Response("boom", { status: 500 });
    if (method === "POST") {
      const events = JSON.parse(String(init!.body)).events as { event_id: string }[];
      const ack = ackMode === "first-only" ? events.slice(0, 1).map((e) => e.event_id) : events.map((e) => e.event_id);
      return new Response(JSON.stringify({ ack, cursor: "cur-push" }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response(JSON.stringify(pullPayload), { status: 200, headers: { "Content-Type": "application/json" } });
  };

  await enqueue("vouchers", "v-a", "upsert", { id: "v-a" });
  await enqueue("vouchers", "v-b", "upsert", { id: "v-b" });
  const push1 = await processOutbox();
  check("sync: push sends batch with Bearer token", calls.some((c) => c.method === "POST" && c.auth === "Bearer tok-123" && c.body?.device_id), JSON.stringify(calls[0]));
  check("sync: push body carries events", calls[0].body?.events?.length === 2 && !!calls[0].body.events[0].event_id, JSON.stringify(calls[0].body).slice(0, 160));
  check("sync: partial ack -> 1 sent, 1 failed", push1.sent === 1 && push1.failed === 1, JSON.stringify(push1));
  check("sync: cursor stored from push response", (await db.settings.get("singleton"))?.syncCursor === "cur-push", String((await db.settings.get("singleton"))?.syncCursor));
  ackMode = "all";
  const push2 = await processOutbox();
  check("sync: retry delivers the failed event", push2.sent === 1 && push2.failed === 0, JSON.stringify(push2));
  const summary = await outboxSummary();
  check("sync: outbox summary reconciled", summary.pending === 0 && summary.error === 0 && summary.synced >= 3, JSON.stringify(summary));
  check("sync: no duplicates re-sent", calls.filter((c) => c.method === "POST").length === 2, String(calls.filter((c) => c.method === "POST").length));

  // Pull: newer remote row applies, older one is a conflict (last-write-wins).
  const nowMs = Date.now();
  const existing = (await db.items.get("it-1"))!;
  await db.items.put({ ...existing, name: "شعور (معدّل محلياً)", updatedAt: nowMs } as any);
  pullPayload = {
    cursor: "cur-2",
    changes: {
      items: [
        { ...existing, name: "قديم من الخادم", updatedAt: nowMs - 60_000 }, // older -> conflict
        { ...existing, name: "شعور (من الخادم)", updatedAt: nowMs + 60_000 }, // newer -> applied
        { ...existing, id: "it-remote-9", name: "صنف وارد", updatedAt: nowMs + 1000 },
      ],
      vouchers: [],
      unknown_table: [{ id: "x" }],
    },
  };
  const pull = await pullRemote();
  check("sync: pull applies newer rows", pull.applied === 2 && !pull.error, JSON.stringify(pull));
  check("sync: pull counts LWW conflict", pull.conflicts === 1, JSON.stringify(pull));
  check("sync: newer remote value wins", (await db.items.get("it-1"))!.name === "شعور (من الخادم)", (await db.items.get("it-1"))!.name);
  check("sync: new remote row inserted", (await db.items.get("it-remote-9"))?.name === "صنف وارد");
  check("sync: pull stores cursor", (await db.settings.get("singleton"))?.syncCursor === "cur-2", String((await db.settings.get("singleton"))?.syncCursor));
  check("sync: pull GET uses cursor", calls.some((c) => c.method === "GET" && c.url.includes("cursor=cur-push")), calls.map((c) => c.url).join(" | "));

  // applyRemoteChanges: inventory keyed by `key`, non-objects ignored
  const invRes = await applyRemoteChanges({
    inventory: [{ key: "k|x|y|w|l|b|raw", qty: 5, updatedAt: nowMs + 5000, itemId: "it-1", size: "x", packageType: "y", warehouseId: "w", location: "l", batchNo: "b", stage: "raw", avgCost: 1, qualityStatus: "passed" }],
    bogus: [{ id: "nope" }],
  });
  check("sync: inventory pulled by key", invRes.applied === 1 && (await db.inventory.get("k|x|y|w|l|b|raw"))?.qty === 5, JSON.stringify(invRes));

  // Full cycle: push + pull, reports both directions, records lastSyncAt.
  pullPayload = { cursor: "cur-3", changes: {} };
  await enqueue("vouchers", "v-c", "upsert", { id: "v-c" });
  const cyc = await syncCycle();
  check("sync: cycle reports remote mode", cyc.mode === "remote" && cyc.pushed === 1 && cyc.failed === 0 && cyc.pulled === 0, JSON.stringify(cyc));
  check("sync: cycle records lastSyncAt", typeof (await db.settings.get("singleton"))?.lastSyncAt === "number");

  // Network failure: events are marked error, not lost.
  ackMode = "fail";
  await enqueue("vouchers", "v-d", "upsert", { id: "v-d" });
  const failRun = await syncCycle();
  check("sync: network failure marks error", failRun.failed === 1 && failRun.pushed === 0, JSON.stringify(failRun));
  const failedItems = await db.outbox.where("state").equals("error").toArray();
  check("sync: failed event kept with lastError", failedItems.length >= 1 && !!failedItems[0].lastError, JSON.stringify(failedItems[0] ?? {}));
  ackMode = "all";
  // Failed events are not auto-retried by processOutbox (which reads pending only)
  // — put them back manually as the UI's retry would.
  for (const f of failedItems) await db.outbox.update(f.id, { state: "pending" });
  const retry = await processOutbox();
  check("sync: error retry succeeds", retry.failed === 0, JSON.stringify(retry));
  (globalThis as any).fetch = realFetch;

  // Back to local mode for any later steps.
  await db.settings.put(cfgBase);

  // ---------------------------------------------------------------------
  // Device capability probes degrade safely in Node (no DOM / no WebAuthn)
  // ---------------------------------------------------------------------
  check("biometric: unsupported without WebAuthn", bio.supported() === false && bio.loadBinding() === null, "");
  const bioReg = await bio.register({ id: "u-admin", username: "admin", displayName: "Admin" });
  check("biometric: register returns typed error", bioReg.ok === false && bioReg.error === "unsupported", JSON.stringify(bioReg));
  check("barcode: no scanner available in Node", canScan() === false && getDetector() === null && isNativeScanAvailable() === false, "");
  check("perf: init is a no-op without window", (initPerf(), resetPerf(), true));
  const rep = JSON.parse(perfReport({ rows: 1 }));
  check("perf: report is valid JSON", rep && "lcp_ms" in rep && rep.rows === 1, String(perfReport()).slice(0, 80));
  check("perf: ratings thresholds", rateLcp(1000) === "good" && rateLcp(3000) === "warn" && rateLcp(9000) === "bad" && rateCls(0.5) === "bad" && rateInp(250) === "warn", "");

  console.log(failures === 0 ? "\nALL SMOKE TESTS PASSED" : `\n${failures} FAILURE(S)`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => { console.error("SMOKE ERROR", e); process.exit(2); });
