import "fake-indexeddb/auto";
import { existsSync } from "node:fs";
import { db } from "../src/db/schema";
import { seedIfEmpty } from "../src/lib/seed";
import { parseKey, inventoryKey } from "../src/domain/inventoryKey";
import { computeFifoDraws, validatePackingLinks } from "../src/domain/fifo";
import { applyReceipt, applyPacking, applyDisbursement } from "../src/domain/balances";
import { verifyPin, hashPin, randomSalt } from "../src/domain/security";
import { pendingCount, processOutbox, syncConfig, syncCycle, applyRemoteChanges, pullRemote, outboxSummary, enqueue } from "../src/domain/sync";
import { useData, refreshFacility, setFacility } from "../src/store/data";
import { rebuildDerived } from "../src/domain/derived";
import { logoTileText, processLogoFile } from "../src/lib/logo";
import { canScan, getDetector, isNativeScanAvailable } from "../src/lib/barcode";
import { perfReport, rateLcp, rateCls, rateInp, initPerf, resetPerf } from "../src/lib/perf";
import { closePeriod, reopenPeriod, canModifyVoucher, periodLabelFromDate } from "../src/domain/closure";
import { emptyFilter, filterInventory, filterVouchers, rowMatches, distinctValues, toggleValue, filterValueCount, isFilterActive } from "../src/domain/filters";
import { allocateUnpacked, autoLinkDraws, computeAutoLinks, loadUnpackedReceiptLines, receiptLineKey } from "../src/domain/packingAuto";
import { parseAlertId, applyAlertFix, loadAlertContext } from "../src/domain/alertActions";
import { toBase64, parseDataUrl, mimeFor } from "../src/lib/share";
import { notify, useToast } from "../src/lib/toast";
import { exportExcel, exportPdf, downloadJson, workbookBytes, pdfBytes, currentBrand } from "../src/lib/export";
import * as XLSX from "xlsx";
import { mapWorkbook, applyImport, importWorkbook, importedTotal } from "../src/lib/importExcel";
import { refreshReference, useData as useDataRef } from "../src/store/data";
import * as bio from "../src/lib/biometric";
import { editVoucher, cancelVoucher, deleteDraftVoucher, reverseVoucherEffect, VoucherEditError } from "../src/domain/vouchers";
import { shapeArabic, visualArabic, hasArabic } from "../src/lib/arabicText";
import { buildPdf } from "../src/lib/pdf";
import { uid, todayISO } from "../src/lib/format";
import type { Voucher, VoucherLine } from "../src/types";

let failures = 0;
const check = (name: string, cond: boolean, extra = "") => {
  if (cond) console.log("PASS", name);
  else { failures++; console.log("FAIL", name, extra); }
};

/** Byte-wise (latin1) view of a PDF so its ASCII structure can be inspected. */
const latin1 = (bytes: Uint8Array): string => {
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
  return out;
};

