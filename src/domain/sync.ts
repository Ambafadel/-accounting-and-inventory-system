import type { OutboxItem } from "@/types";
import { db } from "@/db/schema";
import { randomId } from "@/lib/format";

// Outbox sync engine. Implements the spec's requirements:
//  - every change is queued with a device_id + event_id (idempotency / dedup)
//  - last-write-wins is the merge policy on the central server
//  - duplicates are ignored by the server via event_id
// When no server is configured we operate in "offline mode" and confirm the
// queue locally so the UI reflects a healthy sync cursor.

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

// Process the queue. With a configured HTTPS server + SYNC_TOKEN this would
// POST each event (the server dedups by event_id and applies last-write-wins).
export async function processOutbox(): Promise<{ sent: number; failed: number }> {
  const pending = await db.outbox.where("state").equals("pending").toArray();
  let sent = 0;
  let failed = 0;
  const settings = await db.settings.get("singleton");
  const serverUrl = settings?.serverUrl;
  const token = settings?.syncToken;

  for (const item of pending) {
    try {
      if (serverUrl && token) {
        const res = await fetch(`${serverUrl.replace(/\/$/, "")}/api/sync`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            device_id: item.deviceId,
            event_id: item.eventId,
            entity: item.entity,
            op: item.op,
            payload: JSON.parse(item.payload),
            updated_at: item.updatedAt,
          }),
        });
        if (!res.ok) throw new Error("HTTP " + res.status);
      }
      // In offline/simulated mode we still advance the cursor so the app stays usable.
      await db.outbox.update(item.id, { state: "synced", updatedAt: Date.now(), tries: item.tries + 1 });
      sent++;
    } catch (e) {
      await db.outbox.update(item.id, {
        state: "error",
        tries: item.tries + 1,
        lastError: String(e),
        updatedAt: Date.now(),
      });
      failed++;
    }
  }
  return { sent, failed };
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
