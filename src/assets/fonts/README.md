# Arabic font for PDF export

`amiri.ts` holds the **base64** of `Amiri-Regular.subset.ttf`, embedded in
every exported PDF by `src/lib/pdf.ts` (jsPDF's built-in Helvetica has no
Arabic glyphs). The TTF next to it is the source of that base64 — it is not
imported at runtime, keep it for reference/regeneration.

- **Family:** Amiri Regular (upstream: https://github.com/aliftype/amiri,
  shipped in Google Fonts under `ofl/amiri/`)
- **License:** SIL Open Font License 1.1 — see `OFL.txt` in this folder
- **Subset:** basic Latin (U+0020–00FF), Arabic (U+0600–06FF), Arabic
  Presentation Forms-A/B (U+FB50–FEFF), and the punctuation the UI uses
  (— – ’ “ ” • … €). Vowel marks (harakat) are dropped from the text at
  shaping time, so they do not need glyphs.
- **Size:** 105 356 bytes (≈ 140 KB as base64) — a small fraction of the
  original 431 KB Amiri file.

## Regenerating the subset

```bash
# 1) grab the upstream font (any checkout of github.com/google/fonts works)
git clone --depth 1 --filter=blob:none --sparse https://github.com/google/fonts /tmp/gfonts
cd /tmp/gfonts && git sparse-checkout set ofl/amiri

# 2) subset it (fonttools)
python3 - <<'PY'
from fontTools import subset
from fontTools.ttLib import TTFont

src = "/tmp/gfonts/ofl/amiri/Amiri-Regular.ttf"
ranges = (
    list(range(0x20, 0x7F)) + list(range(0xA0, 0x100)) + list(range(0x600, 0x700))
    + list(range(0xFB50, 0xFE00)) + list(range(0xFE70, 0xFF00))
    + [0x200C, 0x200D, 0x200E, 0x200F, 0x2010, 0x2013, 0x2014, 0x2018, 0x2019,
       0x201C, 0x201D, 0x2022, 0x2026, 0x2039, 0x203A, 0x20AC, 0x2212]
)
cmap = set(TTFont(src).getBestCmap())
keep = sorted(c for c in ranges if c in cmap)

opts = subset.Options()
opts.layout_features = []              # jsPDF shapes on its own
opts.drop_tables += ["DSIG", "GSUB", "GPOS", "GDEF", "prep", "gasp"]
opts.name_IDs = [1, 2, 4, 6]
opts.name_legacy = False
opts.name_languages = ["*"]
opts.notdef_outline = True
opts.recalc_bounds = True
opts.hinting = False

font = subset.load_font(src, opts)
s = subset.Subsetter(options=opts)
s.populate(unicodes=keep)
s.subset(font)
subset.save_font(font, "src/assets/fonts/Amiri-Regular.subset.ttf", opts)
PY
```

## How shaping works (why the subset has presentation forms)

`src/lib/arabicText.ts` maps each Arabic letter to the matching Unicode
Presentation Form (isolated/final/initial/medial), joins lam-alef and «الله»
ligatures, then reorders the string into visual order with the Unicode
Bidirectional Algorithm (`bidi-js`). The resulting string is plain
left-to-right glyph text drawn by jsPDF with the embedded font — no Arabic
support needed from the PDF library.
