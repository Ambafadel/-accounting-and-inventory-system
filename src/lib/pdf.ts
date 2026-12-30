// ---------------------------------------------------------------------------
// PDF document builder.
//
// Everything that leaves the app as a PDF (summary, reports, stock count,
// ledger, batches, FEFO, exceptions) goes through `buildPdf`, which:
//
//  1. embeds a real Arabic-capable font (Amiri subset, SIL OFL) — jsPDF's
//     built-in Helvetica only has WinAnsi glyphs, so every Arabic string used
//     to come out as «þåþí…» gibberish;
//  2. shapes + bidi-reorders all text (`visualArabic`) and detaches jsPDF's
//     own Arabic plugin and bidi engine, both of which mis-order mixed
//     Arabic/Latin/number strings;
//  3. draws a branded header — facility logo (uploaded image or the monogram
//     tile), facility name, description, location and phone;
//  4. draws a footer on every page with the system user (name, username,
//     role), a signature line («التوقيع»), the print date and page x/y.
//
// The layout follows the reading direction: for `ar` the logo sits on the
// right, text is right-aligned and the table columns run right-to-left; for
// `en` everything mirrors.
// ---------------------------------------------------------------------------

import jsPDF from "jspdf";
import autoTableImport from "jspdf-autotable";
import { AMIRI_BASE64, AMIRI_FILE, AMIRI_FONT_NAME } from "@/assets/fonts/amiri";
import { visualArabic } from "@/lib/arabicText";
import { translate } from "@/i18n";
import type { Facility, Locale, User } from "@/types";

// jsPDF interop: the browser build exposes a default export, the Node CJS
// build a namespace with `.jsPDF` / `.default` — normalise both.
const JsPDFCtor = ((jsPDF as unknown as { jsPDF?: typeof jsPDF }).jsPDF ?? jsPDF) as typeof jsPDF;
const runAutoTable = ((autoTableImport as unknown as { default?: typeof autoTableImport }).default ?? autoTableImport) as typeof autoTableImport;

export interface PdfBrand {
  facility?: Facility | null;
  user?: Pick<User, "displayName" | "username" | "role"> | null;
  locale: Locale;
}

export interface PdfTableOptions {
  /** Document / section title shown under the brand header. */
  title: string;
  /** Optional one-line note under the title (e.g. period or filter summary). */
  subtitle?: string;
  columns: string[];
  rows: (string | number)[][];
  /** Free-form note printed under the table (before the signature block). */
  footer?: string;
  brand: PdfBrand;
  orientation?: "portrait" | "landscape";
}

const MARGIN = 14;
const TEAL: [number, number, number] = [15, 118, 110];
const SLATE: [number, number, number] = [51, 65, 85];
const MUTED: [number, number, number] = [100, 116, 139];
const LINE: [number, number, number] = [226, 232, 240];

/** Height of the footer band (signature block + printed-by line). */
const FOOTER_H = 24;

// --- low-level helpers -----------------------------------------------------

/** Shape + bidi a value for drawing (paragraph direction comes from the locale). */
function T(value: string | number, locale: Locale): string {
  return visualArabic(String(value ?? ""), locale === "ar" ? "rtl" : "ltr");
}

/** Convert a data URL (PNG/JPEG/WEBP) into what `addImage` needs. */
function imageForDataUrl(dataUrl: string): { data: string; format: string } | null {
  const m = /^data:image\/([a-zA-Z+.-]+);base64,(.*)$/s.exec(dataUrl);
  if (!m) return null;
  const kind = m[1].toLowerCase();
  const format = kind === "jpg" || kind === "jpeg" ? "JPEG" : kind === "webp" ? "WEBP" : "PNG";
  return { data: m[2], format };
}

/**
 * Register the Arabic font on a document and detach jsPDF's own Arabic
 * shaping + bidi plugins (the text we pass is already shaped and visual).
 * The Identity-H hex encoder is also a `postProcessText` handler and MUST
 * stay attached, so we only drop the two we know about.
 */
