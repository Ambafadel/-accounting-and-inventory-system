import type { AlertItem, Batch, InventoryBalance, Voucher } from "@/types";
import { db } from "@/db/schema";
import { uid } from "@/lib/format";
import { enqueue } from "./sync";
import { rebuildDerived } from "./derived";
import { refreshHot } from "@/store/data";

// ---------------------------------------------------------------------------
// «فتح التنبيه لتعديله أو تصحيحه».
//
// Alerts are *derived* (see derived.ts): they are rebuilt from inventory,
// batches and vouchers. So "opening an alert to correct it" means resolving the
// alert id back to its source record, editing that record, and rebuilding the
// derived read models. The id encodes the source:
//
//   al-neg-<inventoryKey>   negative stock      → inventory row
//   al-res-<inventoryKey>   reserved quantity   → inventory row
//   al-expn-<batchId>       expiry approaching  → batch row
//   al-exp-<batchId>        expired             → batch row
//   al-tmp-<batchId>        freezer temperature → batch row
//   al-unp-<voucherId>      unposted draft      → voucher (open it in Entry)
// ---------------------------------------------------------------------------

export type AlertKind = AlertItem["kind"];

export interface AlertTarget {
  kind: AlertKind;
  inventoryKey?: string;
  batchId?: string;
  voucherId?: string;
}

/** Decode which source record an alert points at. */
export function parseAlertId(id: string, kind?: AlertKind): AlertTarget | null {
  if (id.startsWith("al-expn-")) return { kind: "expiry_near", batchId: id.slice("al-expn-".length) };
  if (id.startsWith("al-exp-")) return { kind: "expired", batchId: id.slice("al-exp-".length) };
  if (id.startsWith("al-tmp-")) return { kind: "temperature", batchId: id.slice("al-tmp-".length) };
  if (id.startsWith("al-neg-")) return { kind: "negative", inventoryKey: id.slice("al-neg-".length) };
  if (id.startsWith("al-res-")) return { kind: "reserved", inventoryKey: id.slice("al-res-".length) };
  if (id.startsWith("al-unp-")) return { kind: "unposted", voucherId: id.slice("al-unp-".length) };
  return kind ? { kind } : null;
}

export interface AlertContext {
  target: AlertTarget | null;
  inventory?: InventoryBalance;
  batches: Batch[];
  voucher?: Voucher;
  itemName?: string;
}

/** Load the records an alert refers to (for the correction dialog). */
export async function loadAlertContext(alert: AlertItem): Promise<AlertContext> {
  const target = parseAlertId(alert.id, alert.kind);
  const ctx: AlertContext = { target, batches: [] };
  if (!target) return ctx;

  let itemId: string | undefined;
  if (target.inventoryKey) {
    ctx.inventory = await db.inventory.get(target.inventoryKey);
    itemId = ctx.inventory?.itemId;
  } else if (target.batchId) {
    const batch = await db.batches.get(target.batchId);
    if (batch) {
      // Expiry / temperature are shared per (item, batch) across stages and
      // warehouses, so the dialog shows every row carrying that pair.
      ctx.batches = await db.batches.filter((b) => b.itemId === batch.itemId && b.batchNo === batch.batchNo).toArray();
      itemId = batch.itemId;
    }
  } else if (target.voucherId) {
    ctx.voucher = await db.vouchers.get(target.voucherId);
  }
  if (itemId) ctx.itemName = (await db.items.get(itemId))?.name ?? itemId;
  return ctx;
}

export interface AlertFixInput {
  /** negative → the correct on-hand quantity (kg). */
  qty?: number;
  /** expired / expiry_near → the new expiry date (YYYY-MM-DD). */
  expiryDate?: string;
  /** temperature → the new (target) temperature. */
  temperature?: number;
}

