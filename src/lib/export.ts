import * as XLSX from "xlsx";
import type jsPDF from "jspdf";
import { shareFile, saveFile, mimeFor, type ShareOutcome } from "@/lib/share";
import type { PdfBrand } from "@/lib/pdf";
import { useData } from "@/store/data";
import { useSession } from "@/store/session";
import type { Locale } from "@/types";

// ---------------------------------------------------------------------------
// Export helpers.
//
// Every export produces *bytes* and then goes through `deliver()`:
//  * on Android (Capacitor) the bytes are written to the cache and handed to
//    the system share sheet (WhatsApp, Drive, Files, …) — a plain
//    `XLSX.writeFile()` does nothing inside a WebView;
//  * in a browser they use the Web Share API when available, else download.
//
// `exportExcel` / `exportPdf` / `downloadJson` keep their old signatures and
// now return a Promise<ShareOutcome> so callers can show feedback.
// ---------------------------------------------------------------------------

async function deliver(name: string, mime: string, bytes: Uint8Array | ArrayBuffer, title?: string): Promise<ShareOutcome> {
  return shareFile(
    { name, mime: mime || mimeFor(name), data: bytes },
    { title: title ?? name, dialogTitle: title ?? name },
  );
}

/** Save a workbook to bytes (not written anywhere yet). */
export function workbookBytes(sheets: { name: string; rows: Record<string, unknown>[] }[]): ArrayBuffer {
  const wb = XLSX.utils.book_new();
  for (const s of sheets) {
    const ws = XLSX.utils.json_to_sheet(s.rows);
    ws["!cols"] = Object.keys(s.rows[0] ?? {}).map((k) => ({
      wch: Math.max(12, Math.min(40, k.length + 4)),
    }));
    XLSX.utils.book_append_sheet(wb, ws, s.name.slice(0, 31));
  }
  const out = XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
  return out;
}

// Excel export: preserves the table structure; multi-sheet workbooks supported.
export async function exportExcel(
  filename: string,
  sheets: { name: string; rows: Record<string, unknown>[] }[],
  opts?: { title?: string; save?: boolean },
): Promise<ShareOutcome> {
  const name = filename.endsWith(".xlsx") ? filename : filename + ".xlsx";
  const bytes = workbookBytes(sheets);
  if (opts?.save) return saveFile({ name, mime: mimeFor(name), data: bytes });
  return deliver(name, mimeFor(name), bytes, opts?.title);
}

// Excel import: returns sheet name -> rows (objects). Formulas are read as
// values; the original workbook format is preserved on re-export.
export async function importExcel(file: File): Promise<Record<string, Record<string, unknown>[]>> {
  const buf = await file.arrayBuffer();
  const wb = XLSX.read(buf, { type: "array" });
  const out: Record<string, Record<string, unknown>[]> = {};
  for (const name of wb.SheetNames) {
    out[name] = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[name], {
      defval: "",
    });
  }
  return out;
}

/**
 * Brand block for exported documents: the facility (name, description, logo,
 * location, phone) plus the signed-in system user, read from the shared
 * stores so every export is branded without the caller passing anything.
 */
export function currentBrand(locale?: Locale): PdfBrand {
  let facility: PdfBrand["facility"] = null;
  try { facility = useData.getState().facility ?? null; } catch { facility = null; }
  const session = useSession.getState();
  return {
    facility,
    user: session.currentUser,
    locale: locale ?? session.locale ?? "ar",
  };
}

/**
 * Build a PDF and return its bytes. Always goes through `buildPdf`: embedded
 * Arabic font, shaped/bidi text, facility header (logo + name + description)
 * and the signed footer (system user + signature line + print date + page x/y).
 *
 * The PDF builder (jsPDF + the embedded Amiri font, ~160 KB) is loaded on
 * demand so it never weighs on the app's first paint.
 */
export async function pdfBytes(
  title: string,
  columns: string[],
  rows: (string | number)[][],
  opts?: { subtitle?: string; footer?: string; brand?: PdfBrand; orientation?: "portrait" | "landscape" },
): Promise<Uint8Array> {
  const { buildPdf } = await import("@/lib/pdf");
  return buildPdf({
    title,
    columns,
    rows,
    subtitle: opts?.subtitle,
    footer: opts?.footer,
    brand: opts?.brand ?? currentBrand(),
    orientation: opts?.orientation,
  });
}

// PDF export: voucher / report rendering with the branded auto-table layout.
export async function exportPdf(
  filename: string,
  title: string,
  columns: string[],
  rows: (string | number)[][],
  opts?: { footer?: string; subtitle?: string; save?: boolean; brand?: PdfBrand },
): Promise<ShareOutcome> {
  const name = filename.endsWith(".pdf") ? filename : filename + ".pdf";
  const bytes = await pdfBytes(title, columns, rows, {
    subtitle: opts?.subtitle, footer: opts?.footer, brand: opts?.brand,
  });
  if (opts?.save) return saveFile({ name, mime: mimeFor(name), data: bytes });
  return deliver(name, mimeFor(name), bytes, title);
}

/** Trigger a browser download / native share of a JSON payload. */
export async function downloadJson(filename: string, data: unknown, opts?: { save?: boolean }): Promise<ShareOutcome> {
  const json = JSON.stringify(data, null, 2);
  const bytes = new TextEncoder().encode(json);
  if (opts?.save) return saveFile({ name: filename, mime: "application/json", data: bytes });
  return deliver(filename, "application/json", bytes, filename);
}

/** Turn a jsPDF document instance into a shareable PDF (used by voucher views). */
export async function sharePdfDoc(doc: jsPDF, filename: string, title?: string): Promise<ShareOutcome> {
  const name = filename.endsWith(".pdf") ? filename : filename + ".pdf";
  const bytes = new Uint8Array(doc.output("arraybuffer") as ArrayBuffer);
  return deliver(name, "application/pdf", bytes, title ?? name);
}

/** CSV builder + share (useful for quick sharing of a filtered table). */
export async function shareCsv(filename: string, header: string[], rows: (string | number)[][], title?: string): Promise<ShareOutcome> {
  const esc = (v: string | number) => {
    const s = String(v ?? "");
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = "\uFEFF" + [header.map(esc).join(","), ...rows.map((r) => r.map(esc).join(","))].join("\n");
  const name = filename.endsWith(".csv") ? filename : filename + ".csv";
  return deliver(name, "text/csv", new TextEncoder().encode(csv), title ?? name);
}
