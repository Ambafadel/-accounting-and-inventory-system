// Core domain types for «لؤلؤة المهرة».
// Mirrors the offline-first data model: vouchers are separated from voucher_lines,
// and packing vouchers link to up to 5 receipt vouchers via packing_receipt_links.

export type Locale = "ar" | "en";
export type ThemeMode = "dark" | "light";

export type Role = "admin" | "store_manager" | "accountant" | "data_entry" | "auditor";

export type DocStatus = "draft" | "posted" | "cancelled";

export type VoucherType = "receipt" | "packing" | "disbursement";

/** Raw = received stock as booked by a receipt; packed = output of a packing voucher. */
export type Stage = "raw" | "packed";

export type QualityStatus =
  | "pending"
  | "passed"
  | "rejected"
  | "on_hold"
  | "reserved";

export type DisbursementType = "fresh" | "frozen" | "sample" | "transfer" | "return";

export interface Facility {
  id: string;
  name: string;
  country: string; // e.g. اليمن
  governorate: string; // المهرة
  district: string; // سيحوت
  phone: string;
  operationDate: string; // ISO date the system went live
  /** Short monogram / fallback text used when no logo image is uploaded. */
  logoText?: string;
  /** Short description shown on the dashboard under the facility name. */
  description?: string;
  /** Uploaded logo, downscaled and stored locally as a data URL (works offline). */
  logoDataUrl?: string;
  /** Last modification time — used by the sync engine's last-write-wins merge. */
  updatedAt?: number;
}

export interface User {
  id: string;
  username: string;
  displayName: string;
  role: Role;
  pinSalt: string; // stored separately from the hash
  pinHash: string; // SHA-256(pin + salt)
  locale: Locale;
  active: boolean;
  createdAt: number;
}

export interface Party {
  id: string;
  kind: "supplier" | "customer";
  name: string;
  phone?: string;
  taxNo?: string;
  balance: number; // running balance (credit/debit simplified)
  createdAt: number;
}

export interface Item {
  id: string;
  code: string; // SKU
  name: string;
  barcode?: string;
  defaultSize?: string;
  defaultPackage?: string;
  unit: string; // kg / piece
  createdAt: number;
}

export interface SizeOption {
  id: string;
  label: string; // e.g. "L", "متوسط"
}

export interface PackageOption {
  id: string;
  label: string; // e.g. "صندوق", "كارتون"
}

export interface Warehouse {
  id: string;
  name: string;
  location: string; // sub-location within warehouse
}

export interface Voucher {
  id: string;
  type: VoucherType;
  number: string; // human voucher number
  date: string; // ISO date
  status: DocStatus;
  partyId?: string; // supplier for receipt, customer for disbursement
  source?: string; // ship / fresh / etc.
  warehouseId?: string;
  location?: string;
  batchNo?: string; // lot
  qualityStatus?: QualityStatus;
  taxPct?: number;
  invoiceNo?: string; // supplier/customer invoice
  notes?: string;
  createdBy: string; // user id
  createdAt: number;
  updatedAt: number;
  // packing-specific totals
  lossQty?: number;
  packingCost?: number;
  laborCost?: number;
  transportCost?: number;
  outBatchNo?: string;
  // disbursement-specific
  disbursementType?: DisbursementType;
  unitSalePrice?: number;
  /** Fingerprint of an Excel import that created this voucher (idempotency). */
  importKey?: string;
}

export interface VoucherLine {
  id: string;
  voucherId: string;
  itemId: string;
  size: string;
  packageType: string;
  qty: number; // kg
  unitCost?: number;
  extraUnitCost?: number;
  unitSalePrice?: number;
  taxPct?: number;
  notes?: string;
  // For receipt lines: the resulting batch/lot that stock is booked into.
  batchNo?: string;
  qualityStatus?: QualityStatus;
}

export interface PackingReceiptLink {
  id: string;
  packingVoucherId: string;
  receiptVoucherId: string;
  receiptLineId?: string;
  qty: number; // kg drawn from this receipt (FIFO)
  /** Raw inventory key of the source receipt line (الربط عن طريق المفتاح). */
  key?: string;
}

export interface InventoryBalance {
  // Composite key as required by spec: item + size + package + warehouse + location + batch/lot
  key: string; // computed via inventoryKey()
  itemId: string;
  size: string;
  packageType: string;
  warehouseId: string;
  location: string;
  batchNo: string;
  stage: Stage; // raw (unpacked) vs packed stock
  qty: number; // current on-hand (kg) — can go negative only via exceptions
  avgCost: number; // weighted average cost
  qualityStatus: QualityStatus;
  updatedAt: number;
}

export interface Batch {
  id: string;
  batchNo: string;
  itemId: string;
  size: string;
  packageType: string;
  warehouseId: string;
  location: string;
  stage?: Stage; // raw vs packed (set for derived batch rows)
  receivedQty: number;
  remainingQty: number;
  expiryDate?: string; // for FEFO
  receivedAt: number;
  temperature?: number; // last recorded temp
  qualityStatus: QualityStatus;
}

export interface StockMovement {
  id: string;
  voucherId?: string;
  type: VoucherType | "adjustment" | "count";
  itemId: string;
  size: string;
  packageType: string;
  warehouseId: string;
  location: string;
  batchNo: string;
  delta: number; // +in / -out
  balanceAfter: number;
  at: number;
  note?: string;
}

// Accounting
export interface JournalEntry {
  id: string;
  number: string;
  date: string;
  description: string;
  status: "draft" | "posted";
  periodId: string;
  lines: JournalLine[];
  createdBy: string;
  createdAt: number;
}

export interface JournalLine {
  id: string;
  account: string; // e.g. "cash", "inventory", "accounts_receivable"
  label: string;
  debit: number;
  credit: number;
}

export interface AccountingPeriod {
  id: string;
  label: string; // e.g. "2026-12"
  closed: boolean;
  closedAt?: number;
  closedBy?: string;
  reopenReason?: string;
}

// Outbox / sync
export type SyncState = "pending" | "synced" | "error";

export interface OutboxItem {
  id: string;
  entity: string; // table name
  entityId: string;
  op: "upsert" | "delete";
  deviceId: string;
  eventId: string; // uuid ensures idempotency on server
  payload: string; // JSON
  state: SyncState;
  updatedAt: number;
  tries: number;
  lastError?: string;
}

export interface AuditLog {
  id: string;
  at: number;
  userId: string;
  action: string;
  entity: string;
  entityId: string;
  detail?: string;
}

export interface AppSettings {
  id: "singleton";
  locale: Locale;
  theme: ThemeMode;
  facilityId: string;
  deviceId: string;
  serverUrl?: string;
  syncToken?: string; // stored encrypted-at-rest (here: masked in memory)
  autoBackup: boolean;
  /** Opaque cursor returned by the central server for incremental pulls. */
  syncCursor?: string;
  /** Timestamp (ms) of the last successful push/pull cycle. */
  lastSyncAt?: number;
}

export interface AlertItem {
  id: string;
  kind: "expiry_near" | "expired" | "temperature" | "negative" | "reserved" | "unposted" | "low_stock";
  severity: "info" | "warning" | "critical";
  title: string;
  detail?: string;
  at: number;
}