export interface AlertFixResult {
  ok: boolean;
  /** Why the fix did not apply. */
  reason?: "target" | "invalid" | "not_fixable";
  /** True when the alert is still raised after the rebuild (value still out of bounds). */
  remaining?: boolean;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Apply a correction to the alert's source record, rebuild the derived read
 * models and report whether the alert cleared.
 */
export async function applyAlertFix(
  alert: AlertItem,
  input: AlertFixInput,
  userId: string,
): Promise<AlertFixResult> {
  const target = parseAlertId(alert.id, alert.kind);
  if (!target) return { ok: false, reason: "not_fixable" };

  const now = Date.now();
  if (target.kind === "unposted") return { ok: false, reason: "not_fixable" };

  // ---- inventory-backed alerts: negative stock & reserved quantity ----------
  if (target.inventoryKey) {
    const row = await db.inventory.get(target.inventoryKey);
    if (!row) return { ok: false, reason: "target" };

    if (target.kind === "negative") {
      const next = Number(input.qty);
      if (!Number.isFinite(next) || next < 0) return { ok: false, reason: "invalid" };
      const delta = next - row.qty;
      const updated: InventoryBalance = { ...row, qty: next, updatedAt: now };
      await db.transaction("rw", db.inventory, db.movements, db.outbox, db.audit, async () => {
        await db.inventory.put(updated);
        const mv = {
          id: uid("mv-"),
          voucherId: "ALERT",
          type: "count" as const,
          itemId: row.itemId,
          size: row.size,
          packageType: row.packageType,
          warehouseId: row.warehouseId,
          location: row.location,
          batchNo: row.batchNo,
          delta,
          balanceAfter: next,
          at: now,
          note: "alert fix: negative stock",
        };
        await db.movements.add(mv);
        await enqueue("stock_movements", mv.id, "upsert", mv);
        await enqueue("inventory", row.key, "upsert", updated);
        await db.audit.put({
          id: uid("au-"), at: now, userId, action: "fix_alert", entity: "inventory",
          entityId: row.key, detail: `negative stock corrected ${row.qty} → ${next}`,
        });
      });
    } else if (target.kind === "reserved") {
      const updated: InventoryBalance = { ...row, qualityStatus: "passed", updatedAt: now };
      await db.transaction("rw", db.inventory, db.outbox, db.audit, async () => {
        await db.inventory.put(updated);
        await enqueue("inventory", row.key, "upsert", updated);
        await db.audit.put({
          id: uid("au-"), at: now, userId, action: "fix_alert", entity: "inventory",
          entityId: row.key, detail: `reservation released (${row.qty} kg)`,
        });
      });
    } else {
      return { ok: false, reason: "not_fixable" };
    }

    await rebuildDerived();
    await refreshHot();
    return { ok: true, remaining: !!(await db.alerts.get(alert.id)) };
  }

  // ---- batch-backed alerts: expiry & temperature ---------------------------
  if (target.batchId) {
    const batch = await db.batches.get(target.batchId);
    if (!batch) return { ok: false, reason: "target" };
    // The derived batch rows share expiry/temperature per (item, batch), so
    // update every row with the same pair — otherwise rebuildDerived would
    // re-merge the old value back from a sibling row.
    const siblings = await db.batches.filter((b) => b.itemId === batch.itemId && b.batchNo === batch.batchNo).toArray();
    const targets = siblings.length > 0 ? siblings : [batch];

    const patch: Partial<Batch> = {};
    if (target.kind === "expired" || target.kind === "expiry_near") {
      const next = (input.expiryDate ?? "").trim();
      if (!ISO_DATE.test(next)) return { ok: false, reason: "invalid" };
      patch.expiryDate = next;
    } else if (target.kind === "temperature") {
      const next = Number(input.temperature);
      if (!Number.isFinite(next)) return { ok: false, reason: "invalid" };
      patch.temperature = next;
    } else {
      return { ok: false, reason: "not_fixable" };
    }

    await db.transaction("rw", db.batches, db.outbox, db.audit, async () => {
      for (const b of targets) {
        const updated = { ...b, ...patch };
        await db.batches.put(updated);
        await enqueue("batches", b.id, "upsert", updated);
      }
      await db.audit.put({
        id: uid("au-"), at: now, userId, action: "fix_alert", entity: "batches",
        entityId: batch.id, detail: `alert fix (${target.kind}): ${JSON.stringify(patch)}`,
      });
    });

    await rebuildDerived();
    await refreshHot();
    return { ok: true, remaining: !!(await db.alerts.get(alert.id)) };
  }

  return { ok: false, reason: "not_fixable" };
}