export function withArabicFont(doc: jsPDF): void {
  const api = doc as unknown as {
    addFileToVFS: (name: string, b64: string) => void;
    addFont: (file: string, name: string, style: string) => void;
    setFont: (name: string, style?: string) => void;
    processArabic?: (text: string) => string;
    internal: {
      events: {
        getTopics: () => Record<string, Record<string, unknown[]>>;
        unsubscribe: (token: string) => boolean;
      };
    };
  };
  api.addFileToVFS(AMIRI_FILE, AMIRI_BASE64);
  api.addFont(AMIRI_FILE, AMIRI_FONT_NAME, "normal");

  try {
    const topics = api.internal.events.getTopics();
    for (const token of Object.keys(topics.preProcessText ?? {})) {
      api.internal.events.unsubscribe(token); // Arabic shaping plugin
    }
    for (const [token, sub] of Object.entries(topics.postProcessText ?? {})) {
      // The bidi engine handler is the one that reads `options.isInputVisual`.
      if (/isInputVisual/.test(String((sub as unknown[])[0]))) api.internal.events.unsubscribe(token);
    }
  } catch { /* older jsPDF without getTopics: text is still pre-shaped */ }

  api.processArabic = (t: string) => t; // safe even for raw doc.text() calls
  api.setFont(AMIRI_FONT_NAME, "normal");
}

interface BrandHeader {
  /** Y where the table/content may start. */
  y: number;
}

/**
 * Draw the brand block at the top of the *current* page: logo (uploaded image
 * or monogram tile), facility name, description, location + phone, a rule and
 * the report title/subtitle.
 */
function drawHeader(doc: jsPDF, brand: PdfBrand, title: string, subtitle?: string): BrandHeader {
  const pageW = doc.internal.pageSize.getWidth();
  const loc = brand.locale;
  const rtl = loc === "ar";
  const facility = brand.facility;

  const name = facility?.name || translate("appName", loc);
  const description = facility?.description || "";
  const place = [facility?.governorate, facility?.district, facility?.country].filter(Boolean).join(" · ");
  const contact = [
    place,
    facility?.phone ? `${translate("settings_phone", loc)}: ${facility.phone}` : "",
  ].filter(Boolean).join(" — ");

  const logoSize = 16;
  const logoX = rtl ? pageW - MARGIN - logoSize : MARGIN;
  const logoY = MARGIN;
  // Text sits beside the logo, aligned to the outer edge of the *text* column.
  const textX = rtl ? pageW - MARGIN - logoSize - 4 : MARGIN + logoSize + 4;
  const align: "right" | "left" = rtl ? "right" : "left";

  // --- logo (uploaded image, else monogram tile) ----------------------------
  let hasLogo = false;
  if (facility?.logoDataUrl) {
    const img = imageForDataUrl(facility.logoDataUrl);
    if (img) {
      try {
        const props = (doc as unknown as { getImageProperties: (d: string) => { width: number; height: number } })
          .getImageProperties(`data:image/${img.format.toLowerCase()};base64,${img.data}`);
        const ratio = props.width && props.height ? props.width / props.height : 1;
        const w = ratio >= 1 ? logoSize : logoSize * ratio;
        const h = ratio >= 1 ? logoSize / ratio : logoSize;
        doc.addImage(img.data, img.format, logoX + (logoSize - w) / 2, logoY + (logoSize - h) / 2, w, h);
        hasLogo = true;
      } catch { hasLogo = false; }
    }
  }
  if (!hasLogo) {
    const monogram = (facility?.logoText || name).trim().slice(0, 2);
    doc.setFillColor(...TEAL);
    doc.roundedRect(logoX, logoY, logoSize, logoSize, 2.5, 2.5, "F");
    doc.setTextColor(255, 255, 255);
    doc.setFontSize(11);
    doc.text(T(monogram, loc), logoX + logoSize / 2, logoY + logoSize / 2 + 1.6, { align: "center" });
  }

  // --- facility identity ----------------------------------------------------
  doc.setTextColor(...SLATE);
  doc.setFontSize(13);
  doc.text(T(name, loc), textX, logoY + 5.4, { align });

  let sub = logoY + 10.6;
  doc.setFontSize(8);
  doc.setTextColor(...MUTED);
  const maxW = pageW - MARGIN * 2 - logoSize - 4; // text column width
  if (description) {
    const lines = doc.splitTextToSize(T(description, loc), maxW) as string[];
    doc.text(lines.slice(0, 2), textX, sub, { align });
    sub += Math.min(lines.length, 2) * 3.9;
  }
  if (contact) {
    doc.text(T(contact, loc), textX, sub, { align });
    sub += 3.9;
  }

  // --- rule + title ---------------------------------------------------------
  let y = Math.max(logoY + logoSize, sub) + 2.6;
  doc.setDrawColor(...TEAL);
  doc.setLineWidth(0.6);
  doc.line(MARGIN, y, pageW - MARGIN, y);
  y += 6.8;

  doc.setTextColor(...SLATE);
  doc.setFontSize(12);
  doc.text(T(title, loc), textX, y, { align });
  y += 4.8;
  if (subtitle) {
    doc.setFontSize(8);
    doc.setTextColor(...MUTED);
    doc.text(T(subtitle, loc), textX, y, { align });
    y += 3.9;
  }
  doc.setTextColor(20, 20, 20);
  return { y: y + 1.6 };
}

