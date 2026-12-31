import { create } from "zustand";
import { db } from "@/db/schema";
import type {
  AlertItem, Batch, Facility, Item, InventoryBalance, Party, Voucher, VoucherLine, Warehouse,
  SizeOption, PackageOption,
} from "@/types";

// ---------------------------------------------------------------------------
// Shared in-memory read cache.
//
// Why: every screen used to call `db.inventory.toArray()` / `db.vouchers
// .toArray()` on mount. With a few hundred vouchers that is fine; after a
// season of daily entries (tens of thousands of lines) it becomes a
// multi-second main-thread stall on every navigation, and every keystroke in
// a search box re-renders huge arrays.
//
// So we load the hot collections ONCE into a zustand store, then apply small
// incremental patches when vouchers are posted (see `patchFromVoucher`).
// Screens read from the store; nothing re-queries IndexedDB per navigation.
// ---------------------------------------------------------------------------

export interface DataState {
  ready: boolean;
  /** Branding block shown on the home screen + top bar (name, description, logo). */
  facility: Facility | null;
  /** Duration of the last full cache load in ms (shown in the perf panel). */
  loadMs: number;
  vouchers: Voucher[];
  lines: VoucherLine[];
  inventory: InventoryBalance[];
  items: Item[];
  parties: Party[];
  warehouses: Warehouse[];
  sizes: SizeOption[];
  packages: PackageOption[];
  batches: Batch[];
  alerts: AlertItem[];
  /** Lines grouped by voucher id — avoids O(n) filters in list rendering. */
  linesByVoucher: Record<string, VoucherLine[]>;
  /** Quantity total per voucher — precomputed, used by dashboards/tables. */
  qtyByVoucher: Record<string, number>;
  load: () => Promise<void>;
}

const indexLines = (lines: VoucherLine[]) => {
  const byVoucher: Record<string, VoucherLine[]> = {};
  const qty: Record<string, number> = {};
  for (const l of lines) {
    (byVoucher[l.voucherId] ??= []).push(l);
    qty[l.voucherId] = (qty[l.voucherId] ?? 0) + l.qty;
  }
  return { linesByVoucher: byVoucher, qtyByVoucher: qty };
};

export const useData = create<DataState>((set) => ({
  ready: false,
  facility: null,
  loadMs: 0,
  vouchers: [],
  lines: [],
  inventory: [],
  items: [],
  parties: [],
  warehouses: [],
  sizes: [],
  packages: [],
  batches: [],
  alerts: [],
  linesByVoucher: {},
  qtyByVoucher: {},

  load: async () => {
    const startedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
    const [facilityRows, vouchers, lines, inventory, items, parties, warehouses, sizes, packages, batches, alerts] = await Promise.all([
      db.facilities.toArray(),
      db.vouchers.toArray(),
      db.voucherLines.toArray(),
      db.inventory.toArray(),
      db.items.toArray(),
      db.parties.toArray(),
      db.warehouses.toArray(),
      db.sizes.toArray(),
      db.packages.toArray(),
      db.batches.toArray(),
      db.alerts.toArray(),
    ]);
    const { linesByVoucher, qtyByVoucher } = indexLines(lines);
    const endedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
    set({
      ready: true, facility: facilityRows[0] ?? null, loadMs: Math.round(endedAt - startedAt),
      vouchers, lines, inventory, items, parties, warehouses,
      sizes, packages, batches, alerts, linesByVoucher, qtyByVoucher,
    });
  },
}));

/**
 * Push a just-saved facility into the cache. Settings calls this after saving so
 * the home screen / top bar re-brand instantly without a page reload.
 */
export function setFacility(facility: Facility | null): void {
  useData.setState({ facility });
}

/** Re-read the facility row (e.g. after an import/restore). */
export async function refreshFacility(): Promise<Facility | null> {
  const rows = await db.facilities.toArray();
  const facility = rows[0] ?? null;
  useData.setState({ facility });
  return facility;
}

/** Re-read reference data (items / parties / lists) after an Excel import. */
export async function refreshReference(): Promise<void> {
  const [items, parties, sizes, packages, warehouses] = await Promise.all([
    db.items.toArray(),
    db.parties.toArray(),
    db.sizes.toArray(),
    db.packages.toArray(),
    db.warehouses.toArray(),
  ]);
  useData.setState({ items, parties, sizes, packages, warehouses });
}

/** Reload only what changed after a voucher post / count approval. */
export async function refreshHot(): Promise<void> {
  const [vouchers, lines, inventory, batches, alerts] = await Promise.all([
    db.vouchers.toArray(),
    db.voucherLines.toArray(),
    db.inventory.toArray(),
    db.batches.toArray(),
    db.alerts.toArray(),
  ]);
  const { linesByVoucher, qtyByVoucher } = indexLines(lines);
  useData.setState({ vouchers, lines, inventory, batches, alerts, linesByVoucher, qtyByVoucher });
}

export function useVouchers() { return useData((s) => s.vouchers); }
export function useInventory() { return useData((s) => s.inventory); }
export function useItems() { return useData((s) => s.items); }

/** O(1) lookup helpers backed by the cached snapshot. */
export const itemNameMap = (items: Item[]) => {
  const m = new Map<string, string>();
  for (const i of items) m.set(i.id, i.name);
  return m;
};
