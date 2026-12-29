import type { InventoryBalance, Stage } from "@/types";

// The spec mandates a composite stock key so the ledger can support weighted
// average, FEFO, negative-batch detection and valuation reconciliation:
//   item + size + package + warehouse + location + batch/lot (+ stage)
// `stage` separates raw (received, unpacked) stock from packed stock so the
// two never collide even when a packing batch reuses the receipt batch name.
const SEP = "\u0000";

export function inventoryKey(p: {
  itemId: string;
  size: string;
  packageType: string;
  warehouseId: string;
  location: string;
  batchNo: string;
  stage?: Stage;
}): string {
  return [p.itemId, p.size, p.packageType, p.warehouseId, p.location, p.batchNo, p.stage ?? "raw"]
    .map((s) => (s ?? "").toString().trim())
    .join(SEP);
}

export function parseKey(key: string): Omit<InventoryBalance, "qty" | "avgCost" | "qualityStatus" | "updatedAt"> {
  const parts = key.split(SEP);
  const [itemId, size, packageType, warehouseId, location, batchNo, stage] = parts;
  return {
    key,
    itemId,
    size,
    packageType,
    warehouseId,
    location,
    batchNo,
    stage: (stage as Stage) || "raw",
  };
}