/**
 * Footer band on every page: the system user who printed the report (name,
 * username · role) above a signature line on the leading side, the print date
 * on the trailing side and the page counter in the middle.
 */
function drawFooter(doc: jsPDF, brand: PdfBrand): void {
  const loc = brand.locale;
  const rtl = loc === "ar";
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const total = doc.getNumberOfPages();
  const user = brand.user;
  const who = user?.displayName || user?.username || translate("user", loc);
  const whoSub = user ? [user.username, translate(`role_${user.role}`, loc)].filter(Boolean).join(" · ") : "";
  const printedAt = new Date().toLocaleString(loc === "ar" ? "ar-YE" : "en-GB", { dateStyle: "medium", timeStyle: "short" });

  // Leading edge = right for Arabic, left for English.
  const leadX = rtl ? pageW - MARGIN : MARGIN;
  const trailX = rtl ? MARGIN : pageW - MARGIN;
  const leadAlign: "right" | "left" = rtl ? "right" : "left";
  const trailAlign: "right" | "left" = rtl ? "left" : "right";

  for (let p = 1; p <= total; p++) {
    doc.setPage(p);
    const top = pageH - FOOTER_H - 4;

    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.2);
    doc.line(MARGIN, top, pageW - MARGIN, top);

    // --- signature block (leading side) -------------------------------------
    const sigW = 46;
    const sigX1 = rtl ? pageW - MARGIN - sigW : MARGIN;
    const sigX2 = sigX1 + sigW;

    doc.setFontSize(7);
    doc.setTextColor(...MUTED);
    doc.text(T(translate("pdf_signature", loc), loc), leadX, top + 4.6, { align: leadAlign });

    doc.setDrawColor(...SLATE);
    doc.setLineWidth(0.3);
    doc.line(sigX1, top + 11.4, sigX2, top + 11.4);

    doc.setFontSize(8);
    doc.setTextColor(...SLATE);
    doc.text(T(who, loc), leadX, top + 15.2, { align: leadAlign });
    if (whoSub) {
      doc.setFontSize(6.5);
      doc.setTextColor(...MUTED);
      doc.text(T(whoSub, loc), leadX, top + 18.6, { align: leadAlign });
    }

    // --- printed-by + date (trailing side) ----------------------------------
    doc.setFontSize(7);
    doc.setTextColor(...MUTED);
    doc.text(T(`${translate("pdf_printedBy", loc)}: ${who}`, loc), trailX, top + 4.6, { align: trailAlign });
    doc.text(T(`${translate("pdf_printedAt", loc)}: ${printedAt}`, loc), trailX, top + 8.2, { align: trailAlign });
    doc.setFontSize(6.5);
    doc.text(
      T(`${translate("pdf_page", loc)} ${p} ${translate("pdf_of", loc)} ${total}`, loc),
      pageW / 2,
      top + 18.6,
      { align: "center" },
    );
  }
}

