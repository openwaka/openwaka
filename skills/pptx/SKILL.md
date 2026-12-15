---
name: pptx
description: "Use this skill any time a .pptx or .potx file is involved in any way — as input, output, or both. This includes: creating slide decks, pitch decks, or presentations; reading, parsing, or extracting text from any .pptx or .potx file (even if the extracted content will be used elsewhere, like in an email or summary); editing, modifying, or updating existing presentations; combining or splitting slide files; working with templates (.potx), layouts, speaker notes, or comments. Trigger whenever the user mentions \"deck,\" \"slides,\" \"presentation,\" or references a .pptx or .potx filename, regardless of what they plan to do with the content afterward. If a .pptx or .potx file needs to be opened, created, or touched, use this skill."
allowed-tools: bash send_file
license: Complete terms in LICENSE.txt
---

# PPTX creation, editing, and analysis

**OpenWaka workspace.** Use the script and reference paths relative to this loaded skill's directory. Resolve input and output paths against the current chat workspace. Work on a copy when editing a supplied file. Use the prepared Python 3 and Node.js tools in the sandbox. For broad "make a deck" requests with data already in the conversation, commit directly to a polished executive default (do not stall with a questionnaire — briefly mention in your reply that style or structure can be adjusted). Read `references/design-system.md` before designing a new deck. Reopen and visually inspect every finished slide at full 150 DPI resolution, then use `send_file` to return the `.pptx` in the originating chat.

## Workflow for new decks (fast & studio-grade)

1. **Explore all source data in one script.** Run **one** Python script to inspect every input sheet/file and compute all metrics, rankings, breakdowns, and chart series at once (do not poke data across 4–5 small turns).
2. **Build the deck using `scripts/deck_kit.js`.** Import `createDeck` from `scripts/deck_kit.js` (gives you the 5 curated palettes, `LAYOUT_WIDE` masters, slide chrome, QuickLook-safe cards/KPIs, atmospheric SVG cover/divider/closing slides, chart defaults, and `await deck.save("outputs/deck.pptx")` which writes + applies `THEME`). Focus your script on the slide story and data — do not rewrite palette tables, shadow/card helpers, or dark cover SVGs from scratch.
3. **Finalize & render in one command:**
   ```bash
   python scripts/finalize.py outputs/deck.pptx --out-dir drafts/qa
   ```
   `finalize.py` runs the complete required pipeline in strict order and stops immediately on any failure, naming the failing step:
   `apply_theme` (when `--theme` is passed) → `embed_chart_fallbacks.py` (300 DPI chart rasterization) → `validate.py` → `soffice.py` PDF → `pdftoppm` 150 DPI per-slide JPEGs → `thumbnail.py` whole-deck color overview → `slide_text.py` content extraction, and prints every generated image path.
4. **Visual QA in one parallel turn.** Call `read_file` on **all** printed 150 DPI `slide-*.jpg` files and `qa-overview*.jpg` **in parallel in a single step** (never read 2–3 slides per turn sequentially).
5. **Fix once and re-check only changed slides.** If Visual or Content QA finds issues, fix all of them in `build.js`, re-run `node build.js && python scripts/finalize.py outputs/deck.pptx --out-dir drafts/qa`, then `read_file` **only the modified slides plus `qa-overview*.jpg`** in parallel before calling `send_file`.

| Task | Approach |
|---|---|
| **Create** a new deck | Read `references/design-system.md` → explore data in 1 script → build with `scripts/deck_kit.js` → `python scripts/finalize.py deck.pptx --out-dir drafts/qa` → parallel 150 DPI `read_file` Visual QA |
| **Edit** an existing deck, or build from a template | unpack → edit `ppt/slides/slideN.xml` → zip → `python scripts/finalize.py out.pptx --original src.pptx --out-dir drafts/qa` |
| **Read** content | `python scripts/slide_text.py deck.pptx`; visual grid: `python scripts/thumbnail.py deck.pptx prefix` |

## Scripts

Paths are relative to this skill's directory. Everything else is plain Python, `node`, or shell.

