// Arabic text preparation for PDF output.
//
// jsPDF draws text glyph-by-glyph in the order it is given, so Arabic needs
// two things done *before* it reaches the page:
//
//  1. **Shaping** — Arabic letters change shape depending on whether they are
//     isolated, at the start, middle or end of a word. We map each letter to
//     the matching Unicode Presentation Form (U+FB50…U+FEFF) and join the
//     lam-alef (and «الله») ligatures. This is the same technique every PDF
//     library without a full text shaper uses.
//  2. **Bidi ordering** — a mixed string such as «الدفعة LOT-100 · الموقع»
//     is laid out right-to-left overall while the Latin run and the digits
//     stay left-to-right. We run the Unicode Bidirectional Algorithm
//     (`bidi-js`) and rewrite the string into *visual* order (left-to-right),
//     mirroring brackets and parens.
//
// After `visualArabic()` the string is plain left-to-right text that jsPDF can
// draw with an embedded font.
//
// jsPDF ships its own Arabic plugin, but its word splitter is broken
// (`text.split("\\s+")` matches a literal backslash) and its bidi engine
// mis-orders mixed Arabic/Latin/number strings, so `pdfSetup` in `pdf.ts`
// disables both and feeds text prepared here.

import bidiFactory from "bidi-js";

let bidi: ReturnType<typeof bidiFactory> | null = null;
const bidiEngine = () => (bidi ??= bidiFactory());

// --- shaping table -------------------------------------------------------
//
// Each row is [isolated, final, initial, medial]; 0 means that form does not
// exist for the letter (alef, dal, reh, waw, … only have isolated + final).
// These are the Arabic Presentation Forms-B code points.

type Forms = [number, number, number, number];