/**
 * Build the branded PDF: header + table (+ note) + signed footer on every page.
 * Returns raw bytes.
 */
export function buildPdf(opts: PdfTableOptions): Uint8Array {
  const loc = opts.brand.locale;
  const rtl = loc === "ar";
  const landscape = opts.orientation === "landscape" || opts.columns.length > 5;
  const doc = new JsPDFCtor({ orientation: landscape ? "landscape" : "portrait", unit: "mm", format: "a4" });
  withArabicFont(doc);

  const first = drawHeader(doc, opts.brand, opts.title, opts.subtitle);
  const headerTop = first.y; // height of the block, reused on continuation pages

  // RTL documents read columns right-to-left: reverse both header and rows so
  // «الصنف» sits on the right edge (the first logical column).
  const columns = rtl ? [...opts.columns].reverse() : opts.columns;
  const rows = rtl ? opts.rows.map((r) => [...r].reverse()) : opts.rows;

  runAutoTable(doc, {
    head: [columns.map((c) => T(c, loc))],
    body: rows.map((r) => r.map((cell) => T(cell, loc))),
    startY: first.y,
    margin: { top: headerTop + 2, left: MARGIN, right: MARGIN, bottom: FOOTER_H + 4 },
    styles: {
      font: AMIRI_FONT_NAME, fontSize: 8, cellPadding: 1.6,
      textColor: [30, 41, 59], lineColor: LINE, lineWidth: 0.1,
      halign: rtl ? "right" : "left",
    },
    headStyles: {
      font: AMIRI_FONT_NAME, fontStyle: "normal", fillColor: TEAL, textColor: 255,
      fontSize: 8.5, halign: rtl ? "right" : "left",
    },
    bodyStyles: { font: AMIRI_FONT_NAME },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    // autoTable calls this after switching to a fresh page and before laying
    // out rows — exactly where the continuation header belongs.
    willDrawPage: (data: { pageNumber: number }) => {
      if (data.pageNumber > 1) drawHeader(doc, opts.brand, opts.title, opts.subtitle);
    },
  });

  if (opts.footer) {
    const lastY = (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 0;
    const pageH = doc.internal.pageSize.getHeight();
    const y = Math.min(lastY + 7, pageH - FOOTER_H - 8);
    doc.setFontSize(8);
    doc.setTextColor(...SLATE);
    const lines = doc.splitTextToSize(T(opts.footer, loc), doc.internal.pageSize.getWidth() - MARGIN * 2) as string[];
    doc.text(lines.slice(0, 3), rtl ? doc.internal.pageSize.getWidth() - MARGIN : MARGIN, y, {
      align: rtl ? "right" : "left",
    });
  }

  drawFooter(doc, opts.brand);
  return new Uint8Array(doc.output("arraybuffer") as ArrayBuffer);
}

/** Convenience: an empty document with the Arabic font ready (voucher views). */
export function newBrandedDoc(orientation: "portrait" | "landscape" = "portrait"): jsPDF {
  const doc = new JsPDFCtor({ orientation, unit: "mm", format: "a4" });
  withArabicFont(doc);
  return doc;
}

export { drawHeader as drawPdfHeader, drawFooter as drawPdfFooter };
export type { jsPDF };
