// Excel → app data.
//
// The reference workbook (exported by «تصدير Excel» in Settings → Reference
// data) has four sheets — Items / Suppliers / Customers / Barcodes — with
// Latin headers. Real users, though, hand over anything: an Arabic sheet
// named «الأصناف», a single-sheet export from another program, numbers
// already typed as ٢٣, columns in a different order, or the header row not on
// row 1. So the importer is deliberately forgiving:
//
//   * every sheet is detected by its *content* (header aliases, Arabic and
//     Latin), never by its name alone;
//   * headers are matched case/space-insensitively against alias lists
//     (e.g. 「كود」「الكود」「رمز الصنف」「code」「SKU」) and Arabic-Indic digits
//     are normalised;
//   * rows are merged with existing rows by `code` (upsert) — re-importing the
//     same file never duplicates items, and an existing item keeps its id so
//     vouchers/inventory keep pointing at it;
//   * every imported item gets a stable id and a sensible unit.
//
// `mapWorkbook` is pure (no IndexedDB) so it can be unit-tested; only
// `applyImport` touches the database.

import * as XLSX from "xlsx";
import type { Item, Party } from "@/types";
import { randomId } from "@/lib/format";
import { db } from "@/db/schema";

export type ImportEntity = "items" | "suppliers" | "customers";

export interface ImportRow {
  entity: ImportEntity;
  /** Supplier/customer rows carry their party kind (drives the table). */
  partyKind?: "supplier" | "customer";
  /** Human label for the sheet + row (shown in the import report). */
  source: string;
  code?: string;
  name?: string;
  barcode?: string;
  phone?: string;
  taxNo?: string;
  size?: string;
  packageType?: string;
  unit?: string;
}

export interface ImportMapping {
  rows: ImportRow[];
  /** Sheet names in the workbook (in the order they were read). */
  sheets: string[];
  /** Sheets with a recognisable header row but no valid data rows. */
  skippedSheets: string[];
  /** Non-empty rows that could not be turned into an item/party. */
  unmappedRows: number;
}

export interface ImportApplyResult {
  itemsAdded: number;
  itemsUpdated: number;
  itemsSkipped: number;
  suppliersAdded: number;
  suppliersUpdated: number;
  customersAdded: number;
  customersUpdated: number;
  partiesSkipped: number;
  /** Rows that could not be mapped at all (no name / no code). */
  skipped: number;
  byEntity: Record<ImportEntity, { added: number; updated: number; skipped: number }>;
}

// ---------------------------------------------------------------------------
// Text normalisation + header aliases.
// ---------------------------------------------------------------------------

/** Case/diacritic/space-insensitive form used to match headers. */
const norm = (s: unknown): string =>
  String(s ?? "")
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "") // harakat + tatweel
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660)) // Arabic-Indic digits
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06F0)) // Persian digits
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

const compact = (s: unknown): string => norm(s).replace(/\s+/g, "");

// Keys are canonical field names; values are all spellings users write.
// Everything is compacted below, so spaces/case do not matter.
const ALIASES: Record<string, string[]> = {
  code: ["code", "itemcode", "skucode", "sku", "id", "رمز", "كود", "رمزالصنف", "كودالصنف", "رمزالماده", "كودالماده", "الرمز", "الكود", "رقمالصنف", "رمزالمنتج", "كودالمنتج"],
  name: ["name", "itemname", "item", "product", "productname", "description", "desc", "اسم", "الاسم", "اسمالصنف", "اسمالماده", "الصنف", "الماده", "المنتج", "الوصف", "بيان", "البيان"],
  barcode: ["barcode", "باركود", "الباركود", "باركودالصنف", "رمزQR", "ean", "ean13", "gtin", "upc"],
  phone: ["phone", "mobile", "tel", "telephone", "whatsapp", "هاتف", "الهاتف", "جوال", "الجوال", "موبايل", "رقمالهاتف", "تلفون", "التلفون", "اتصال"],
  taxNo: ["taxno", "tax", "taxnumber", "vat", "vatno", "tin", "الرقمالضريبي", "رقمضريبي", "ضريبي", "الضريبه", "الرقمالوطني"],
  size: ["size", "sizeoption", "الحجم", "حجم", "المقاس", "مقاس"],
  packageType: ["package", "packagetype", "pack", "packing", "carton", "العبوه", "عبوه", "التغليف", "نوعالعبوه", "نوعالتغليف"],
  unit: ["unit", "uom", "الوحده", "وحده", "وحدهالقياس", "الكيلو", "كيلو"],
  kind: ["kind", "type", "النوع", "نوع", "التصنيف", "تصنيف"],
  customerName: ["customername", "customer", "العميل", "اسمالعميل", "اسمالزبون", "زبون", "الزبون", "المشتري"],
  customerCode: ["customercode", "كودالعميل", "رمزالعميل", "رقمالعميل"],
  supplierName: ["suppliername", "supplier", "vendor", "المورد", "اسمال مورد", "الموردون", "البائع"],
  supplierCode: ["suppliercode", "كودالمورد", "رمزالمورد", "رقمالمورد"],
  itemName: ["itemname", "productname", "اسمالمنتج"],
  itemCode: ["itemcode", "skucode", "كودالصنف", "رمزالصنف"],
};