| Script | What it does |
|---|---|
| `scripts/deck_kit.js` | Node helper module for new `pptxgenjs` decks: 5 curated palettes (`PALETTES`), `createDeck(palette, meta)` with `addCoverSlide`, `addDividerSlide`, `addContentSlide`, `addClosingSlide`, QuickLook-safe `addCard` / `addKpiCard` / `addBadge`, `chartOptions()`, `svgToDataUri()`, and `save()` (`writeFile` + `applyTheme`). |
| `scripts/finalize.py deck.pptx [--theme theme.json] [--out-dir DIR] [--original src.pptx] [--keep-native-charts]` | **Preferred one-shot finalize & QA command.** Runs `apply_theme.js` (if `--theme`) → `embed_chart_fallbacks.py` (300 DPI `<p:pic>` chart rasterization) → `validate.py` → `soffice.py` PDF → `pdftoppm -r 150` slide JPEGs → `thumbnail.py` overview → `slide_text.py`, stopping on the first error and printing all image paths. |
| `scripts/apply_theme.js` | Writes `THEME` colors, name, and East Asian font slots (`Noto Sans CJK SC` + chart `+mj-ea`/`+mn-ea`) into `theme1.xml` and `chart*.xml`. Called automatically by `deck.save()` or `finalize.py --theme`. |
| `scripts/embed_chart_fallbacks.py deck.pptx` | Validates chart XML + palette compliance and rasterizes `<c:chart>` to verified non-blank 300 DPI `<p:pic>` images with chart data in alt text for Slack Web/iOS, QuickLook, WPS, and PowerPoint compatibility. Pass `--keep-native-charts` (and `validate.py --allow-native-charts`) **only** when the user explicitly requests PowerPoint-editable native charts. |
| `scripts/office/validate.py deck.pptx [--original src.pptx]` | Schema, relationship, content-type, chart, Slack/QuickLook rasterization compliance, palette compliance, and slide checks. Pass `--original` for template-derived decks. |
| `scripts/slide_text.py deck.pptx` | Extracts every slide's title, text, tables, chart data, picture alt text, and speaker notes as markdown. Reads `.potx` too. |
| `scripts/thumbnail.py deck.pptx [prefix]` | Labeled grid of every slide (pass a unique `prefix` to avoid overwriting `thumbnails.jpg`). |
| `scripts/add_slide.py unpacked/ slide2.xml [--after slideN.xml]` | Duplicate a slide or layout with full package bookkeeping (`-o out.pptx` for direct `.pptx` input). |
| `scripts/clean.py unpacked/` | Delete unreferenced slides, media, and rels after editing `<p:sldIdLst>`. |
| `scripts/office/soffice.py --headless --convert-to pdf deck.pptx` | Sandbox-safe LibreOffice wrapper — bare `soffice` hangs in this sandbox. |

## Creating with pptxgenjs — gotchas

`pptxgenjs`, `sharp`, `react-icons`, `react`, and `react-dom` are preinstalled — import directly without running `npm install` first (only install if a `require` fails). Footguns to watch when customizing beyond `deck_kit.js`:

- **Set `pres.layout = "LAYOUT_WIDE"` (13.333" × 7.5") before adding slides** (`deck_kit.js` does this automatically). Coordinates past the edge are not clamped.
- **Hex colors: never `#`, never 8 digits.** `color: "FF0000"`. Both `"#FF0000"` and 8-digit alpha hex **corrupt the file**. Use `transparency: 0-100` on fills/images and `opacity: 0.0-1.0` on shadows.
- **pptxgenjs mutates option objects in place** — never reuse a `shadow` or chart options object across two calls (call `deck.cardShadow()` / `deck.chartOptions()` fresh each time).
- **Shadow `offset` must be ≥ 0** (`angle: 270` for upward shadow). **`letterSpacing` is ignored** — use `charSpacing`.
- **Lists:** `bullet: true` on each item (never a literal `•`), `breakLine: true` on all items except the last, space with `paraSpaceAfter` (not `lineSpacing`).
- **One `new pptxgen()` per output file**; **`rectRadius` only works on `ROUNDED_RECTANGLE`** (prefer opaque `RECTANGLE` for Apple QuickLook safety); **gradients aren't supported natively** (use `svgToDataUri`).
- **Every `addText` call without a `placeholder` needs `isTextBox: true`**; set `margin: 0` when aligning text to shapes/edges. Put speaker notes in `slide.addNotes("...")` once per slide.
- **Stacked bar/column charts:** `dataLabelPosition` must be `ctr`, `inEnd`, or `inBase` (`outEnd` **corrupts the file**).
- **Combo charts with secondary axes:** must declare both `valAxes` and `catAxes` (two entries each), or PowerPoint discards the chart.
- **Scheme colors vs hex-only options:** `valGridLine.color`, `catGridLine.color`, `shadow.color`, and multi-color `chartColors`/`invertedColors` take 6-digit hex only (`deck.colors.*`, never `pres.SchemeColor`).
- **`pres.company` and `defineSlideMaster()` `title` are unescaped XML** — escape `&` as `&amp;`.
- **Never reorder children of `<p:presentation>`.**
- **Icons:** render `react-icons` to SVG (`ReactDOMServer.renderToStaticMarkup`), rasterize with `sharp` at ≥256px, and insert via `addImage({ data: "image/png;base64," + buf.toString("base64") })`.
- **Tables that auto-page:** pass explicit `x`, `y`, `w`, and `autoPageSlideStartY`, and populate continuation titles via `slide.newAutoPagedSlides`.

## Editing existing decks and templates

