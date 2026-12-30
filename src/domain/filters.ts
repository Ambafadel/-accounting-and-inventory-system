import type { Voucher, VoucherLine } from "@/types";

// ---------------------------------------------------------------------------
// Multi-select filters for the Summary (inventory) and Reports (voucher)
// screens: item (الصنف), size (الحجم), package (العبوة).
//
// Semantics: values inside ONE field are OR-ed (multi-select), and the three
// fields are AND-ed together. An empty list means «no constraint» for that
// field, so an empty FilterSet matches everything.
// ---------------------------------------------------------------------------

export interface FilterSet {
  items: string[];
  sizes: string[];
  packages: string[];
}

export const emptyFilter = (): FilterSet => ({ items: [], sizes: [], packages: [] });

/** Number of individual values selected (shown as a badge on the filter bar). */
export function filterValueCount(f: FilterSet): number {
  return f.items.length + f.sizes.length + f.packages.length;
}

export function isFilterActive(f: FilterSet): boolean {
  return filterValueCount(f) > 0;
}

/** True when a row (inventory row, voucher line) passes the filter. */
export function rowMatches(
  f: FilterSet,
  row: { itemId: string; size?: string; packageType?: string },
): boolean {
  if (f.items.length > 0 && !f.items.includes(row.itemId)) return false;
  if (f.sizes.length > 0 && !f.sizes.includes(row.size ?? "")) return false;
  if (f.packages.length > 0 && !f.packages.includes(row.packageType ?? "")) return false;
  return true;
}

export function filterInventory<T extends { itemId: string; size: string; packageType: string }>(
  rows: T[],
  f: FilterSet,
): T[] {
  if (!isFilterActive(f)) return rows;
  return rows.filter((r) => rowMatches(f, r));
}

export interface VoucherFilterResult {
  vouchers: Voucher[];
  /** Quantity of the *matching* lines per voucher (full qty when no filter). */
  qtyByVoucher: Record<string, number>;
  /** Matching lines grouped by voucher. */
  linesByVoucher: Record<string, VoucherLine[]>;
  /** Total of lines excluded by the filter (for the "filtered" hint). */
  excludedQty: number;
}

/**
 * Filter vouchers by their lines. A voucher is kept when at least one of its
 * lines matches; the per-voucher quantity is then the sum of the matching
 * lines only, so KPIs and exports reflect exactly what was selected.
 */
export function filterVouchers(
  vouchers: Voucher[],
  linesByVoucher: Record<string, VoucherLine[]>,
  qtyByVoucher: Record<string, number>,
  f: FilterSet,
): VoucherFilterResult {
  if (!isFilterActive(f)) {
    const lines: Record<string, VoucherLine[]> = {};
    const qty: Record<string, number> = {};
    for (const v of vouchers) {
      lines[v.id] = linesByVoucher[v.id] ?? [];
      qty[v.id] = qtyByVoucher[v.id] ?? 0;
    }
    return { vouchers, qtyByVoucher: qty, linesByVoucher: lines, excludedQty: 0 };
  }
  const outVouchers: Voucher[] = [];
  const outQty: Record<string, number> = {};
  const outLines: Record<string, VoucherLine[]> = {};
  let excludedQty = 0;
  for (const v of vouchers) {
    const vLines = linesByVoucher[v.id] ?? [];
    const matched = vLines.filter((l) => rowMatches(f, l));
    if (matched.length === 0) {
      excludedQty += qtyByVoucher[v.id] ?? 0;
      continue;
    }
    outVouchers.push(v);
    outLines[v.id] = matched;
    outQty[v.id] = matched.reduce((s, l) => s + l.qty, 0);
    excludedQty += (qtyByVoucher[v.id] ?? 0) - outQty[v.id];
  }
  return { vouchers: outVouchers, qtyByVoucher: outQty, linesByVoucher: outLines, excludedQty };
}

/** Distinct values of a field across rows, sorted (locale-aware, stable). */
export function distinctValues<T>(rows: T[], pick: (row: T) => string | undefined | null): string[] {
  const set = new Set<string>();
  for (const r of rows) {
    const v = pick(r);
    if (v) set.add(v);
  }
  return [...set].sort((a, b) => a.localeCompare(b, "ar"));
}

/** Toggle one value in a multi-select list (returns a new array). */
export function toggleValue(list: string[], value: string): string[] {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}