const ALIAS_SETS: Record<string, Set<string>> = Object.fromEntries(
  Object.entries(ALIASES).map(([k, list]) => [k, new Set(list.map(compact))]),
);

const matches = (value: unknown, field: string): boolean => {
  const c = compact(value);
  return c.length > 0 && (ALIAS_SETS[field]?.has(c) ?? false);
};

const has = (value: unknown): boolean => String(value ?? "").trim().length > 0;

/** Header fields that alone make a row a plausible header row. */
const ANCHOR_FIELDS = ["name", "itemName", "customerName", "supplierName", "code", "itemCode"];

// ---------------------------------------------------------------------------
// Sheet → matrix → header guess.
// ---------------------------------------------------------------------------

type Matrix = unknown[][];

function sheetMatrix(ws: XLSX.WorkSheet): Matrix {
  return XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: "", raw: true, blankrows: false });
}

interface HeaderGuess {
  /** Row index of the header in the matrix. */
  headerRow: number;
  /** Canonical field name → column index in that row. */
  columns: Record<string, number>;
}

/** Search the first 10 rows for the one carrying the most known headers. */
function findHeader(matrix: Matrix): HeaderGuess | null {
  let best: HeaderGuess | null = null;
  let bestScore = 0;
  const limit = Math.min(10, matrix.length);
  for (let r = 0; r < limit; r++) {
    const row = matrix[r] ?? [];
    const columns: Record<string, number> = {};
    const usedCols = new Set<number>();
    for (const field of Object.keys(ALIASES)) {
      const idx = row.findIndex((cellValue, i) => !usedCols.has(i) && matches(cellValue, field));
      if (idx >= 0) { columns[field] = idx; usedCols.add(idx); }
    }
    const score = Object.keys(columns).length;
    const anchored = ANCHOR_FIELDS.some((f) => f in columns);
    // Require a name/code-ish column so a stray sheet (e.g. a list of numbers)
    // is never mistaken for a data table.
    if (anchored && score > bestScore) {
      best = { headerRow: r, columns };
      bestScore = score;
    }
  }
  return best;
}

const cell = (row: unknown[], idx: number | undefined): string => {
  if (idx === undefined || idx < 0) return "";
  const v = row[idx];
  if (v === null || v === undefined) return "";
  // Numbers (barcodes stored as numeric cells, quantities) become text; the
  // trailing `.0` of a float cell is dropped.
  if (typeof v === "number") return Number.isFinite(v) ? String(v).replace(/\.0+$/, "") : "";
  return String(v).trim();
};

const digits = (s: string): string => norm(s).replace(/[^\d]/g, "");

/** Arabic-Indic / Persian digits → ASCII, everything else untouched. */
const asciiDigits = (s: string): string =>
  s
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06F0));

const UNIT_WORDS: Record<string, string> = {
  kg: "kg", kgs: "kg", كغ: "kg", كجم: "kg", كيلو: "kg", كيلوجرام: "kg", كيلوغرام: "kg",
  g: "g", gram: "g", grams: "g", جرام: "g", جم: "g", غرام: "g",
  ton: "ton", tonne: "ton", طن: "ton", اطنان: "ton",
  piece: "piece", pieces: "piece", pcs: "piece", pc: "piece", حبه: "piece", قطعه: "piece", عدد: "piece", وحده: "piece",
  box: "box", boxes: "box", صندوق: "box", صناديق: "box", كارتون: "box", كرتون: "box", carton: "box", cartons: "box",
  bag: "bag", bags: "bag", كيس: "bag", اكياس: "bag",
};

function unitOf(raw: string): string {
  const u = compact(raw);
  if (!u) return "kg";
  return UNIT_WORDS[u] ?? raw.trim() ?? "kg";
}