Inspect template layouts first with `python scripts/thumbnail.py template.pptx template-thumbs` + `python scripts/slide_text.py template.pptx`, then unpack, do all structural edits (`add_slide.py`, `<p:sldIdLst>`, `clean.py`) **before** editing slide XML, rezip from inside `unpacked/`, and run `python scripts/finalize.py out.pptx --original template.pptx --out-dir drafts/qa`:

```bash
python3 -c "import sys,zipfile; zipfile.ZipFile(sys.argv[1]).extractall('unpacked')" deck.pptx
python scripts/add_slide.py unpacked/ slide2.xml --after slide2.xml
# edit <p:sldIdLst> in ppt/presentation.xml, then:
python scripts/clean.py unpacked/
# edit ppt/slides/slideN.xml using defusedxml.minidom (never xml.etree.ElementTree)
(cd unpacked && rm -f ../out.pptx && zip -XrDy ../out.pptx .)
python scripts/finalize.py out.pptx --original deck.pptx --out-dir drafts/qa
```

- Pass `-o out.pptx` when calling `add_slide.py` on a `.pptx` directly, or it overwrites in place. Duplicated slides share chart/embedded-object parts.
- Legacy `.ppt` must be converted first via `python scripts/office/soffice.py --headless --convert-to pptx file.ppt`.
- When filling templates: delete unused slot groups completely (and delete `<p:timing>` if deleting an animated shape); use one `<a:p>` per list item; add `xml:space="preserve"` on `<a:t>` with leading/trailing spaces; grep `slide_text.py` output for leftover placeholders (`xxx`, `lorem`, `TODO`, `[insert`).

## Deck design & typography rules

Read `references/design-system.md` for the 5 studio palettes, 4-layer card layout, entity color lock, SVG diagram recipes, and layout rhythm. Key rules:

- **One message per slide**, pyramid flow (headline takeaway up front), varied layouts across consecutive slides, visual anchor (chart, SVG infographic, table, or KPI cards) on every slide — never flat-white text-only walls.
- **Safe Latin fonts** (true-to-width in LibreOffice QA and Office): **Arial, Calibri, Cambria, Times New Roman, Courier New, Bookman Old Style, Century Schoolbook**. Never default to Aptos; avoid QA-unreliable fonts (Georgia, Trebuchet MS, Impact, Arial Black, Garamond, Consolas, Palatino, Calibri Light) where text fit matters.
- **Chinese / CJK decks:** keep `eaHeadFontFace`/`eaBodyFontFace: "Noto Sans CJK SC"` (`deck_kit.js` default) and `font-family="Noto Sans CJK SC, Arial, sans-serif"` in SVGs.
- **Size floors:** Slide titles `26–44pt` bold (no trailing period, consistent position across content slides), card/section headers `15–20pt` bold, body `13.5–16pt` left-aligned, captions/footnotes `9.5–12pt` muted. Never shrink below floors to cram text — cut words, enlarge containers, or split slides.
- **Spacing & contrast:** `0.5"` minimum edge margins, `0.25"–0.5"` consistent gaps, strong text contrast, **no decorative accent edge stripes on cards and no underline bars beneath titles**, no warm beige defaults (`F5F5DC`, `FAF0E6`).

## QA (Required — never skip)

`python scripts/finalize.py output.pptx --out-dir drafts/qa` runs **Content QA** (`slide_text.py`), **Chart Rasterization** (`embed_chart_fallbacks.py` 300 DPI), **File QA** (`validate.py`), **150 DPI Per-Slide Rendering** (`soffice.py` + `pdftoppm -r 150`), and **Whole-Deck Color Overview** (`thumbnail.py`) in one step.

1. **Full-resolution slide-by-slide inspection (mandatory):** Call `read_file` on **every** printed 150 DPI `slide-*.jpg` **in parallel in a single step**. **NEVER lower `--dpi` below 150**, and **NEVER skip individual 150 DPI slide checks in favor of only the thumbnail grid**.
2. **Whole-deck color consistency sweep (mandatory):** Call `read_file` on `qa-overview*.jpg` (in the same parallel batch) to confirm unified palette & entity colors across all slides and SVGs.
3. **Check BOTH defects and visual craft:** text overflow/clipping/missing CJK glyphs, overlapping shapes/labels, footer collisions, cramped `<0.25"` gaps, awkward word/number wraps, low contrast, drifting titles/chart styles, flat/amateurish slides, or leftover placeholders.
4. **After fixes:** rerun `node build.js && python scripts/finalize.py output.pptx --out-dir drafts/qa`, then re-read **only the modified slides plus `qa-overview*.jpg`** in parallel and stop once clean.

## Dependencies

`pptxgenjs`, `sharp`, `react-icons`, `react`, `react-dom` (npm, preinstalled) · `python-pptx`, `Pillow`, `defusedxml`, `lxml` (pip, preinstalled) · LibreOffice (`scripts/office/soffice.py`) · `pdftoppm` (Poppler).
