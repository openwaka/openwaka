---
name: pptx
description: "Use this skill any time a .pptx or .potx file is involved in any way — as input, output, or both. This includes: creating slide decks, pitch decks, or presentations; reading, parsing, or extracting text from any .pptx or .potx file (even if the extracted content will be used elsewhere, like in an email or summary); editing, modifying, or updating existing presentations; combining or splitting slide files; working with templates (.potx), layouts, speaker notes, or comments. Trigger whenever the user mentions \"deck,\" \"slides,\" \"presentation,\" or references a .pptx or .potx filename, regardless of what they plan to do with the content afterward. If a .pptx or .potx file needs to be opened, created, or touched, use this skill."
allowed-tools: bash send_file
license: Complete terms in LICENSE.txt
---

# PPTX creation, editing, and analysis

**OpenWaka workspace.** Keep the initial bash working directory throughout. It may be a team or private workspace. Never switch to an assumed workspace path. Resolve scripts and references against the loaded skill directory, keeping inputs, `drafts/` and `outputs/` relative to the original chat directory. Work on a copy of any supplied deck. Use the installed Python 3 and Node.js tools.

## Workflow for new decks

1. **Read the design reference once.** Use a single bash call from the chat directory, replacing `<skill_dir>` with the skill directory supplied by Eve.
   ```bash
   pwd
   cat "<skill_dir>/references/design-system.md"
   mkdir -p outputs drafts
   ```
   The reference includes the card API. For ordinary slides, start building directly without searching the library. When the user has supplied the content in chat, choose a polished executive default and skip exploratory steps. For input files, inspect them and compute all metrics in one script.
2. **Build the deck using `scripts/deck_kit.js`.** Import `createDeck` from `scripts/deck_kit.js` (gives you the 5 curated palettes, structured `LAYOUT_WIDE` slide layouts with named `title`/`subtitle`/`footer` placeholders and layout-level `slideNumber`, unified `deck.fonts`, `pres.SchemeColor` theme-aware colors, QuickLook-safe `addKpiCard` / `addBulletCard` / `addTableCard` / `addChartCard` / `addCard` / `addBadge`, atmospheric dark SVG cover/divider/closing backgrounds, chart defaults, and `await deck.save("outputs/deck.pptx")` which strips empty placeholders + applies `THEME`). Use `addBulletCard`, `addTableCard`, and `addChartCard` instead of hand-coding card/table/chart wrappers so your build script stays short and clean.
   Adapt these calls in an async function. Vary the layout across content slides. Cover chips and closing items each have a four-item limit.
   ```js
   const { createDeck } = require("<skill_dir>/scripts/deck_kit.js")
   const deck = createDeck("cobalt", { title, footer })
   await deck.addCoverSlide({ title, subtitle })
   const { slide, stage } = deck.addContentSlide({ title: headline, subtitle: context })
   deck.addBulletCard(slide, { ...stage, title: topic, items: [{ lead, text }] })
   await deck.addClosingSlide({ kicker, title: takeaway, items: [{ title: action, body: detail }] })
   await deck.save("outputs/deck.pptx")
   ```
3. **Build, finalize and render in one bash call.** Run unpiped to preserve the exit code, image paths and extracted text. Wait for success before opening images.
   ```bash
   node build.js && python "<skill_dir>/scripts/finalize.py" outputs/deck.pptx --out-dir drafts/qa
   ```
   `finalize.py` runs the complete required pipeline in strict order and stops immediately on any failure, naming the failing step:
   `apply_theme` (when `--theme` is passed) → `embed_chart_fallbacks.py` (300 DPI chart rasterization for new decks; skipped when `--original` is passed so existing editable charts stay untouched) → `validate.py` → `soffice.py` PDF → `pdftoppm` 150 DPI per-slide JPEGs → `thumbnail.py` whole-deck color overview → `slide_text.py` content extraction, and prints every generated image path.