const SHAPE: Record<number, Forms> = {
  0x0621: [0xfe80, 0, 0, 0], // hamza
  0x0622: [0xfe81, 0xfe82, 0, 0], // alef with madda
  0x0623: [0xfe83, 0xfe84, 0, 0], // alef with hamza above
  0x0624: [0xfe85, 0xfe86, 0, 0], // waw with hamza
  0x0625: [0xfe87, 0xfe88, 0, 0], // alef with hamza below
  0x0626: [0xfe89, 0xfe8a, 0xfe8b, 0xfe8c], // yeh with hamza
  0x0627: [0xfe8d, 0xfe8e, 0, 0], // alef
  0x0628: [0xfe8f, 0xfe90, 0xfe91, 0xfe92], // beh
  0x0629: [0xfe93, 0xfe94, 0, 0], // teh marbuta
  0x062a: [0xfe95, 0xfe96, 0xfe97, 0xfe98], // teh
  0x062b: [0xfe99, 0xfe9a, 0xfe9b, 0xfe9c], // theh
  0x062c: [0xfe9d, 0xfe9e, 0xfe9f, 0xfea0], // jeem
  0x062d: [0xfea1, 0xfea2, 0xfea3, 0xfea4], // hah
  0x062e: [0xfea5, 0xfea6, 0xfea7, 0xfea8], // khah
  0x062f: [0xfea9, 0xfeaa, 0, 0], // dal
  0x0630: [0xfeab, 0xfeac, 0, 0], // thal
  0x0631: [0xfead, 0xfeae, 0, 0], // reh
  0x0632: [0xfeaf, 0xfeb0, 0, 0], // zain
  0x0633: [0xfeb1, 0xfeb2, 0xfeb3, 0xfeb4], // seen
  0x0634: [0xfeb5, 0xfeb6, 0xfeb7, 0xfeb8], // sheen
  0x0635: [0xfeb9, 0xfeba, 0xfebb, 0xfebc], // sad
  0x0636: [0xfebd, 0xfebe, 0xfebf, 0xfec0], // dad
  0x0637: [0xfec1, 0xfec2, 0xfec3, 0xfec4], // tah
  0x0638: [0xfec5, 0xfec6, 0xfec7, 0xfec8], // zah
  0x0639: [0xfec9, 0xfeca, 0xfecb, 0xfecc], // ain
  0x063a: [0xfecd, 0xfece, 0xfecf, 0xfed0], // ghain
  0x0640: [0x0640, 0x0640, 0x0640, 0x0640], // tatweel (kashida) joins both ways
  0x0641: [0xfed1, 0xfed2, 0xfed3, 0xfed4], // feh
  0x0642: [0xfed5, 0xfed6, 0xfed7, 0xfed8], // qaf
  0x0643: [0xfed9, 0xfeda, 0xfedb, 0xfedc], // kaf
  0x0644: [0xfedd, 0xfede, 0xfedf, 0xfee0], // lam
  0x0645: [0xfee1, 0xfee2, 0xfee3, 0xfee4], // meem
  0x0646: [0xfee5, 0xfee6, 0xfee7, 0xfee8], // noon
  0x0647: [0xfee9, 0xfeea, 0xfeeb, 0xfeec], // heh
  0x0648: [0xfeed, 0xfeee, 0, 0], // waw
  0x0649: [0xfeef, 0xfef0, 0, 0], // alef maksura
  0x064a: [0xfef1, 0xfef2, 0xfef3, 0xfef4], // yeh
  // Persian / Urdu letters that show up in item names now and then.
  0x0671: [0xfb50, 0xfb51, 0, 0], // alef wasla
  0x0677: [0xfbeb, 0xfbec, 0, 0], // waw with hamza above
  0x0679: [0xfb66, 0xfb67, 0xfb68, 0xfb69], // tteh
  0x067e: [0xfb56, 0xfb57, 0xfb58, 0xfb59], // peh
  0x0686: [0xfb7a, 0xfb7b, 0xfb7c, 0xfb7d], // tcheh
  0x0688: [0xfb88, 0xfb89, 0, 0], // ddal
  0x0691: [0xfb8c, 0xfb8d, 0, 0], // rreh
  0x0698: [0xfb8a, 0xfb8b, 0, 0], // jeh
  0x06a9: [0xfb8e, 0xfb8f, 0xfb90, 0xfb91], // keheh
  0x06af: [0xfb92, 0xfb93, 0xfb94, 0xfb95], // gaf
  0x06ba: [0xfb9e, 0xfb9f, 0, 0], // noon ghunna
  0x06be: [0xfbaa, 0xfbab, 0xfbac, 0xfbad], // heh doachashmee
  0x06c1: [0xfba6, 0xfba7, 0xfba8, 0xfba9], // heh goal
  0x06d2: [0xfbae, 0xfbaf, 0, 0], // yeh barree
};

const LAM = 0x0644;
const LAM_ALEF: Record<number, { iso: number; fin: number }> = {
  0x0622: { iso: 0xfef5, fin: 0xfef6 }, // lam + alef with madda
  0x0623: { iso: 0xfef7, fin: 0xfef8 }, // lam + alef with hamza above
  0x0625: { iso: 0xfef9, fin: 0xfefa }, // lam + alef with hamza below
  0x0627: { iso: 0xfefb, fin: 0xfefc }, // lam + alef
};

const isArabicBlock = (cp: number) =>
  (cp >= 0x0600 && cp <= 0x06ff) || (cp >= 0x0750 && cp <= 0x077f) || (cp >= 0x08a0 && cp <= 0x08ff);

/** Letters that cannot join the letter after them (alef, dal, reh, waw, …). */
const rightJoining = (cp: number) => {
  const f = SHAPE[cp];
  return !f || f[2] === 0;
};
/** Letters that cannot join the letter before them (hamza alone). */
const leftJoining = (cp: number) => {
  const f = SHAPE[cp];
  return !f || f[1] === 0;
};

// Harakat (vowel marks) and other combining marks. They have no GPOS table in
// the PDF font, so an unpositioned mark would be drawn after the letter with
// its own advance width — unreadable. We drop them (same default as the
// reference reshaper) and let the reader infer the vowels, as printed Arabic
// usually does.
const isMark = (cp: number) =>
  (cp >= 0x0610 && cp <= 0x061a) || (cp >= 0x064b && cp <= 0x065f) || cp === 0x0670 || (cp >= 0x06d6 && cp <= 0x06ed);