const ITEM_SHEET_RE = /items|اصناف|صنف|products|منتجات|lista/;
const SUPPLIER_SHEET_RE = /suppliers|مورد/;
const CUSTOMER_SHEET_RE = /customers|عملاء|عميل|زبون/;

/** Is this sheet a supplier/customer list rather than an item list? */
function partyKindOf(matrix: Matrix, header: HeaderGuess, sheetName: string): "supplier" | "customer" | null {
  const h = header.columns;
  // Explicit columns win: «اسم المورد» / «اسم العميل».
  if (h.customerName !== undefined || h.customerCode !== undefined) return "customer";
  if (h.supplierName !== undefined || h.supplierCode !== undefined) return "supplier";
  const name = norm(sheetName);
  if (ITEM_SHEET_RE.test(name)) return null; // «أصناف الموردين» is still items
  if (SUPPLIER_SHEET_RE.test(name)) return "supplier";
  if (CUSTOMER_SHEET_RE.test(name)) return "customer";
  // A generic list with a «النوع» column: sniff the first data rows.
  if (h.kind !== undefined) {
    for (let r = header.headerRow + 1; r < Math.min(matrix.length, header.headerRow + 6); r++) {
      const k = compact((matrix[r] ?? [])[h.kind]);
      if (/مورد|supplier|vendor/.test(k)) return "supplier";
      if (/عميل|زبون|customer|client/.test(k)) return "customer";
    }
  }
  return null;
}

/** Map one workbook into typed rows. Pure — no IndexedDB access. */
export function mapWorkbook(wb: XLSX.WorkBook): ImportMapping {
  const rows: ImportRow[] = [];
  const skippedSheets: string[] = [];
  let unmappedRows = 0;
  const sheets = [...wb.SheetNames];

  // Items first (the sheet most files contain), then parties, then the rest —
  // within each group the original sheet order is preserved.
  const priority = (name: string): number => {
    const n = norm(name);
    if (ITEM_SHEET_RE.test(n)) return 0;
    if (SUPPLIER_SHEET_RE.test(n)) return 1;
    if (CUSTOMER_SHEET_RE.test(n)) return 2;
    return 3;
  };
  const ordered = sheets
    .map((name, i) => ({ name, i, p: priority(name) }))
    .sort((a, b) => a.p - b.p || a.i - b.i)
    .map((s) => s.name);

  for (const name of ordered) {
    const ws = wb.Sheets[name];
    if (!ws) continue;
    const matrix = sheetMatrix(ws);
    const header = findHeader(matrix);
    if (!header) continue;

    const h = header.columns;
    const partyKind = partyKindOf(matrix, header, name);
    let produced = 0;

    for (let r = header.headerRow + 1; r < matrix.length; r++) {
      const row = matrix[r] ?? [];
      if (!row.some(has)) continue;

      if (partyKind) {
        // «Customers» sheet → اسم العميل column; «Suppliers» → اسم المورد;
        // a single-sheet list → the generic name column filtered by «النوع».
        const directName = partyKind === "customer" ? h.customerName : h.supplierName;
        const directCode = partyKind === "customer" ? h.customerCode : h.supplierCode;
        const nm = cell(row, directName ?? h.name ?? h.itemName);
        if (!nm) { unmappedRows++; continue; }
        if (directName === undefined && h.kind !== undefined) {
          const k = compact(row[h.kind]);
          if (partyKind === "supplier" && /عميل|زبون|customer|client/.test(k)) continue;
          if (partyKind === "customer" && /مورد|supplier|vendor/.test(k)) continue;
        }
        rows.push({
          entity: partyKind === "supplier" ? "suppliers" : "customers",
          partyKind,
          source: `${name}#${r + 1}`,
          code: asciiDigits(cell(row, directCode ?? h.code)) || undefined,
          name: nm,
          phone: cell(row, h.phone) ? digits(cell(row, h.phone)) || cell(row, h.phone) : undefined,
          taxNo: cell(row, h.taxNo) || undefined,
        });
        produced++;
        continue;
      }

      // Item row (an «Items» sheet, a «Barcodes» sheet with Barcode|Item|Code,
      // or any sheet with item-like headers). A name is required; a row that
      // only carries a code/barcode is not an item.
      const itemName = cell(row, h.itemName ?? h.name);
      const itemCode = asciiDigits(cell(row, h.itemCode ?? h.code));
      const barcode = digits(cell(row, h.barcode));
      if (!itemName) {
        // A barcodes sheet can link a barcode to an existing item by code.
        if (itemCode && barcode) {
          rows.push({ entity: "items", source: `${name}#${r + 1}`, code: itemCode, barcode });
          produced++;
        } else {
          unmappedRows++;
        }
        continue;
      }
      rows.push({
        entity: "items",
        source: `${name}#${r + 1}`,
        code: itemCode || undefined,
        name: itemName,
        barcode: barcode || undefined,
        size: cell(row, h.size) || undefined,
        packageType: cell(row, h.packageType) || undefined,
        unit: h.unit !== undefined ? unitOf(cell(row, h.unit)) : undefined,
      });
      produced++;
    }

    if (produced === 0) skippedSheets.push(name);
  }

  return { rows, sheets, skippedSheets, unmappedRows };
}

