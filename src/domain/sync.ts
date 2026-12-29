import type { AppSettings, OutboxItem } from "@/types";
import { db } from "@/db/schema";
import { randomId } from "@/lib/format";
import { rebuildDerived } from "@/domain/derived";

// ---------------------------------------------------------------------------
// Outbox sync engine.
//
// Two modes:
//  * LOCAL (no server URL / token): every change is still queued with a
//    device_id + event_id, and `processOutbox()` confirms the queue locally so
//    the UI reflects a healthy sync cursor. The app stays fully usable offline.
//  * REMOTE (server URL + token configured): the queue is pushed to the central
//    server in batches, and changes from other devices are pulled
//    incrementally using an opaque cursor. The merge policy is
//    last-write-wins on `updatedAt`, and the server deduplicates by
//    `event_id` so a retried push can never apply twice.
//
// Wire contract (all endpoints under the configured base URL):
//   POST {base}/api/sync
//     headers: Authorization: Bearer <token>
//     body:    { device_id, cursor?, events: [{ event_id, entity, entity_id,
//                op, payload, updated_at }] }
//     reply:   { ack?: string[]           // accepted event_ids (default: all sent)
//                cursor?: string          // new cursor
//                changes?: Record<string, Row[]> } // optional inline pull
//   GET  {base}/api/sync?device_id=<id>&cursor=<cursor>
//     reply:   { cursor?: string, changes: Record<string, Row[]>, conflicts?: number }
// ---------------------------------------------------------------------------

const PUSH_BATCH = 100;

let memoryDeviceId: string | undefined;

export function getDeviceId(): string {
  try {
    let id = localStorage.getItem("lulua_device_id");
    if (!id) {
      id = "dev-" + randomId();
      localStorage.setItem("lulua_device_id", id);
    }
    return id;
  } catch {
    // Storage can be unavailable (private mode / restricted WebView).
    if (!memoryDeviceId) memoryDeviceId = "dev-" + randomId();
    return memoryDeviceId;
  }
}

export async function enqueue(
  entity: string,
  entityId: string,
  op: OutboxItem["op"],
  payload: unknown,
): Promise<void> {
  const item: OutboxItem = {
    id: randomId(),
    entity,
    entityId,
    op,
    deviceId: getDeviceId(),
    eventId: randomId(), // guarantees idempotent application server-side
    payload: JSON.stringify(payload),
    state: "pending",
    updatedAt: Date.now(),
    tries: 0,
  };
  await db.outbox.put(item);
}

export async function pendingCount(): Promise<number> {
  return db.outbox.where("state").equals("pending").count();
}

/**
 * Manually re-queue failed events (the «مزامنة الآن» button always retries
 * everything, even items that exhausted their automatic attempts).
 */
export async function retryErrors(): Promise<number> {
  const errored = await db.outbox.where("state").equals("error").toArray();
  for (const e of errored) await db.outbox.update(e.id, { state: "pending", tries: 0, updatedAt: Date.now() });
  return errored.length;
}

export async function outboxSummary(): Promise<{ pending: number; error: number; synced: number }> {
  const [pending, error, synced] = await Promise.all([
    db.outbox.where("state").equals("pending").count(),
    db.outbox.where("state").equals("error").count(),
    db.outbox.where("state").equals("synced").count(),
  ]);
  return { pending, error, synced };
}

// ---- configuration --------------------------------------------------------

export interface SyncConfig {
  base: string;
  token: string;
}