4. **Visual QA in one parallel turn.** Use the exact absolute paths printed by finalize, without listing or copying images. Call `read_file` on **all** printed 150 DPI `slide-*.jpg` files and `qa-overview*.jpg` **in parallel in a single step** (never read 2–3 slides per turn sequentially).
5. **Send a clean deck immediately** with `send_file` using the relative `outputs/` path, then reply briefly. If Visual or Content QA finds issues, fix all of them together in `build.js`, re-run `node build.js && python "<skill_dir>/scripts/finalize.py" outputs/deck.pptx --out-dir drafts/qa`, then `read_file` **only the modified slides plus `qa-overview*.jpg`** in parallel; repeat if any defects remain, and deliver with `send_file` once clean.

| Task | Approach |
|---|---|
| **Create** a new deck | Read `references/design-system.md` → explore data in 1 script → build with `scripts/deck_kit.js` → `python scripts/finalize.py deck.pptx --out-dir drafts/qa` → parallel 150 DPI `read_file` Visual QA |
| **Edit** an existing deck, or build from a template | unpack → edit `ppt/slides/slideN.xml` → zip → `python scripts/finalize.py out.pptx --original src.pptx --out-dir drafts/qa` |
| **Read** content | `python scripts/slide_text.py deck.pptx`; visual grid: `python scripts/thumbnail.py deck.pptx prefix` |

## Scripts

Paths are relative to this skill's directory. Everything else is plain Python, `node`, or shell.

| Script | What it does |
|---|---|
| `scripts/deck_kit.js` | Node helper module for structured `pptxgenjs` decks: 5 curated palettes (`PALETTES`), `createDeck(palette, meta)` with `defineSlideMaster()` layouts (named `title`/`subtitle`/`footer` placeholders + layout-level `slideNumber`), unified `deck.fonts`, `pres.SchemeColor` (`deck.scheme` / `deck.toSchemeColor`), `addCoverSlide`, `addDividerSlide`, `addContentSlide`, `addClosingSlide`, QuickLook-safe `addCard` / `addKpiCard` / `addBulletCard` / `addTableCard` / `addChartCard` / `addBadge`, `chartOptions()`, `svgToDataUri()`, and `save()` (strips empty slide placeholders + `applyTheme`). |
| `scripts/finalize.py deck.pptx [--theme theme.json] [--out-dir DIR] [--original src.pptx] [--keep-native-charts]` | **Preferred one-shot finalize & QA command.** Runs `apply_theme.js` (if `--theme`) → `embed_chart_fallbacks.py` (300 DPI `<p:pic>` chart rasterization on new decks; skipped with `--original` so template/existing editable charts are preserved) → `validate.py` → `soffice.py` PDF → `pdftoppm -r 150` slide JPEGs → `thumbnail.py` overview → `slide_text.py`, stopping on the first error and printing all image paths. |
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
- **Custom diagrams & infographics:** compose 2×–3× SVG (`font-family="Noto Sans CJK SC, Arial, sans-serif"`), rasterize with `await deck.svgToDataUri(svg)`, and insert via `addImage({ data, ..., altText })` — never crude `OVAL` + `LINE` primitives.
- **Native charts opt-in only:** pass `--keep-native-charts` (and `validate.py --allow-native-charts`) only when the user explicitly requests PowerPoint-editable native charts, and note in your reply that Slack inline preview may show blank chart regions in native mode.

### Structured decks (built in via `deck_kit.js`)

Build every new deck as a structured deck (theme + layouts + named placeholders + scheme colors + sections) so it can be restyled in one place and edited cleanly in PowerPoint:

- **`deck_kit.js` handles this automatically:** `createDeck(palette, { title, footer })` sets `pres.theme`, defines layouts (`STUDIO_COVER`, `STUDIO_CONTENT`, `STUDIO_DIVIDER`, `STUDIO_CLOSING`) with named `title`/`subtitle`/`footer` placeholders and layout-level `slideNumber` (and layout-level footer when `meta.footer` is set), uses `pres.SchemeColor` (`deck.scheme` / `deck.toSchemeColor()`) for theme-aware shapes and text, registers `pres.addSection` via `sectionTitle`, and runs `applyTheme()` in `deck.save()` (writing `theme1.xml` colors + `Noto Sans CJK SC` East Asian slots + chart `"+mn-ea"`/`"+mj-ea"`).
- **When adding custom elements on top of a layout:** use `deck.scheme` (`pres.SchemeColor`) for theme colors and `deck.fonts.head` / `deck.fonts.body` for every custom text element (never mix hardcoded font names onto individual shapes — to use a different font pair, pass `headFontFace` / `bodyFontFace` to `createDeck()` once so the whole deck stays unified), give every shape an `objectName`, keep hex-only options (`valGridLine.color`, `catGridLine.color`, `shadow.color`, multi-color `chartColors`/`invertedColors`) as 6-digit hex from `deck.colors`, and remember `defineSlideMaster()` creates a slide *layout* (call them layouts when talking to the user).
- **Placeholder sizing caveats:** only `title`, `body`, and `chart` placeholders fill by name alone — `addImage({ placeholder })` also needs `w`/`h`, and `addTable({ placeholder })` needs `w` (plus `x`, `y`, `autoPageSlideStartY`, and `slide.newAutoPagedSlides` when auto-paging).

## Editing existing decks and templates

Inspect template layouts first with `python scripts/thumbnail.py template.pptx template-thumbs` (copy `.potx` to `.pptx` first for `thumbnail.py`) + `python scripts/slide_text.py template.pptx`, then unpack, do all structural edits (`add_slide.py`, `<p:sldIdLst>`, `clean.py`) **before** editing slide XML, rezip from inside `unpacked/`, and run `python scripts/finalize.py out.pptx --original template.pptx --out-dir drafts/qa` (`--original` preserves existing editable charts and baselines XSD schema checks against the template):

```bash
python3 -c "import sys,zipfile; zipfile.ZipFile(sys.argv[1]).extractall('unpacked')" deck.pptx
python scripts/add_slide.py unpacked/ slide2.xml --after slide2.xml
# edit <p:sldIdLst> in ppt/presentation.xml, then:
python scripts/clean.py unpacked/
# edit ppt/slides/slideN.xml using defusedxml.minidom (never xml.etree.ElementTree)
(cd unpacked && rm -f ../out.pptx && zip -XrDy ../out.pptx .)
python scripts/finalize.py out.pptx --original deck.pptx --out-dir drafts/qa
```

- Pass `-o out.pptx` when calling `add_slide.py` on a `.pptx` directly, or it overwrites in place. Duplicated slides share chart/SmartArt/embedded-object parts.
- If using `python-pptx`: it cannot duplicate slides, `text_frame.text = "..."` collapses runs (assign `run.text` instead), and `add_picture` cannot read SVG/EMF template art.
- Legacy `.ppt` must be converted first via `python scripts/office/soffice.py --headless --convert-to pptx file.ppt`. Keep `.potx` extension on `.potx` template outputs.
- When filling templates: delete unused slot groups completely (and delete `<p:timing>` if deleting an animated shape, or PowerPoint offers to repair the deck); use one `<a:p>` per list item; inherit bullets from the layout (never literal `•`); add `xml:space="preserve"` on `<a:t>` with leading/trailing spaces; grep `slide_text.py` output for leftover placeholders (`\bx{3,}\b|lorem|ipsum|\bTODO|\[insert|this.*(page|slide).*layout`).

## Deck design & typography rules

Read `references/design-system.md` for the 5 studio palettes, 4-layer card layout, entity color lock, SVG diagram recipes, and layout rhythm. Key rules:

- **One message per slide**, pyramid flow (headline takeaway up front), tailored to audience/use (live talk ~1.5–2 min/slide vs offline pre-read), varied layouts across consecutive slides, visual anchor (chart, SVG infographic, table, or KPI cards) on every slide — never flat-white text-only walls or half-styled decks.
- **Decks that analyze data** end on the findings, not only on actions. The closing slide repeats the main figures: the top three with their numbers, and how the compared groups differ. Every recommendation names the figure it answers. Show the exact values beside each chart. State once, in a caption, how the figures were calculated and which records were left out. Leave out estimates that the source cannot confirm.
- **Safe Latin fonts & single-deck font consistency** (true-to-width in LibreOffice QA and Office): **Arial, Calibri, Cambria, Times New Roman, Courier New, Bookman Old Style, Century Schoolbook**. Always use `deck.fonts.head` and `deck.fonts.body` for custom text so every slide shares one font system (to pair a safe serif header like `Cambria` with `Calibri` body, set `{ headFontFace: "Cambria", bodyFontFace: "Calibri" }` once in `createDeck()` — never mix different font names ad hoc across slides). Never default to Aptos; avoid QA-unreliable fonts (Georgia, Trebuchet MS, Impact, Arial Black, Garamond, Consolas, Palatino Linotype, Calibri Light) where text fit matters (if the user explicitly requests one, leave ~10% container slack).
- **Chinese / CJK decks:** keep `eaHeadFontFace`/`eaBodyFontFace: "Noto Sans CJK SC"` (`deck_kit.js` default) and `font-family="Noto Sans CJK SC, Arial, sans-serif"` in SVGs.
- **Size floors:** Cover/divider titles `36–44pt` bold, content action titles `26pt+` bold (keep concise — ideally 1 line, at most 2 lines; no trailing period; consistent position/font/size across content slides; `deck_kit.js` automatically switches `addContentSlide` / `addClosingSlide` to a 2-line layout and shifts subtitle/stage down when a title wraps), section headers `20–24pt` bold (card titles `15–20pt` bold), body text `14–16pt` left-aligned (never centered), captions/footnotes `10–12pt` muted. Never shrink below the floors (`14pt` body, `10pt` caption) in a new deck — cut words, enlarge containers, or split slides instead (when editing a template, match its sizes).
- **Spacing, alignment & visual discipline:** `0.5"` minimum edge margins, consistent `0.3"–0.5"` gaps (`0.25"+` minimum), strong text/icon contrast, consistent chart label styles across the deck, **NEVER underline bars beneath titles and NEVER decorative color bars / edge accent stripes / single-side borders on cards or slides**, no warm cream/beige defaults (`F5F5DC`, `FAF0E6`, `FAEBD7`, `FFF8E1`).

## QA (Required — never skip)

`python scripts/finalize.py output.pptx --out-dir drafts/qa` runs **Content QA** (`slide_text.py`), **Chart Rasterization** (`embed_chart_fallbacks.py` 300 DPI for new decks), **File QA** (`validate.py`), **150 DPI Per-Slide Rendering** (`soffice.py` + `pdftoppm -r 150`), and **Whole-Deck Color Overview** (`thumbnail.py`) in one step.

1. **Full-resolution slide-by-slide inspection (mandatory):** Call `read_file` on **every** printed 150 DPI `slide-*.jpg` **in parallel in a single step**. **NEVER lower `--dpi` below 150**, and **NEVER skip individual 150 DPI slide checks in favor of only the thumbnail grid**.
2. **Whole-deck color consistency sweep (mandatory):** Call `read_file` on `qa-overview*.jpg` (in the same parallel batch) to confirm unified palette & entity colors across all slides and SVGs.
3. **Check BOTH defects and visual craft:** text overflow/clipping/missing CJK glyphs, overlapping shapes/labels, footer collisions, cramped `<0.25"` gaps or `<0.5"` edge margins, awkward word/number wraps (`"26"` / `"M"`), misaligned columns, low contrast, drifting titles/chart styles, flat/empty/amateurish slides, or leftover placeholders.
4. **After fixes:** rerun `node build.js && python "<skill_dir>/scripts/finalize.py" output.pptx --out-dir drafts/qa`, then re-read **only the modified slides plus `qa-overview*.jpg`** in parallel; repeat until clean.

## Dependencies

`pptxgenjs`, `sharp`, `react-icons`, `react`, `react-dom` (npm, preinstalled) · `python-pptx`, `Pillow`, `defusedxml`, `lxml` (pip, preinstalled) · LibreOffice (`scripts/office/soffice.py`) · `pdftoppm` (Poppler).