// ---------------------------------------------------------------------------
// Apply to IndexedDB (idempotent upsert).
// ---------------------------------------------------------------------------

/** Read a file (xlsx / xls / csv) into a workbook. */
export async function readWorkbook(file: File | ArrayBuffer | Uint8Array): Promise<XLSX.WorkBook> {
  let buf: ArrayBuffer;
  if (file instanceof ArrayBuffer) buf = file;
  else if (file instanceof Uint8Array) buf = file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer;
  else buf = await file.arrayBuffer();

  const head = new Uint8Array(buf.slice(0, 4));
  const isZip = head[0] === 0x50 && head[1] === 0x4b; // xlsx (and xlsb/ods) = ZIP
  const isOle = head[0] === 0xd0 && head[1] === 0xcf && head[2] === 0x11 && head[3] === 0xe0; // legacy .xls
  if (!isZip && !isOle) {
    // Text formats (CSV / TSV): decode explicitly as UTF-8 so Arabic names
    // are not mojibake'd by SheetJS' default binary code page.
    let text = new TextDecoder("utf-8").decode(buf);
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1); // strip BOM
    // A tab-separated sheet is common from Excel's "save as text".
    if (!text.includes(",") && text.includes("\t")) return XLSX.read(text, { type: "string", FS: "\t", cellDates: false, raw: true });
    return XLSX.read(text, { type: "string", cellDates: false, raw: true });
  }
  // xlsx/xls: `raw` keeps barcodes as typed.
  return XLSX.read(buf, { type: "array", cellDates: false, raw: true });
}

/** Parse + map in one call. */
export async function importWorkbook(file: File | ArrayBuffer | Uint8Array): Promise<ImportMapping> {
  return mapWorkbook(await readWorkbook(file));
}

const itemKey = (code: string) => code.trim().toLowerCase();
const partyKey = (kind: string, name: string) => `${kind}:${norm(name).replace(/\s+/g, " ")}`;
const makeItemId = (): string => "it-" + randomId();

/**
 * Upsert the mapped rows into IndexedDB and return a per-entity report.
 *
 * Items are matched by code (case-insensitive), then by barcode, then by
 * name; an existing item keeps its id and only non-empty cells overwrite.
 * Suppliers/customers are matched by normalised name.
 */