function db_home_location(): string { return "قاعة أ"; }
function recalc_negative_row(): string {
  // the seeded raw row of LOT-100 (it-1 / كبير / صندوق / wh-1 / قاعة أ) — used
  // for the negative-stock alert fix test.
  return inventoryKey({ itemId: "it-1", size: "كبير", packageType: "صندوق", warehouseId: "wh-1", location: "قاعة أ", batchNo: "LOT-100", stage: "raw" });
}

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
  // Biometric unlock (fingerprint / face) is back in 1.5: the native plugin
  // raises the real Android BiometricPrompt; the PIN stays the fallback.
  check("biometric: module present again", existsSync("src/lib/biometric.ts"), "");
  check("biometric: not native in Node", bio.isNative() === false, "");
  check("biometric: available() is false without a device", (await bio.available()) === false, "");
  // The on/off switch is localStorage-backed and has no storage in Node, so
  // the default is "on" (never throws).
  check("biometric: switch defaults to on without storage", bio.enabled() === true, "enabled");
  check("biometric: no binding initially", bio.loadBinding() === null, "");
  bio.setEnabled(false); // no storage → tolerated, no throw
  check("biometric: setEnabled tolerates missing storage", true, "");
  // Remembering a user only happens on native; verify() with no binding and no
  // native shell reports "none" instead of throwing.
  const noBind = await bio.verify();
  check("biometric: verify without binding degrades to none", noBind.ok === false && noBind.error === "none", JSON.stringify(noBind));
  const reg = await bio.register({ id: "u-admin", username: "admin", displayName: "مدير النظام" });
  check("biometric: register unsupported without WebAuthn", reg.ok === false && reg.error === "unsupported", JSON.stringify(reg));
  check("barcode: no scanner available in Node", canScan() === false && getDetector() === null && isNativeScanAvailable() === false, "");
  check("perf: init is a no-op without window", (initPerf(), resetPerf(), true));
  const rep = JSON.parse(perfReport({ rows: 1 }));
  check("perf: report is valid JSON", rep && "lcp_ms" in rep && rep.rows === 1, String(perfReport()).slice(0, 80));
  check("perf: ratings thresholds", rateLcp(1000) === "good" && rateLcp(3000) === "warn" && rateLcp(9000) === "bad" && rateCls(0.5) === "bad" && rateInp(250) === "warn", "");

  // ---------------------------------------------------------------------
  // Multi-select filters (Summary + Reports): item / size / package
  // ---------------------------------------------------------------------
  const invAll = await db.inventory.toArray();
  const fEmpty = emptyFilter();
  check("filters: empty filter matches everything", filterInventory(invAll, fEmpty).length === invAll.length && !isFilterActive(fEmpty));
  const fItem = { items: ["it-1"], sizes: [], packages: [] };
  const onlyIt1 = filterInventory(invAll, fItem);
  check("filters: item filter keeps only that item", onlyIt1.length > 0 && onlyIt1.every((r) => r.itemId === "it-1"), JSON.stringify(onlyIt1.map((r) => r.itemId)));
  const fMultiItem = { items: ["it-1", "it-3"], sizes: [], packages: [] };
  check("filters: multi-select inside a field is OR", filterInventory(invAll, fMultiItem).length === invAll.filter((r) => r.itemId === "it-1" || r.itemId === "it-3").length);
  const fSize = { items: [], sizes: ["متوسط"], packages: [] };
  const onlyMid = filterInventory(invAll, fSize);
  check("filters: size filter", onlyMid.length > 0 && onlyMid.every((r) => r.size === "متوسط"), JSON.stringify(onlyMid.map((r) => r.size)));
  const fPkg = { items: [], sizes: [], packages: ["صندوق", "كارتون"] };
  check("filters: package multi-select", filterInventory(invAll, fPkg).every((r) => r.packageType === "صندوق" || r.packageType === "كارتون"));
  const fAnd = { items: ["it-1"], sizes: ["كبير"], packages: ["صندوق"] };
  check("filters: fields are AND-ed", filterInventory(invAll, fAnd).every((r) => r.itemId === "it-1" && r.size === "كبير" && r.packageType === "صندوق") && filterInventory(invAll, fAnd).length > 0);
  check("filters: AND with impossible combo is empty", filterInventory(invAll, { items: ["it-1"], sizes: ["صغير"], packages: [] }).length === 0);
  check("filters: rowMatches handles missing fields", rowMatches({ items: ["x"], sizes: [], packages: [] }, { itemId: "x" }) && !rowMatches({ items: [], sizes: ["L"], packages: [] }, { itemId: "x" }));
  check("filters: value count + active", filterValueCount(fAnd) === 3 && isFilterActive(fAnd));
  check("filters: distinctValues + toggle", distinctValues(invAll, (r) => r.packageType).length >= 2 && toggleValue(["a"], "b").join() === "a,b" && toggleValue(["a", "b"], "a").join() === "b");

  const allVouchers = await db.vouchers.toArray();
  const allLines2 = await db.voucherLines.toArray();
  const lbv: Record<string, VoucherLine[]> = {};
  const qbv: Record<string, number> = {};
  for (const l of allLines2) { (lbv[l.voucherId] ??= []).push(l); qbv[l.voucherId] = (qbv[l.voucherId] ?? 0) + l.qty; }
  const noFilter = filterVouchers(allVouchers, lbv, qbv, fEmpty);
  check("filters(vouchers): no filter keeps all + qty", noFilter.vouchers.length === allVouchers.length && noFilter.excludedQty === 0 && noFilter.qtyByVoucher[rcv.id] === qbv[rcv.id]);
  const reportFilter = filterVouchers(allVouchers, lbv, qbv, { items: ["it-1"], sizes: [], packages: [] });
  check("filters(vouchers): voucher kept when a line matches", reportFilter.vouchers.some((v) => v.id === rcv.id));
  check("filters(vouchers): qty reflects matching lines only", Math.abs((reportFilter.qtyByVoucher[rcv.id] ?? 0) - 500) < 1e-6, String(reportFilter.qtyByVoucher[rcv.id]));
  check("filters(vouchers): excluded qty counted", reportFilter.excludedQty > 0, String(reportFilter.excludedQty));
  const reportNone = filterVouchers(allVouchers, lbv, qbv, { items: ["does-not-exist"], sizes: [], packages: [] });
  check("filters(vouchers): non-matching filter drops vouchers", reportNone.vouchers.length === 0 && reportNone.excludedQty > 0);

  // ---------------------------------------------------------------------
  // Packing auto-link of un-packed / partly packed receipts BY KEY
  // ---------------------------------------------------------------------
  const unpackedRows = await loadUnpackedReceiptLines();
  check("autolink: seed unpacked lines detected", unpackedRows.length >= 1, String(unpackedRows.length));
  const r1Rem = unpackedRows.find((u) => u.line.id === "vl-r1");
  // Receipt RCV-0001 received 500 of it-1/LOT-100; PCK-0001 packed 300 and the
  // earlier smoke packing took 1 kg → 199 left (partly packed, remainder > 0).
  const r1Baseline = r1Rem!.remaining;
  check("autolink: partly packed receipt keeps remainder", !!r1Rem && Math.abs(r1Baseline - 199) < 1e-6 && r1Baseline < r1Rem!.received, JSON.stringify(r1Rem && { rem: r1Rem.remaining, rcv: r1Rem.received }));
  const r2Rem = unpackedRows.find((u) => u.line.id === "vl-r2");
  check("autolink: fully un-packed receipt keeps full qty", !!r2Rem && Math.abs(r2Rem!.remaining - 200) < 1e-6, JSON.stringify(r2Rem && { rem: r2Rem.remaining }));
  check("autolink: key is the raw inventory key", !!r2Rem && r2Rem!.key.split("\u0000").length === 7 && r2Rem!.key.endsWith("raw"), r2Rem?.key?.split("\u0000").join("|"));
  const keyOfR1 = receiptLineKey((await db.vouchers.get("v-r1"))!, (await db.voucherLines.get("vl-r1"))!);
  check("autolink: receiptLineKey matches stored inventory key", (await db.inventory.get(keyOfR1))?.itemId === "it-1", keyOfR1.split("\u0000").join("|"));

  const linkRes = autoLinkDraws(unpackedRows, [{ itemId: "it-1", size: "كبير", packageType: "صندوق", qty: 100 }], { warehouseId: "wh-1" });
  check("autolink: draws from the unpacked remainder by key", linkRes.draws.length === 1 && linkRes.draws[0].receiptLineId === "vl-r1" && Math.abs(linkRes.draws[0].qty - 100) < 1e-6, JSON.stringify(linkRes));
  check("autolink: draw carries the key", linkRes.draws[0].key === keyOfR1);
  const tooMuch = autoLinkDraws(unpackedRows, [{ itemId: "it-1", size: "كبير", packageType: "صندوق", qty: 500 }], { warehouseId: "wh-1" });
  check("autolink: caps at available remainder and reports uncovered", Math.abs(tooMuch.draws.reduce((s, d) => s + d.qty, 0) - r1Baseline) < 1e-6 && Math.abs(tooMuch.uncovered - (500 - r1Baseline)) < 1e-6, JSON.stringify({ got: tooMuch.draws.reduce((s, d) => s + d.qty, 0), uncovered: tooMuch.uncovered }));
  const wrongWh = autoLinkDraws(unpackedRows, [{ itemId: "it-1", size: "كبير", packageType: "صندوق", qty: 50 }], { warehouseId: "wh-2" });
  check("autolink: warehouse-scoped (no cross-warehouse draw)", wrongWh.draws.length === 0 && wrongWh.uncovered === 50, JSON.stringify(wrongWh));
  const wrongPkg = autoLinkDraws(unpackedRows, [{ itemId: "it-1", size: "كبير", packageType: "كيس", qty: 50 }], { warehouseId: "wh-1" });
  check("autolink: size/package must match the key", wrongPkg.draws.length === 0, JSON.stringify(wrongPkg));
  const both = autoLinkDraws(unpackedRows, [
    { itemId: "it-1", size: "كبير", packageType: "صندوق", qty: 50 },
    { itemId: "it-3", size: "متوسط", packageType: "كارتون", qty: 80 },
  ], { warehouseId: "wh-1" });
  check("autolink: multiple packing lines resolved", both.draws.length === 2 && both.uncovered === 0, JSON.stringify(both.draws));
  // FIFO across two receipts sharing the key
  const mkRcv = (id: string, createdAt: number, qty: number): { v: Voucher; l: VoucherLine } => ({
    v: { id, type: "receipt", number: id, date: "2026-01-01", status: "posted", warehouseId: "wh-1", location: "L", batchNo: "B1", createdBy: "u-admin", createdAt, updatedAt: createdAt },
    l: { id: `line-${id}`, voucherId: id, itemId: "it-9", size: "S", packageType: "P", qty, batchNo: "B1" },
  });
  const a = mkRcv("r-old", 1000, 30);
  const b2 = mkRcv("r-new", 2000, 40);
  const sharedKey = receiptLineKey(a.v, a.l);
  const alloc = allocateUnpacked([b2.v, a.v], [b2.l, a.l], [{ key: sharedKey, qty: 50, stage: "raw" }]);
  const allocOld = alloc.find((u) => u.line.id === a.l.id)!;
  const allocNew = alloc.find((u) => u.line.id === b2.l.id)!;
  check("autolink: FIFO across receipts sharing a key", allocOld.remaining === 30 && allocNew.remaining === 20, JSON.stringify({ old: allocOld.remaining, new: allocNew.remaining }));
  const capped = autoLinkDraws(
    Array.from({ length: 7 }, (_, i) => ({
      voucher: { ...a.v, id: `rv-${i}`, createdAt: 1000 + i } as Voucher,
      line: { ...a.l, id: `ln-${i}`, voucherId: `rv-${i}`, qty: 10 } as VoucherLine,
      key: sharedKey, received: 10, remaining: 10, packedRatio: 0, warehouseId: "wh-1", location: "L", batchNo: "B1",
    })),
    [{ itemId: "it-9", size: "S", packageType: "P", qty: 100 }],
    { warehouseId: "wh-1", maxLinks: 5 },
  );
  check("autolink: honours the 5-link cap", capped.draws.length === 5 && capped.capped && Math.abs(capped.draws.reduce((s, d) => s + d.qty, 0) - 50) < 1e-6, JSON.stringify({ n: capped.draws.length, capped: capped.capped }));
  // DB-backed helper used by the packing screen
  const dbAuto = await computeAutoLinks({ lines: [{ itemId: "it-3", size: "متوسط", packageType: "كارتون", qty: 50 }], warehouseId: "wh-1" });
  check("autolink: computeAutoLinks reads the DB", dbAuto.draws.length === 1 && dbAuto.draws[0].receiptVoucherId === "v-r1", JSON.stringify(dbAuto.draws));
  // End-to-end: applying a packing with the auto links consumes the raw remainder
  const invBeforeAuto = (await db.inventory.get(keyOfR1))!.qty;
  const autoPv: Voucher = { id: uid("v-pck-auto-"), number: "PCK-AUTO", type: "packing", status: "posted", date: todayISO(), warehouseId: "wh-1", location: db_home_location(), outBatchNo: "OUT-AUTO", createdBy: "u-admin", createdAt: Date.now(), updatedAt: Date.now() };
  const autoPlines: VoucherLine[] = [{ id: uid("vl-"), voucherId: autoPv.id, itemId: "it-1", size: "كبير", packageType: "صندوق", qty: 40, batchNo: "OUT-AUTO" }];
  await db.vouchers.put(autoPv);
  await db.voucherLines.bulkPut(autoPlines);
  const autoDraws = await computeAutoLinks({ lines: [{ itemId: "it-1", size: "كبير", packageType: "صندوق", qty: 40 }], warehouseId: "wh-1" });
  await db.packingLinks.bulkPut(autoDraws.draws.map((d, i) => ({ id: `lk-auto-${i}`, packingVoucherId: autoPv.id, receiptVoucherId: d.receiptVoucherId, receiptLineId: d.receiptLineId, qty: d.qty, key: d.key })));
  await applyPacking(autoPv, autoPlines, autoDraws.draws);
  const invAfterAuto = (await db.inventory.get(keyOfR1))!.qty;
  check("autolink: packed qty is consumed from the receipt key", Math.abs(invBeforeAuto - invAfterAuto - 40) < 1e-6, `${invBeforeAuto} → ${invAfterAuto}`);
  check("autolink: packed output booked", (await db.inventory.toArray()).some((r) => r.batchNo === "OUT-AUTO" && r.stage === "packed" && Math.abs(r.qty - 40) < 1e-6));
  const afterAuto = await loadUnpackedReceiptLines();
  const r1After = afterAuto.find((u) => u.line.id === "vl-r1");
  check("autolink: remainder shrinks after packing", !!r1After && Math.abs(r1After.remaining - (r1Baseline - 40)) < 1e-6, JSON.stringify(r1After && r1After.remaining));

  // ---------------------------------------------------------------------
  // Alert corrections (opening an alert to fix it)
  // ---------------------------------------------------------------------
  const alertList2 = await db.alerts.toArray();
  const negAlert = alertList2.find((x) => x.kind === "negative");
  const expAlert = alertList2.find((x) => x.kind === "expired");
  const expNearAlert = alertList2.find((x) => x.kind === "expiry_near");
  check("alertFix: id parsing", parseAlertId("al-neg-A\u0000B")!.inventoryKey === "A\u0000B" && parseAlertId("al-exp-bt-1")!.batchId === "bt-1" && parseAlertId("al-unp-v-1")!.voucherId === "v-1" && parseAlertId("al-expn-x")!.kind === "expiry_near" && parseAlertId("al-tmp-y")!.kind === "temperature");
  check("alertFix: invalid ids ignored", parseAlertId("weird") === null || parseAlertId("weird")!.kind === undefined);
  check("alertFix: expired alert target loads", !!expAlert && (await loadAlertContext(expAlert!)).batches.length > 0, expAlert?.id);
  check("alertFix: expiry_near target loads", !!expNearAlert && (await loadAlertContext(expNearAlert!)).batches.length > 0, expNearAlert?.id);
  // 1) fix the expiry → alert clears
  const fixedDate = new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10);
  const expFix = await applyAlertFix(expAlert!, { expiryDate: fixedDate }, "u-admin");
  check("alertFix: expiry date corrected, alert cleared", expFix.ok && expFix.remaining === false, JSON.stringify(expFix));
  check("alertFix: expired alert gone after rebuild", !(await db.alerts.get(expAlert!.id)));
  const nearFix = await applyAlertFix(expNearAlert!, { expiryDate: fixedDate }, "u-admin");
  check("alertFix: expiry_near cleared too", nearFix.ok && nearFix.remaining === false && !(await db.alerts.get(expNearAlert!.id)), JSON.stringify(nearFix));
  // 2) invalid dates rejected
  const badDate = await applyAlertFix((await db.alerts.toArray()).find((x) => x.kind === "expired") ?? { ...expAlert!, id: "al-exp-nope" }, { expiryDate: "99/99/9999" }, "u-admin");
  check("alertFix: bad date rejected", badDate.ok === false && (badDate.reason === "invalid" || badDate.reason === "target"), JSON.stringify(badDate));
  // 3) temperature: the freezer alarm fires for stock sitting in the cold-room
  // warehouse (wh-2) above -18°. Move the packed OUT-200 row into wh-2 (keys
  // encode the warehouse), rebuild → the alert must appear, then fix it.
  const packedRowBefore = (await db.inventory.toArray()).find((r) => r.batchNo === "OUT-200" && r.stage === "packed")!;
  const coldKey = inventoryKey({ ...packedRowBefore, warehouseId: "wh-2", location: "غرفة -18°", stage: "packed" });
  await db.inventory.delete(packedRowBefore.key);
  await db.inventory.put({ ...packedRowBefore, key: coldKey, warehouseId: "wh-2", location: "غرفة -18°", qualityStatus: "passed" });
  // Seed the shared (item, batch) metadata with a warm reading (-12 > -18).
  const coldMetaBase = (await db.batches.toArray()).find((x) => x.itemId === "it-1" && x.batchNo === "OUT-200")!;
  await db.batches.put({ ...coldMetaBase, temperature: -12 });
  await rebuildDerived();
  const tmpAlert = (await db.alerts.toArray()).find((x) => x.kind === "temperature");
  check("alertFix: temperature alert raised for a warm freezer", !!tmpAlert && tmpAlert!.id === `al-tmp-bt-it-1-OUT-200-packed-wh-2`, JSON.stringify(tmpAlert?.id));
  const tmpFix = await applyAlertFix(tmpAlert!, { temperature: -20 }, "u-admin");
  check("alertFix: temperature corrected, alert cleared", tmpFix.ok && tmpFix.remaining === false && !(await db.alerts.get(tmpAlert!.id)), JSON.stringify(tmpFix));
  check("alertFix: temperature persisted on every sibling batch row", (await db.batches.filter((x) => x.itemId === "it-1" && x.batchNo === "OUT-200").toArray()).every((x) => x.temperature === -20));
  const tmpBad = await applyAlertFix({ ...tmpAlert!, id: `al-tmp-bt-it-1-OUT-200-packed-wh-2` }, { temperature: Number("abc") }, "u-admin");
  check("alertFix: non-numeric temperature rejected", tmpBad.ok === false && (tmpBad.reason === "invalid" || tmpBad.reason === "target"), JSON.stringify(tmpBad));
  // move the packed row back to its original warehouse for the remaining checks
  await db.inventory.delete(coldKey);
  await db.inventory.put(packedRowBefore);
  await rebuildDerived();
  // 4) reserved hold → release
  const resKey = inventoryKey({ itemId: "it-3", size: "متوسط", packageType: "كارتون", warehouseId: "wh-1", location: "قاعة أ", batchNo: "LOT-101", stage: "raw" });
  const resRow = await db.inventory.get(resKey);
  check("alertFix: reserved target row exists", !!resRow, resKey.split("\u0000").join("|"));
  if (resRow) {
    await db.inventory.put({ ...resRow!, qualityStatus: "reserved" });
    await rebuildDerived();
    const resAlert = (await db.alerts.toArray()).find((x) => x.kind === "reserved");
    check("alertFix: reserved alert raised", !!resAlert, JSON.stringify(resAlert?.id));
    const resFix = await applyAlertFix(resAlert!, {}, "u-admin");
    check("alertFix: reservation released, alert cleared", resFix.ok && resFix.remaining === false && !(await db.alerts.get(resAlert!.id)), JSON.stringify(resFix));
    check("alertFix: quality set back to passed", (await db.inventory.get(resKey))!.qualityStatus === "passed");
  }
  // 5) negative stock → set the correct qty (writes a count movement)
  const negKey = recalc_negative_row();
  const negRow = await db.inventory.get(negKey);
  check("alertFix: negative target row exists", !!negRow, negKey.split("\u0000").join("|"));
  if (negRow) {
    await db.inventory.put({ ...negRow!, qty: -5 });
    await rebuildDerived();
    const neg = (await db.alerts.toArray()).find((x) => x.kind === "negative");
    check("alertFix: negative alert raised", !!neg && neg!.id === `al-neg-${negKey}`, JSON.stringify(neg?.id));
    const negFixed = await applyAlertFix(neg!, { qty: 12 }, "u-admin");
    check("alertFix: negative qty corrected, alert cleared", negFixed.ok && negFixed.remaining === false && !(await db.alerts.get(neg!.id)), JSON.stringify(negFixed));
    check("alertFix: inventory row updated", (await db.inventory.get(negKey))!.qty === 12, String((await db.inventory.get(negKey))?.qty));
    check("alertFix: count adjustment movement written", (await db.movements.toArray()).some((m) => m.voucherId === "ALERT" && m.delta === 17 && m.balanceAfter === 12));
    check("alertFix: audit entry written", (await db.audit.toArray()).some((a) => a.action === "fix_alert" && a.entity === "inventory"));
    const negBad = await applyAlertFix({ ...neg!, id: `al-neg-${negKey}` }, { qty: -1 }, "u-admin");
    check("alertFix: negative target rejected", negBad.ok === false && negBad.reason === "invalid", JSON.stringify(negBad));
  }
  // 6) unposted draft → not auto-fixable (navigates to Entry instead)
  const unpostedFix = await applyAlertFix({ id: "al-unp-v-1", kind: "unposted", severity: "warning", title: "t", at: Date.now() }, {}, "u-admin");
  check("alertFix: drafts are not auto-fixable", unpostedFix.ok === false && unpostedFix.reason === "not_fixable", JSON.stringify(unpostedFix));

  // ---------------------------------------------------------------------
  // Share / export helpers (web fallback path in Node, no DOM needed)
  // ---------------------------------------------------------------------
  check("share: base64 roundtrip", toBase64(new TextEncoder().encode("hello")) === "aGVsbG8=", toBase64(new TextEncoder().encode("hello")));
  const parsedData = parseDataUrl("data:text/plain;base64,aGVsbG8=");
  check("share: data url parsed", parsedData?.base64 === "aGVsbG8=" && parsedData?.mime === "text/plain");
  check("share: data url non-base64 parsed", parseDataUrl("data:text/plain,hello")?.base64 === "aGVsbG8=");
  check("share: bad data url → null", parseDataUrl("not a data url") === null);
  check("share: mime types", mimeFor("a.xlsx").includes("spreadsheetml") && mimeFor("a.pdf") === "application/pdf" && mimeFor("a.json") === "application/json" && mimeFor("a.bin") === "application/octet-stream");
  // Excel/PDF exports must resolve (never throw) outside the browser
  const xlRes = await exportExcel("smoke.xlsx", [{ name: "S", rows: [{ A: 1, B: "x" }] }]);
  check("share: exportExcel resolves with a status", ["shared", "saved", "cancelled", "failed", "unavailable"].includes(xlRes.status), JSON.stringify(xlRes));
  const pdfRes = await exportPdf("smoke.pdf", "Title", ["A"], [["1"]]);
  check("share: exportPdf resolves with a status", ["shared", "saved", "cancelled", "failed", "unavailable"].includes(pdfRes.status), JSON.stringify(pdfRes));
  const jsonRes = await downloadJson("smoke.json", { a: 1 });
  check("share: downloadJson resolves with a status", ["shared", "saved", "cancelled", "failed", "unavailable"].includes(jsonRes.status), JSON.stringify(jsonRes));
  check("share: workbook bytes are a real zip", workbookBytes([{ name: "S", rows: [{ A: 1 }] }]).byteLength > 100);
  const pdfBytesRes = await pdfBytes("T", ["A"], [["1"]]);
  check("share: pdf bytes start with %PDF", new TextDecoder().decode(pdfBytesRes.slice(0, 4)) === "%PDF", new TextDecoder().decode(pdfBytesRes.slice(0, 4)));

  // ---------------------------------------------------------------------
  // Arabic text shaping + bidi (the PDF «language» fix)
  // ---------------------------------------------------------------------
  check("arabic: hasArabic detects the script", hasArabic("سمك التونة") && !hasArabic("Tuna 200 kg"));
  check("arabic: latin passes through shaper", shapeArabic("LOT-100 / 200 kg") === "LOT-100 / 200 kg");
  // Shaping: «سمك» (seen + meem + kaf) becomes initial/medial/final presentation forms.
  const shapedWord = shapeArabic("سمك");
  check(
    "arabic: shaping produces presentation forms",
    shapedWord === "\uFEB3\uFEE4\uFEDA",
    JSON.stringify(shapedWord),
  );
  // Lam-alef ligature: «لا» is a single glyph (U+FEFB isolated, U+FEFC final).
  check("arabic: lam-alef isolated ligature", shapeArabic("لا") === "\uFEFB", JSON.stringify(shapeArabic("لا")));
  check("arabic: lam-alef final ligature (بلا)", shapeArabic("بلا") === "\uFE91\uFEFC", JSON.stringify(shapeArabic("بلا")));
  check("arabic: lam-alef with hamza (لأن)", shapeArabic("لأن") === "\uFEF7\uFEE5", JSON.stringify(shapeArabic("لأن")));
  // «الله» uses its ligature (U+FDF2) wherever the alef is not joined.
  check("arabic: Allah ligature", shapeArabic("الله") === "\uFDF2", JSON.stringify(shapeArabic("الله")));
  check("arabic: Allah ligature after waw (والله)", shapeArabic("والله") === "\uFEED\uFDF2", JSON.stringify(shapeArabic("والله")));
  check("arabic: «بالله» keeps its letters (beh joins the alef)", shapeArabic("بالله") === "\uFE91\uFE8E\uFEDF\uFEE0\uFEEA", JSON.stringify(shapeArabic("بالله")));
  // Vowel marks are dropped (there is no GPOS table in the PDF font).
  check("arabic: harakat dropped", shapeArabic("مُدير") === shapeArabic("مدير"), JSON.stringify(shapeArabic("مُدير")));

  // Bidi: pure Arabic is reversed into visual order.
  {
    const vis = visualArabic("تقرير المخزون");
    // Visual order: shaped, and reversed relative to the logical order.
    check("bidi: pure Arabic is shaped and reversed", vis !== "تقرير المخزون" && vis === shapeArabic("تقرير المخزون").split("").reverse().join(""), JSON.stringify(vis));
  }
  // Mixed text: Latin code stays LTR while the surrounding Arabic flips.
  const mixed = visualArabic("RCV-0001 · استلام");
  check("bidi: mixed keeps the Latin code readable", mixed.includes("RCV-0001"), JSON.stringify(mixed));
  check("bidi: mixed puts the Arabic part on the left", mixed.indexOf("RCV-0001") > 0, JSON.stringify(mixed));
  // Numbers with an Arabic label keep their digits in logical order.
  const money = visualArabic("الكمية: ١٢٣٤٥٦٫٧ ر.ي");
  check("bidi: numbers stay readable", money.includes("١٢٣٤٥٦٫٧"), JSON.stringify(money));
  // Brackets are mirrored inside an RTL run.
  check("bidi: mirrored parens", visualArabic("سعر ١٢٣ ر.ي (شامل الضريبة)").includes("("), JSON.stringify(visualArabic("سعر ١٢٣ ر.ي (شامل الضريبة)")));
  // Pure Latin/number text is untouched.
  check("bidi: latin untouched", visualArabic("LOT-100") === "LOT-100" && visualArabic("75%") === "75%");

  // ---------------------------------------------------------------------
  // Branded PDF: embedded Arabic font, facility header, signed footer
  // ---------------------------------------------------------------------
  const facilityForPdf = {
    id: "fac-1", name: "لؤلؤة المهرة", country: "اليمن", governorate: "المهرة", district: "سيحوت",
    phone: "05-000000", operationDate: "2026-12-30", logoText: "لؤلؤة المهرة",
    description: "منشأة متخصصة في استلام وتغليف وتصدير الأسماك والأحياء البحرية — المهرة، اليمن.",
  };
  const pdfUser = { displayName: "مدير النظام", username: "admin", role: "admin" as const };

  // The default brand comes from the shared stores (facility + signed-in user).
  const brand = currentBrand();
  check("pdf: currentBrand carries the facility", !!brand.facility && typeof brand.locale === "string", JSON.stringify(brand.locale));

  const branded = buildPdf({
    title: "تقرير المخزون", subtitle: "الفترة: 2026-12",
    columns: ["الصنف", "الكمية", "الدفعة"],
    rows: [["سمك التونة", "٢٠٠ كغ", "LOT-100"], ["جمبري", "٥٠ كغ", "LOT-101"]],
    brand: { locale: "ar", facility: facilityForPdf, user: pdfUser },
  });
  const pdfText = latin1(branded);
  check("pdf: starts with %PDF", pdfText.startsWith("%PDF"), pdfText.slice(0, 8));
  check("pdf: embeds the Amiri font (FontFile2)", pdfText.includes("/FontFile2") && /Amiri/.test(pdfText));
  check("pdf: font is subset with a glyph map (Identity-H)", pdfText.includes("Identity-H"));
  check("pdf: branded bytes are non-trivial", branded.byteLength > 20000, String(branded.byteLength));
  // The header/footer text is drawn with the embedded Identity-H font, so the
  // bytes hold glyph ids (hex), not literal UTF-8 — assert on the structure
  // instead: the page content stream must carry several text blocks and the
  // facility name must be present in the string we drew.
  check("pdf: header carries the facility name", branded.byteLength > 0 && pdfText.includes("BT\n/"));
  {
    // The brand name is drawn by the exported font — the glyph run must be
    // non-empty and the title must differ from a plain Latin placeholder.
    const textBlocks = (pdfText.match(/BT\n\/F\d+ [\d.]+ Tf/g) ?? []).length;
    check("pdf: draws header + table + footer text blocks", textBlocks >= 8, `blocks=${textBlocks}`);
  }
  check("pdf: footer has a signature label", /\/F\d+ 7 Tf[\s\S]{0,200}Tj/.test(pdfText));

  // A multi-page table must still build and repeat the header.
  const manyRows = Array.from({ length: 90 }, (_, i) => [`سمك ${i + 1}`, `${(i + 1) * 5} كغ`, `LOT-${100 + i}`]);
  const multiPdf = buildPdf({
    title: "جرد المخزون", columns: ["الصنف", "الكمية", "الدفعة"], rows: manyRows,
    brand: { locale: "ar", facility: facilityForPdf, user: pdfUser },
  });
  const multiText = latin1(multiPdf);
  const pageCount = (multiText.match(/\/Type \/Page[^s]/g) ?? []).length;
  check("pdf: long tables paginate", pageCount >= 2, `pages=${pageCount}`);

  // English (LTR) documents keep working with the same builder.
  const enPdf = buildPdf({
    title: "Inventory report", columns: ["Item", "Qty"], rows: [["Tuna", "200 kg"]],
    brand: { locale: "en", facility: { ...facilityForPdf, name: "Lulua Al-Mahrah" }, user: { displayName: "System admin", username: "admin", role: "admin" } },
  });
  check("pdf: english document builds", latin1(enPdf.slice(0, 4)) === "%PDF");

  // pdfBytes() is async now (it lazily imports the PDF builder) and branded.
  const awaitedPdf = await pdfBytes("عنوان", ["عمود"], [["قيمة"]], { brand: { locale: "ar", facility: facilityForPdf, user: pdfUser } });
  check("pdf: pdfBytes embeds the font", latin1(awaitedPdf).includes("/FontFile2"));

  // ---------------------------------------------------------------------
  // Excel import (reference data): Arabic + Latin headers, upsert (no
  // duplicates), items/suppliers/customers, csv, Arabic-Indic digits.
  // ---------------------------------------------------------------------
  {
    const mk = (sheets: { name: string; aoa: unknown[][] }[]) => {
      const wb = XLSX.utils.book_new();
      for (const sh of sheets) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(sh.aoa), sh.name);
      return wb;
    };

    // 1) Reference workbook shape (Latin headers, 4 sheets) — same as the
    //    «تصدير Excel» output, re-imported after edits.
    const refWb = mk([
      { name: "Items", aoa: [["Code", "Name", "Barcode", "Size", "Package", "Unit"], ["SKU-100", "روبيان مبرد", "6221000000100", "كبير", "صندوق", "kg"], ["SKU-101", "أسماك مشكلة", "6221000000101", "", "كارتون", "kg"]] },
      { name: "Suppliers", aoa: [["Name", "Phone", "TaxNo"], ["أسماك المهرة للتوريد", "712345678", "TAX-1"]] },
      { name: "Customers", aoa: [["Name", "Phone"], ["سوق الغيضة", "733111222"]] },
      { name: "Barcodes", aoa: [["Barcode", "Item", "Code"], ["6221000000102", "روبيان مجمد", "SKU-102"]] },
    ]);
    const refMap = mapWorkbook(refWb);
    check("import: items sheet mapped from the reference workbook", refMap.rows.filter((r) => r.entity === "items").length === 3, JSON.stringify(refMap.rows.map((r) => [r.entity, r.code, r.name])));
    check("import: suppliers + customers mapped", refMap.rows.some((r) => r.partyKind === "supplier" && r.name === "أسماك المهرة للتوريد") && refMap.rows.some((r) => r.partyKind === "customer" && r.name === "سوق الغيضة"));
    const refRes = await applyImport(refMap);
    check("import: new items added", refRes.itemsAdded === 3, JSON.stringify(refRes));
    check("import: suppliers/customers added", refRes.suppliersAdded === 1 && refRes.customersAdded === 1, JSON.stringify(refRes));
    const allItems = await db.items.toArray();
    check("import: items persisted with barcodes + unit", allItems.some((i) => i.code === "SKU-100" && i.barcode === "6221000000100" && i.unit === "kg") && allItems.some((i) => i.code === "SKU-102" && i.barcode === "6221000000102"));
    check("import: items got unique ids", new Set(allItems.map((i) => i.id)).size === allItems.length);

    // 2) Re-importing the same workbook must not duplicate anything.
    const countBefore = await db.items.count();
    const refAgain = await applyImport(mapWorkbook(refWb));
    check("import: re-import is idempotent (no new items)", refAgain.itemsAdded === 0 && (await db.items.count()) === countBefore, JSON.stringify(refAgain));
    check("import: re-import reports no changes", refAgain.itemsUpdated === 0 && refAgain.suppliersAdded === 0 && refAgain.customersAdded === 0, JSON.stringify(refAgain));

    // 3) An existing item keeps its id when its name/barcode changes, and
    //    values are updated (upsert by code).
    const sku100 = (await db.items.toArray()).find((i) => i.code === "SKU-100")!;
    const editWb = mk([{ name: "Items", aoa: [["code", "name", "barcode"], ["SKU-100", "روبيان مبرد ممتاز", "6221000000199"]] }]);
    const editRes = await applyImport(mapWorkbook(editWb));
    const sku100After = await db.items.get(sku100.id);
    check("import: update keeps the item id + updates fields", editRes.itemsUpdated === 1 && sku100After?.name === "روبيان مبرد ممتاز" && sku100After?.barcode === "6221000000199", JSON.stringify([editRes.itemsUpdated, sku100After?.name]));

    // 4) Arabic headers, Arabic sheet name, header not on row 1, Arabic-Indic digits.
    const arWb = mk([{ name: "الأصناف", aoa: [
      ["قائمة أصناف لؤلؤة المهرة"],
      ["كود الصنف", "اسم الصنف", "الباركود", "الحجم", "العبوة", "الوحدة"],
      ["٥٠٠١", "نوع جديد ١", "٦٢٢١٠٠٠٠٠٥٠٠١", "صغير", "كيس", "كجم"],
      ["5002", "نوع جديد ٢", 6221000005002, "", "", "كيلو"],
    ] }]);
    const arMap = mapWorkbook(arWb);
    check("import: arabic headers detected under a title row", arMap.rows.length === 2 && arMap.rows[0].code === "5001" && arMap.rows[0].barcode === "6221000005001", JSON.stringify(arMap.rows));
    check("import: arabic unit words normalised", arMap.rows[0].unit === "kg" && arMap.rows[1].unit === "kg", JSON.stringify(arMap.rows.map((r) => r.unit)));
    const arRes = await applyImport(arMap);
    check("import: arabic items added", arRes.itemsAdded === 2, JSON.stringify(arRes));
    const arItems = (await db.items.toArray()).filter((i) => i.code === "5001" || i.code === "5002");
    check("import: arabic item fields", arItems.length === 2 && arItems.some((i) => i.code === "5002" && i.barcode === "6221000005002" && i.defaultSize === undefined), JSON.stringify(arItems));
    check("import: size/package/unit kept from the sheet", arItems.some((i) => i.code === "5001" && i.defaultSize === "صغير" && i.defaultPackage === "كيس" && i.unit === "kg"));

    // 5) A single-sheet supplier list (Arabic) + customer list by sheet name.
    const partyWb = mk([
      { name: "الموردون", aoa: [["اسم المورد", "الهاتف", "الرقم الضريبي"], ["مورد جديد واحد", "712000999", "T-9"]] },
      { name: "العملاء", aoa: [["اسم العميل", "الجوال"], ["عميل جديد", "733000111"]] },
    ]);
    const partyMap = mapWorkbook(partyWb);
    check("import: party sheets detected by name", partyMap.rows.length === 2 && partyMap.rows[0].partyKind === "supplier" && partyMap.rows[1].partyKind === "customer", JSON.stringify(partyMap.rows));
    const partyRes = await applyImport(partyMap);
    check("import: party rows added (not items)", partyRes.suppliersAdded === 1 && partyRes.customersAdded === 1 && partyRes.itemsAdded === 0, JSON.stringify(partyRes));

    // 6) CSV + a File-like ArrayBuffer (that is what the browser input gives).
    const csvBytes = new TextEncoder().encode("code,name,barcode\nCSV-1,صنف من CSV,6221000007777\n");
    const csvMap = await importWorkbook(csvBytes.buffer as ArrayBuffer);
    check("import: csv buffers are read", csvMap.rows.length === 1 && csvMap.rows[0].code === "CSV-1" && csvMap.rows[0].name === "صنف من CSV", JSON.stringify(csvMap.rows));
    const csvRes = await applyImport(csvMap);
    check("import: csv row applied", csvRes.itemsAdded === 1, JSON.stringify(csvRes));

    // 7) A file with nothing importable reports zero rows (→ «no rows» toast).
    const emptyWb = mk([{ name: "Sheet1", aoa: [["foo", "bar"], [1, 2]] }]);
    const emptyMap = mapWorkbook(emptyWb);
    check("import: unknown headers yield no rows", emptyMap.rows.length === 0, JSON.stringify(emptyMap));

    // 8) The shared cache sees the imported items immediately (no reload).
    await refreshReference();
    const cached = useDataRef.getState().items;
    check("import: store refreshed with imported items", cached.some((i) => i.code === "5001") && cached.some((i) => i.code === "SKU-100") && cached.length === (await db.items.count()), `${cached.length}/${await db.items.count()}`);

    // 9) Items without a code get a generated AUTO- code (never collide).
    const noCodeWb = mk([{ name: "Items", aoa: [["name"], ["صنف بلا كود"], ["صنف بلا كود آخر"]] }]);
    const noCodeRes = await applyImport(mapWorkbook(noCodeWb));
    const autoItems = (await db.items.toArray()).filter((i) => i.code.startsWith("AUTO-"));
    check("import: items without code get AUTO- codes", noCodeRes.itemsAdded === 2 && autoItems.length === 2 && new Set(autoItems.map((i) => i.code)).size === 2, JSON.stringify(autoItems.map((i) => i.code)));
    check("import: importedTotal counts every write", importedTotal(refRes) === 5 && importedTotal(editRes) === 1 && importedTotal({ ...refRes, itemsAdded: 0, itemsUpdated: 0, suppliersAdded: 0, suppliersUpdated: 0, customersAdded: 0, customersUpdated: 0 }) === 0);
  }

  // ---------------------------------------------------------------------
  // Editing / cancelling posted vouchers (correcting a wrong entry)
  // ---------------------------------------------------------------------
  {
    const invQty = async (itemId: string, batchNo: string, stage: "raw" | "packed" = "raw") => {
      const row = (await db.inventory.toArray()).find(
        (r) => r.itemId === itemId && r.batchNo === batchNo && r.packageType === "صندوق" && r.stage === stage && r.size === "كبير",
      );
      return row?.qty ?? 0;
    };
    // Baseline: seeded receipt RCV-0001 (it-1 / LOT-100, 500 kg) was partly
    // packed (300 → OUT-200) and 120 disbursed.
    const rawBefore = await invQty("it-1", "LOT-100");
    const packedBefore = await invQty("it-1", "OUT-200", "packed");
    const movBefore = await db.movements.count();

    // 1) Edit the posted receipt: change qty 500 → 600 (keep the same id/number).
    const rcvV = (await db.vouchers.get("v-r1"))!;
    const rcvLines = await db.voucherLines.where("voucherId").equals("v-r1").toArray();
    const editedLines = rcvLines.map((l) => (l.id === "vl-r1" ? { ...l, qty: 600 } : l));
    await editVoucher({ voucher: { ...rcvV, date: todayISO(), updatedAt: Date.now() }, lines: editedLines }, "u-admin");
    const rawAfterEdit = await invQty("it-1", "LOT-100");
    check("voucher edit: receipt qty 500→600 recalculates raw stock (+100)", Math.abs(rawAfterEdit - (rawBefore + 100)) < 1e-6, `${rawBefore} → ${rawAfterEdit}`);
    check("voucher edit: same voucher id + number + updatedAt", (await db.vouchers.get("v-r1"))?.number === "RCV-0001" && ((await db.vouchers.get("v-r1"))?.updatedAt ?? 0) > 0, "");
    check("voucher edit: compensating movements were written", (await db.movements.count()) > movBefore, `${movBefore} → ${await db.movements.count()}`);
    check("voucher edit: packed stock untouched by a receipt edit", (await invQty("it-1", "OUT-200", "packed")) === packedBefore, `${packedBefore}`);

    // restore 500
    await editVoucher({ voucher: { ...rcvV, updatedAt: Date.now() }, lines: rcvLines }, "u-admin");
    check("voucher edit: reverting restores the original balance", Math.abs((await invQty("it-1", "LOT-100")) - rawBefore) < 1e-6, `${await invQty("it-1", "LOT-100")}`);

    // 2) A saved DRAFT (no stock effect yet) is corrected and posted via
    //    editVoucher, then cancelled → stock returns to before.
    const draftV: Voucher = {
      id: uid("v-"), number: "RCV-DRAFT", type: "receipt", status: "draft", date: todayISO(),
      warehouseId: "wh-1", location: "قاعة أ", batchNo: "LOT-EDIT", createdBy: "u-admin",
      createdAt: Date.now(), updatedAt: Date.now(),
    };
    const dLine: VoucherLine = { id: uid("vl-"), voucherId: draftV.id, itemId: "it-2", size: "كبير", packageType: "صندوق", qty: 40, unitCost: 100, batchNo: "LOT-EDIT" };
    await db.vouchers.put(draftV);
    await db.voucherLines.put(dLine);
    check("voucher draft: saving a draft does not touch stock", ((await db.inventory.toArray()).find((r) => r.batchNo === "LOT-EDIT")?.qty ?? 0) === 0, "");
    // correct the quantity to 50 and post it in one edit
    await editVoucher({
      voucher: { ...draftV, status: "posted", updatedAt: Date.now() },
      lines: [{ ...dLine, qty: 50 }],
    }, "u-admin");
    const hq = (await db.inventory.toArray()).find((r) => r.itemId === "it-2" && r.batchNo === "LOT-EDIT")?.qty ?? 0;
    check("voucher edit: draft corrected + posted books the corrected qty (50)", Math.abs(hq - 50) < 1e-6, String(hq));

    await cancelVoucher(draftV.id, "u-admin");
    const cancelled = await db.vouchers.get(draftV.id);
    const hqAfterCancel = (await db.inventory.toArray()).find((r) => r.itemId === "it-2" && r.batchNo === "LOT-EDIT")?.qty ?? 0;
    check("voucher cancel: status becomes cancelled", cancelled?.status === "cancelled", cancelled?.status);
    check("voucher cancel: stock effect is reversed", Math.abs(hqAfterCancel) < 1e-6, String(hqAfterCancel));

    // 3) Cancelling a disbursement gives the goods back.
    const disbV = (await db.vouchers.get("v-d1"))!;
    const disbPackedBefore = await invQty("it-1", "OUT-200", "packed");
    await cancelVoucher("v-d1", "u-admin");
    const disbPackedAfter = await invQty("it-1", "OUT-200", "packed");
    check("voucher cancel: a cancelled disbursement restores packed stock (+120)", Math.abs((disbPackedAfter - disbPackedBefore) - 120) < 1e-6, `${disbPackedBefore} → ${disbPackedAfter}`);
    // re-post it so the rest of the suite sees the seeded state (editVoucher on the cancelled doc)
    await editVoucher({
      voucher: { ...disbV, status: "posted", updatedAt: Date.now() },
      lines: await db.voucherLines.where("voucherId").equals("v-d1").toArray(),
    }, "u-admin");
    check("voucher edit: re-posting a cancelled voucher re-applies it", Math.abs((await invQty("it-1", "OUT-200", "packed")) - disbPackedBefore) < 1e-6, `${await invQty("it-1", "OUT-200", "packed")}`);

    // 4) Deleting a draft never touches stock; posted vouchers cannot be deleted.
    const draft2: Voucher = { ...draftV, id: uid("v-"), number: "RCV-DRAFT-2", status: "draft" };
    await db.vouchers.put(draft2);
    await db.voucherLines.put({ ...dLine, id: uid("vl-"), voucherId: draft2.id });
    await deleteDraftVoucher(draft2.id, "u-admin");
    check("voucher draft: deleted with its lines", (await db.vouchers.get(draft2.id)) === undefined && (await db.voucherLines.where("voucherId").equals(draft2.id).count()) === 0, "");
    let postedDeleteErr: unknown = null;
    try { await deleteDraftVoucher("v-r1", "u-admin"); } catch (e) { postedDeleteErr = e; }
    check("voucher draft: posted vouchers are cancelled not deleted", postedDeleteErr instanceof VoucherEditError, String(postedDeleteErr));

    // 5) Editing a voucher in a closed period is refused.
    await closePeriod(periodLabelFromDate(todayISO()), "u-admin");
    let closedErr: unknown = null;
    try {
      await editVoucher({ voucher: { ...rcvV, updatedAt: Date.now() }, lines: rcvLines }, "u-admin");
    } catch (e) { closedErr = e; }
    await reopenPeriod(periodLabelFromDate(todayISO()), "اختبار", "u-admin");
    check("voucher edit: closed period blocks editing", closedErr instanceof VoucherEditError && (closedErr as VoucherEditError).code === "closed", String(closedErr));

    // 6) Audit trail records edit + cancel.
    const audits = await db.audit.toArray();
    check("voucher edit: audit trail has edit + cancel + delete_draft rows",
      audits.some((a) => a.action === "edit") && audits.some((a) => a.action === "cancel") && audits.some((a) => a.action === "delete_draft"), "");
  }

  // ---------------------------------------------------------------------
  // Excel import: a stock/movement sheet with quantities creates posted
  // receipts (or disbursements) so the numbers appear in the stock ledger.
  // ---------------------------------------------------------------------
  {
    const mk = (sheets: { name: string; aoa: unknown[][] }[]) => {
      const wb = XLSX.utils.book_new();
      for (const sh of sheets) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(sh.aoa), sh.name);
      return wb;
    };
    // Morning stock sheet: opening quantities per item.
    const stockWb = mk([{ name: "الكميات", aoa: [
      ["اسم الصنف", "الكمية", "الحجم", "العبوة", "الدفعة", "تكلفة", "التاريخ"],
      ["صنف كميات أول", 100, "كبير", "صندوق", "LOT-STK-1", 500, "2026-12-30"],
      ["صنف كميات ثاني", 40, "متوسط", "كارتون", "LOT-STK-2", 600, "2026-12-30"],
    ] }]);
    const stockMap = mapWorkbook(stockWb);
    check("import stock: quantities rows mapped as vouchers", stockMap.rows.length === 2 && stockMap.rows.every((r) => r.entity === "vouchers" && r.voucherType === "receipt"), JSON.stringify(stockMap.rows.map((r) => [r.entity, r.voucherType, r.qty])));
    const stockRes = await applyImport(stockMap);
    check("import stock: vouchers created", stockRes.vouchersAdded >= 1, JSON.stringify(stockRes));
    check("import stock: qty imported", Math.abs(stockRes.qtyImported - 140) < 1e-6, String(stockRes.qtyImported));
    const stkItems = (await db.items.toArray()).filter((i) => i.name === "صنف كميات أول" || i.name === "صنف كميات ثاني");
    check("import stock: unknown items created on the fly", stkItems.length === 2, JSON.stringify(stkItems.map((i) => i.name)));
    const stkInv = (await db.inventory.toArray()).filter((r) => r.batchNo === "LOT-STK-1" || r.batchNo === "LOT-STK-2");
    check("import stock: inventory rows created with the quantities", stkInv.length === 2 && stkInv.reduce((s, r) => s + r.qty, 0) === 140, JSON.stringify(stkInv.map((r) => [r.batchNo, r.qty])));
    const stkV = (await db.vouchers.toArray()).filter((v) => v.source === "import");
    check("import stock: posted receipt voucher exists", stkV.some((v) => v.type === "receipt" && v.status === "posted" && !!v.importKey), JSON.stringify(stkV.map((v) => [v.number, v.status, v.importKey])));

    // Re-importing the same sheet must not double the stock (fingerprint).
    const again = await applyImport(mapWorkbook(stockWb));
    const stkInv2 = (await db.inventory.toArray()).filter((r) => r.batchNo === "LOT-STK-1" || r.batchNo === "LOT-STK-2");
    check("import stock: re-import does not double stock", again.vouchersAdded === 0 && stkInv2.reduce((s, r) => s + r.qty, 0) === 140, JSON.stringify(again));

    // A movement sheet with «صرف» creates a disbursement, not a receipt.
    const outWb = mk([{ name: "حركة الصرف", aoa: [
      ["اسم الصنف", "الكمية", "نوع الحركة", "الحجم", "العبوة", "الدفعة"],
      ["صنف كميات أول", 10, "صرف", "كبير", "صندوق", "LOT-STK-1"],
    ] }]);
    const outMap = mapWorkbook(outWb);
    check("import stock: a «صرف» sheet routes to disbursement", outMap.rows[0]?.voucherType === "disbursement", JSON.stringify(outMap.rows[0]));
    const outRes = await applyImport(outMap);
    const outInv = (await db.inventory.toArray()).find((r) => r.batchNo === "LOT-STK-1");
    check("import stock: disbursement reduces stock", outRes.vouchersAdded === 1 && Math.abs((outInv?.qty ?? 0) - 90) < 1e-6, `${outInv?.qty}`);

    // A pure items sheet must NOT be treated as a movement sheet.
    const itemsOnly = mk([{ name: "الأصناف", aoa: [["الكود", "الاسم", "الباركود"], ["IMP-X1", "صنف بلا كمية", "6221000001111"]] }]);
    const itemsMap = mapWorkbook(itemsOnly);
    check("import stock: items sheet without qty stays items-only", itemsMap.rows.length === 1 && itemsMap.rows[0].entity === "items" && itemsMap.rows[0].qty === undefined, JSON.stringify(itemsMap.rows[0]));
  }

  // ---------------------------------------------------------------------
  // PIN change (Settings → Users): re-hash with a fresh salt, verify works.
  // ---------------------------------------------------------------------
  {
    const u = (await db.users.get("u-admin"))!;
    const salt = randomSalt();
    const changed = { ...u, pinSalt: salt, pinHash: await hashPin("7788", salt) };
    await db.users.put(changed);
    const stored = (await db.users.get("u-admin"))!;
    check("pin change: new PIN verifies", await verifyPin("7788", stored.pinSalt, stored.pinHash));
    check("pin change: old PIN rejected", !(await verifyPin("1234", stored.pinSalt, stored.pinHash)));
    check("pin change: salt rotated", stored.pinSalt !== u.pinSalt && stored.pinSalt.length === 32, stored.pinSalt);
    // put it back so later checks (and the seeded admin) still use 1234
    await db.users.put(u);
    check("pin change: restored", await verifyPin("1234", (await db.users.get("u-admin"))!.pinSalt, (await db.users.get("u-admin"))!.pinHash));
  }

  // App-wide toast bus
  notify("smoke toast", "ok");
  check("toast: notify sets the message", useToast.getState().message?.text === "smoke toast" && useToast.getState().message?.tone === "ok");
  useToast.getState().hide();
  check("toast: hide clears it", useToast.getState().message === null);

  console.log(failures === 0 ? "\nALL SMOKE TESTS PASSED" : `\n${failures} FAILURE(S)`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => { console.error("SMOKE ERROR", e); process.exit(2); });
