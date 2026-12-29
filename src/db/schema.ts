import Dexie, { type Table } from "dexie";
import type {
  AccountingPeriod,
  AlertItem,
  AppSettings,
  AuditLog,
  Batch,
  Facility,
  InventoryBalance,
  Item,
  JournalEntry,
  OutboxItem,
  PackingReceiptLink,
  Party,
  SizeOption,
  PackageOption,
  StockMovement,
  User,
  Voucher,
  VoucherLine,
  Warehouse,
} from "@/types";

// Offline-first local database. Everything the app needs is available without a
// network connection; a background Outbox replicates changes to a central server.
export class LuluaDB extends Dexie {
  facilities!: Table<Facility, string>;
  users!: Table<User, string>;
  parties!: Table<Party, string>;
  items!: Table<Item, string>;
  sizes!: Table<SizeOption, string>;
  packages!: Table<PackageOption, string>;
  warehouses!: Table<Warehouse, string>;
  vouchers!: Table<Voucher, string>;
  voucherLines!: Table<VoucherLine, string>;
  packingLinks!: Table<PackingReceiptLink, string>;
  inventory!: Table<InventoryBalance, string>;
  batches!: Table<Batch, string>;
  movements!: Table<StockMovement, string>;
  journal!: Table<JournalEntry, string>;
  periods!: Table<AccountingPeriod, string>;
  outbox!: Table<OutboxItem, string>;
  audit!: Table<AuditLog, string>;
  alerts!: Table<AlertItem, string>;
  settings!: Table<AppSettings, string>;

  constructor() {
    super("lulua-almahrah");
    this.version(1).stores({
      facilities: "id",
      users: "id, username, role",
      parties: "id, kind, name",
      items: "id, code, barcode, name",
      sizes: "id, label",
      packages: "id, label",
      warehouses: "id, name",
      vouchers: "id, type, status, number, date, createdAt, partyId",
      voucherLines: "id, voucherId, itemId, batchNo",
      packingLinks: "id, packingVoucherId, receiptVoucherId",
      inventory: "key, itemId, warehouseId, batchNo, size, packageType",
      batches: "id, batchNo, itemId, qualityStatus, expiryDate",
      movements: "id, voucherId, itemId, batchNo, at",
      journal: "id, status, periodId, date",
      periods: "id, label, closed",
      outbox: "id, entity, entityId, state, updatedAt",
      audit: "id, userId, entity, at",
      alerts: "id, kind, severity, at",
      settings: "id",
    });
  }
}

export const db = new LuluaDB();