export async function applyImport(mapping: ImportMapping): Promise<ImportApplyResult> {
  const report: ImportApplyResult = {
    itemsAdded: 0, itemsUpdated: 0, itemsSkipped: 0,
    suppliersAdded: 0, suppliersUpdated: 0,
    customersAdded: 0, customersUpdated: 0,
    partiesSkipped: 0, skipped: 0,
    byEntity: {
      items: { added: 0, updated: 0, skipped: 0 },
      suppliers: { added: 0, updated: 0, skipped: 0 },
      customers: { added: 0, updated: 0, skipped: 0 },
    },
  };

  const existingItems = await db.items.toArray();
  const byCode = new Map<string, Item>();
  const byBarcode = new Map<string, Item>();
  let autoSeq = 0;
  for (const it of existingItems) {
    if (it.code) byCode.set(itemKey(it.code), it);
    if (it.barcode) byBarcode.set(it.barcode, it);
    const m = /^AUTO-(\d+)$/i.exec(it.code ?? "");
    if (m) autoSeq = Math.max(autoSeq, Number(m[1]));
  }
  const touched = new Map<string, Item>(); // id → latest state
  const now = Date.now();

  const partyRows: ImportRow[] = [];
  for (const r of mapping.rows) {
    if (r.entity !== "items") { partyRows.push(r); continue; }
    const code = (r.code ?? "").trim();
    const name = (r.name ?? "").trim();
    const barcode = (r.barcode ?? "").trim();
    if (!code && !name) { report.itemsSkipped++; report.skipped++; continue; }

    // Match by code first, then barcode, then (when the row has no code at
    // all) by name — so re-importing the same sheet never duplicates.
    let cur: Item | undefined;
    if (code) cur = byCode.get(itemKey(code));
    if (!cur && barcode) cur = byBarcode.get(barcode);
    if (!cur && !code && !barcode && name) {
      for (const it of [...byCode.values(), ...touched.values()]) {
        if (it.name && norm(it.name) === norm(name)) { cur = it; break; }
      }
    }

    if (cur) {
      // Non-empty cells win; empty cells keep what the item already had.
      const next: Item = {
        ...cur,
        code: code || cur.code,
        name: name || cur.name,
        barcode: barcode || cur.barcode,
        defaultSize: r.size || cur.defaultSize,
        defaultPackage: r.packageType || cur.defaultPackage,
        unit: r.unit || cur.unit || "kg",
      };
      const changed = next.code !== cur.code || next.name !== cur.name || next.barcode !== cur.barcode ||
        next.defaultSize !== cur.defaultSize || next.defaultPackage !== cur.defaultPackage || next.unit !== cur.unit;
      if (changed) {
        touched.set(next.id, next);
        byCode.set(itemKey(next.code), next);
        if (next.barcode) byBarcode.set(next.barcode, next);
        report.itemsUpdated++;
        report.byEntity.items.updated++;
      }
      continue;
    }

    if (!name) { report.itemsSkipped++; report.skipped++; continue; }
    const item: Item = {
      id: makeItemId(),
      code: code || `AUTO-${String(++autoSeq).padStart(4, "0")}`,
      name,
      barcode: barcode || undefined,
      defaultSize: r.size || undefined,
      defaultPackage: r.packageType || undefined,
      unit: r.unit || "kg",
      createdAt: now,
    };
    touched.set(item.id, item);
    byCode.set(itemKey(item.code), item);
    if (item.barcode) byBarcode.set(item.barcode, item);
    report.itemsAdded++;
    report.byEntity.items.added++;
  }

  if (touched.size > 0) {
    const CHUNK = 200;
    const items = [...touched.values()];
    for (let i = 0; i < items.length; i += CHUNK) {
      await db.items.bulkPut(items.slice(i, i + CHUNK));
      if (i + CHUNK < items.length) await new Promise((r) => setTimeout(r, 0)); // yield to the UI thread
    }
  }

  if (partyRows.length > 0) {
    const existingParties = await db.parties.toArray();
    const partyMap = new Map<string, Party>();
    for (const p of existingParties) partyMap.set(partyKey(p.kind, p.name), p);
    const touchedParties = new Map<string, Party>();

    for (const r of partyRows) {
      if (!r.partyKind) continue;
      const kind: Party["kind"] = r.partyKind;
      const name = (r.name ?? "").trim();
      if (!name) { report.partiesSkipped++; report.skipped++; continue; }
      const key = partyKey(kind, name);
      const cur = partyMap.get(key);
      if (cur) {
        const next: Party = { ...cur, phone: r.phone || cur.phone, taxNo: r.taxNo || cur.taxNo };
        if (next.phone !== cur.phone || next.taxNo !== cur.taxNo) {
          touchedParties.set(next.id, next);
          if (kind === "supplier") report.suppliersUpdated++; else report.customersUpdated++;
          report.byEntity[kind === "supplier" ? "suppliers" : "customers"].updated++;
        }
        continue;
      }
      const party: Party = {
        id: "pt-" + randomId(), kind, name,
        phone: r.phone || undefined, taxNo: r.taxNo || undefined,
        balance: 0, createdAt: now,
      };
      touchedParties.set(party.id, party);
      partyMap.set(key, party);
      if (kind === "supplier") report.suppliersAdded++; else report.customersAdded++;
      report.byEntity[kind === "supplier" ? "suppliers" : "customers"].added++;
    }

    if (touchedParties.size > 0) {
      const parties = [...touchedParties.values()];
      for (let i = 0; i < parties.length; i += 200) await db.parties.bulkPut(parties.slice(i, i + 200));
    }
  }

  return report;
}

/** Total rows that will be written (added + updated), used for the UI report. */
export function importedTotal(r: ImportApplyResult): number {
  return r.itemsAdded + r.itemsUpdated + r.suppliersAdded + r.suppliersUpdated + r.customersAdded + r.customersUpdated;
}