/**
 * Convert logical-order Arabic into Presentation Forms (glyph-level text).
 * Latin, digits and punctuation pass through untouched; vowel marks are
 * dropped; lam-alef and «الله» become their ligature glyphs.
 */
export function shapeArabic(input: string): string {
  if (!input) return "";

  const src: number[] = [];
  for (const ch of input) {
    const cp = ch.codePointAt(0) as number;
    if (isMark(cp)) continue; // vowels/harakat out
    src.push(cp);
  }

  const out: string[] = [];
  for (let i = 0; i < src.length; i++) {
    const cp = src[i];

    if (!SHAPE[cp]) {
      out.push(String.fromCodePoint(cp));
      continue;
    }

    // Lam + alef → single ligature glyph (لأ لآ لإ لا).
    if (cp === LAM && i + 1 < src.length && LAM_ALEF[src[i + 1]]) {
      const prev = i > 0 ? src[i - 1] : null;
      const lig = LAM_ALEF[src[i + 1]];
      const joinsPrev = prev !== null && !!SHAPE[prev] && !rightJoining(prev);
      out.push(String.fromCodePoint(joinsPrev ? lig.fin : lig.iso));
      i += 1;
      continue;
    }

    const prev = i > 0 ? src[i - 1] : null;
    const next = i + 1 < src.length ? src[i + 1] : null;
    const joinsPrev = prev !== null && !!SHAPE[prev] && !rightJoining(prev);
    const joinsNext = next !== null && !!SHAPE[next] && !leftJoining(next);

    const f = SHAPE[cp]; // [isolated, final, initial, medial]
    let form: number;
    if (joinsPrev && joinsNext && f[3]) form = f[3];
    else if (joinsPrev && f[1]) form = f[1];
    else if (joinsNext && f[2]) form = f[2];
    else form = f[0];
    out.push(String.fromCodePoint(form || f[0]));
  }

  // «الله» as a whole joining segment → the single Allah ligature (U+FDF2).
  // A segment starts where the alef is not joined to the letter before it, so
  // «بالله» (beh joins the alef) keeps its letters while «والله» / «الله» use
  // the ligature — the same rule the reference reshaper applies.
  return out.join("").replace(/\uFE8D\uFEDF\uFEE0\uFEEA/g, "\uFDF2");
}

/**
 * Shape + bidi-reorder a string into visual (left-to-right) order that jsPDF
 * can draw directly. `base` is the paragraph direction; default “auto” picks
 * rtl when the text contains Arabic and ltr otherwise (so «%75» stays «75%»).
 */
export function visualArabic(input: string, base: "rtl" | "ltr" | "auto" = "auto"): string {
  if (!input) return "";
  const shaped = shapeArabic(input);
  if (!hasArabic(shaped)) return shaped; // pure Latin/number text: nothing to do
  const dir = base === "auto" ? "rtl" : base;
  const engine = bidiEngine();
  const levels = engine.getEmbeddingLevels(shaped, dir);

  // Mirror brackets/parens that sit inside a right-to-left run.
  const mirrored = engine.getMirroredCharactersMap(shaped, levels.levels);
  const chars = shaped.split("");
  if (mirrored.size) {
    for (const [idx, ch] of mirrored) chars[idx] = ch;
  }
  // Reverse each level-run to get visual order.
  for (const [start, end] of engine.getReorderSegments(shaped, levels)) {
    const seg = chars.slice(start, end + 1).reverse();
    for (let i = start; i <= end; i++) chars[i] = seg[i - start];
  }
  return chars.join("");
}

/** True when the string contains any Arabic letter/form. */
export function hasArabic(input: string): boolean {
  return /[\u0600-\u06ff\ufb50-\ufeff\u0750-\u077f\u08a0-\u08ff]/.test(input);
}