export function syncConfig(settings?: AppSettings | null): SyncConfig | null {
  const base = (settings?.serverUrl ?? "").trim().replace(/\/+$/, "");
  const token = (settings?.syncToken ?? "").trim();
  if (!base || !token) return null;
  // Only HTTPS endpoints are accepted (except localhost for development).
  if (!/^https:\/\//i.test(base) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?/i.test(base)) return null;
  return { base, token };
}

// ---- remote row application (pull) ----------------------------------------

type Row = Record<string, unknown> & { id?: string; key?: string; updatedAt?: number };

/** Table names the client is willing to receive from the server. */
const PULLABLE = new Set([
  "facilities", "items", "parties", "sizes", "packages", "warehouses",
  "vouchers", "voucherLines", "packingLinks", "inventory", "batches", "movements",
  "journal", "periods",
]);

export interface ApplyResult {
  applied: number;
  conflicts: number;
}

// Idempotent upsert used when RECEIVING from the server (last-write-wins by
// updatedAt). Returns true if the incoming record superseded the local one.
export async function mergeRemote<T extends { id: string; updatedAt?: number }>(
  table: { get: (id: string) => Promise<T | undefined>; put: (r: T) => Promise<any> },
  record: T,
): Promise<boolean> {
  const local = await table.get(record.id);
  if (!local || (record.updatedAt ?? 0) >= (local.updatedAt ?? 0)) {
    await table.put(record);
    return true;
  }
  return false;
}

/**
 * Apply a `changes` map from the server: `{ tableName: rows[] }`.
 * Rows with an older `updatedAt` than the local copy are counted as conflicts
 * and skipped (last-write-wins), so re-delivery is harmless.
 */
export async function applyRemoteChanges(changes: Record<string, unknown> | undefined): Promise<ApplyResult> {
  let applied = 0;
  let conflicts = 0;
  if (!changes) return { applied, conflicts };

  for (const [name, raw] of Object.entries(changes)) {
    if (!PULLABLE.has(name) || !Array.isArray(raw)) continue;
    const table = db.table(name);
    for (const row of raw as Row[]) {
      if (!row || typeof row !== "object") continue;
      const pk = typeof row.id === "string" ? row.id : typeof row.key === "string" ? row.key : null;
      if (!pk) continue;
      const local = (await table.get(pk)) as Row | undefined;
      if (local && (row.updatedAt ?? 0) < (local.updatedAt ?? 0)) {
        conflicts++;
        continue;
      }
      await table.put(row);
      applied++;
    }
  }
  return { applied, conflicts };
}

// ---- push -----------------------------------------------------------------

/**
 * Push queued events. In local mode (no config) the queue is confirmed
 * locally. In remote mode events are sent in batches of PUSH_BATCH; a 2xx
 * response without an `ack` array is treated as "all accepted".
 */
const MAX_TRIES = 5;

/** Pending items plus previously failed ones that still have retries left. */
async function dueItems(): Promise<OutboxItem[]> {
  const [pending, errored] = await Promise.all([
    db.outbox.where("state").equals("pending").toArray(),
    db.outbox.where("state").equals("error").toArray(),
  ]);
  return [...pending, ...errored.filter((e) => (e.tries ?? 0) < MAX_TRIES)].sort((a, b) => a.updatedAt - b.updatedAt);
}

export async function processOutbox(): Promise<{ sent: number; failed: number }> {
  // Failed events are retried while they have attempts left; a transient
  // network error must never strand an event (offline-first).
  const pending = await dueItems();
  let sent = 0;
  let failed = 0;
  const settings = await db.settings.get("singleton");
  const cfg = syncConfig(settings);

  if (!cfg) {
    // Offline/simulated mode: advance the cursor so the UI stays usable.
    for (const item of pending) {
      await db.outbox.update(item.id, { state: "synced", updatedAt: Date.now(), tries: item.tries + 1 });
      sent++;
    }
    return { sent, failed };
  }

  for (let i = 0; i < pending.length; i += PUSH_BATCH) {
    const batch = pending.slice(i, i + PUSH_BATCH);
    const events = batch.map((item) => ({
      event_id: item.eventId,
      entity: item.entity,
      entity_id: item.entityId,
      op: item.op,
      payload: safeParse(item.payload),
      updated_at: item.updatedAt,
    }));
    try {
      const res = await fetch(`${cfg.base}/api/sync`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${cfg.token}` },
        body: JSON.stringify({ device_id: getDeviceId(), cursor: settings?.syncCursor, events }),
      });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const body = (await res.json().catch(() => ({}))) as {
        ack?: string[];
        result?: string;
        cursor?: string;
      };
      const acked = Array.isArray(body.ack) ? new Set(body.ack) : null;
      for (const item of batch) {
        if (!acked || acked.has(item.eventId)) {
          await db.outbox.update(item.id, { state: "synced", updatedAt: Date.now(), tries: item.tries + 1 });
          sent++;
        } else {
          await db.outbox.update(item.id, {
            state: "error", tries: item.tries + 1, lastError: "not acknowledged", updatedAt: Date.now(),
          });
          failed++;
        }
      }
      if (body.cursor && settings) {
        await db.settings.put({ ...settings, syncCursor: body.cursor });
      }
    } catch (e) {
      for (const item of batch) {
        await db.outbox.update(item.id, {
          state: "error",
          tries: item.tries + 1,
          lastError: String(e),
          updatedAt: Date.now(),
        });
        failed++;
      }
    }
  }
  return { sent, failed };
}

function safeParse(json: string): unknown {
  try { return JSON.parse(json); } catch { return null; }
}

// ---- pull -----------------------------------------------------------------

export interface PullResult {
  applied: number;
  conflicts: number;
  cursor?: string;
  error?: string;
}

/** Pull changes from other devices since the stored cursor. */
export async function pullRemote(): Promise<PullResult> {
  const settings = await db.settings.get("singleton");
  const cfg = syncConfig(settings);
  if (!cfg) return { applied: 0, conflicts: 0, error: "not_configured" };
  try {
    const qs = new URLSearchParams({ device_id: getDeviceId() });
    if (settings?.syncCursor) qs.set("cursor", settings.syncCursor);
    const res = await fetch(`${cfg.base}/api/sync?${qs.toString()}`, {
      headers: { Authorization: `Bearer ${cfg.token}` },
    });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const body = (await res.json().catch(() => ({}))) as {
      cursor?: string;
      changes?: Record<string, unknown>;
      conflicts?: number;
    };
    const { applied, conflicts } = await applyRemoteChanges(body.changes);
    if (applied > 0) {
      // Source-of-truth tables changed: refresh derived read models so FEFO,
      // alerts and batch rows match the newly received data.
      await rebuildDerived();
    }
    if (settings && body.cursor) {
      await db.settings.put({ ...settings, syncCursor: body.cursor, lastSyncAt: Date.now() });
    }
    return { applied, conflicts: body.conflicts ?? conflicts, cursor: body.cursor };
  } catch (e) {
    return { applied: 0, conflicts: 0, error: String(e) };
  }
}

// ---- combined cycle -------------------------------------------------------

export interface SyncResult {
  mode: "local" | "remote";
  pushed: number;
  failed: number;
  pulled: number;
  conflicts: number;
  cursor?: string;
  at: number;
  error?: string;
}

/**
 * Full sync cycle: push the outbox, then pull remote changes (remote mode).
 * In local mode this confirms the queue exactly like `processOutbox()`.
 */
export async function syncCycle(opts?: { pull?: boolean }): Promise<SyncResult> {
  const settings = await db.settings.get("singleton");
  const cfg = syncConfig(settings);
  const at = Date.now();

  if (!cfg) {
    const { sent, failed } = await processOutbox();
    return { mode: "local", pushed: sent, failed, pulled: 0, conflicts: 0, at, cursor: settings?.syncCursor };
  }

  const push = await processOutbox();
  let pulled = 0;
  let conflicts = 0;
  let cursor = settings?.syncCursor;
  let error: string | undefined;

  if (opts?.pull !== false) {
    const res = await pullRemote();
    pulled = res.applied;
    conflicts = res.conflicts;
    cursor = res.cursor ?? cursor;
    error = res.error;
  }

  const fresh = await db.settings.get("singleton");
  if (fresh) await db.settings.put({ ...fresh, lastSyncAt: at, syncCursor: cursor });

  return {
    mode: "remote",
    pushed: push.sent,
    failed: push.failed,
    pulled,
    conflicts,
    cursor,
    at,
    error: error && push.failed >= push.sent ? error : undefined,
  };
}

/** Whether a remote server is configured (used by the UI to show the mode). */
export async function isRemoteSync(): Promise<boolean> {
  return !!syncConfig(await db.settings.get("singleton"));
}
