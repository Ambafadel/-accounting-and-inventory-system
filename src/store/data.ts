import { create } from "zustand";
import { db } from "@/db/schema";
import type {
  AlertItem, Batch, Item, InventoryBalance, Party, Voucher, VoucherLine, Warehouse,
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
    const [vouchers, lines, inventory, items, parties, warehouses, sizes, packages, batches, alerts] = await Promise.all([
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
    set({
      ready: true, vouchers, lines, inventory, items, parties, warehouses, sizes, packages, batches, alerts,
      linesByVoucher, qtyByVoucher,
    });
  },
}));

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
