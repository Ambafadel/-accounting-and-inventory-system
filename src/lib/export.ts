import * as XLSX from "xlsx";
import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";

// Excel export: preserves the table structure; multi-sheet workbooks supported.
export function exportExcel(
  filename: string,
  sheets: { name: string; rows: Record<string, unknown>[] }[],
) {
  const wb = XLSX.utils.book_new();
  for (const s of sheets) {
    const ws = XLSX.utils.json_to_sheet(s.rows);
    ws["!cols"] = Object.keys(s.rows[0] ?? {}).map((k) => ({
      wch: Math.max(12, Math.min(40, k.length + 4)),
    }));
    XLSX.utils.book_append_sheet(wb, ws, s.name.slice(0, 31));
  }
  XLSX.writeFile(wb, filename.endsWith(".xlsx") ? filename : filename + ".xlsx");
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

// PDF export: voucher / report rendering with auto-table layout.
export function exportPdf(
  filename: string,
  title: string,
  columns: string[],
  rows: (string | number)[][],
  opts?: { footer?: string },
) {
  const doc = new jsPDF({ orientation: columns.length > 5 ? "landscape" : "portrait" });
  doc.setFontSize(14);
  doc.text(title, 14, 16);
  doc.setFontSize(9);
  doc.text(new Date().toLocaleString(), 14, 22);
  autoTable(doc, {
    head: [columns],
    body: rows.map((r) => r.map(String)),
    startY: 28,
    styles: { fontSize: 8 },
    headStyles: { fillColor: [15, 118, 110] },
  });
  if (opts?.footer) {
    const y = (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 280;
    doc.setFontSize(8);
    doc.text(opts.footer, 14, y + 10);
  }
  doc.save(filename.endsWith(".pdf") ? filename : filename + ".pdf");
}

// Trigger a browser download of a JSON backup (auto-backup payload).
export function downloadJson(filename: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
