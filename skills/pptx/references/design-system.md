# PPTX Visual Design System & Component Patterns

Use this reference whenever creating a new deck. The goal is **executive / design-studio polish** — layered depth, crisp typography, custom SVG+`sharp` infographics, publication-grade 300 DPI rasterized charts (`addChart()` + `embed_chart_fallbacks.py`), and flawless CJK rendering across PowerPoint, WPS, LibreOffice, macOS QuickLook, and Slack Web/iOS previews.

**Reuse `scripts/deck_kit.js` instead of rewriting boilerplate.** All 5 palettes, structured `LAYOUT_WIDE` slide layouts (named `title`/`subtitle`/`footer` placeholders + layout-level `slideNumber`), `pres.SchemeColor` theme-aware colors (`deck.scheme` / `deck.toSchemeColor`), QuickLook-safe opaque cards & KPI tiles, atmospheric dark cover backgrounds, SVG rasterizer, chart defaults, and `save()` (`writeFile` + `applyTheme`) live in `scripts/deck_kit.js`.

---

## 1. Canvas & 4-Layer Architecture (`LAYOUT_WIDE`: 13.333" × 7.5")

Structure every content slide on **four distinct visual layers** (never dump bare text and shapes onto flat `#FFFFFF`):

1. **Tinted Canvas (`lt2`)**: soft off-white/cool-gray slide background so cards pop cleanly without heavy borders.
2. **Elevated White Cards (`#FFFFFF`)**: crisp opaque `RECTANGLE` containers (`1pt` `#E2E8F0` border + subtle drop shadow — never native `ROUNDED_RECTANGLE` / `OVAL` / semi-transparent fills, see Section 4).
3. **Clear Typographic Hierarchy**:
   - **Kicker (`y = 0.30"`, `10.5pt` bold uppercase, `accent1`)**: 2–4 words (`01 · MARKET OVERVIEW`).
   - **Action Title (`y = 0.58"`, `26pt` bold, `dk1`, top-aligned)**: states the *takeaway*, not a generic label. Keep concise — ideally 1 line, at most 2 lines (`deck_kit.js` automatically selects a 2-line layout and shifts the subtitle and stage down when a title wraps).
   - **1-Line Subtitle (`y = 1.12"` on 1-line title / `1.56"` on 2-line title, `13pt` muted `accent6`)**: scope or key nuance.
   - **Main Stage (`x = 0.65"`, `y = 1.58"` / `2.02"`, `w = 12.03"`, `h = 5.14"` / `4.70"`)**: cards, charts, SVG diagrams, and KPI callouts with consistent `0.25"–0.35"` gaps.
   - **Footer (`y = 6.96"`, `10pt` muted `accent6`)**: left source note (on layout via `meta.footer` or per-slide `footer` placeholder); right layout-level `slideNumber`.
4. **Hero Accent Focus**: `accent1` (plus lighter `accent2` and tint `accent3`) carries 60–70% of chromatic weight; neutrals carry supporting elements; at most ONE contrast hue (`accent4` + tint `accent5`) marks the primary comparison counterpart.

---

## 2. Five Curated Studio Palettes (Single Source of Truth)

Pass the palette key (`"cobalt"`, `"editorial"`, `"indigo"`, `"slate"`, `"coral"`) to `createDeck(paletteKey, meta)` in `scripts/deck_kit.js`:

| Key | Palette | Best For | `dk1` | `lt1` | `dk2` | `lt2` | `accent1` | `accent2` | `accent3` | `accent4` | `accent5` | `accent6` |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| `cobalt` | **Executive Cobalt** (default) | Finance, VC, market sizing, exec reviews | `0F172A` | `FFFFFF` | `142642` | `F4F6FA` | `1D4ED8` | `5B8DEF` | `DBEAFE` | `E11D48` | `FFE4E6` | `64748B` |
| `editorial` | **Warm Editorial** | Consulting, consumer, retail, brand | `1C1917` | `FFFFFF` | `292524` | `F7F5F0` | `C2410C` | `D97745` | `FFEDD5` | `0F766E` | `CCFBF1` | `78716C` |
| `indigo` | **Midnight Indigo** | AI, SaaS, dev tools, product roadmap | `0B1120` | `FFFFFF` | `172038` | `F3F5FB` | `4338CA` | `737BE8` | `E0E7FF` | `0369A1` | `E0F2FE` | `64748B` |
| `slate` | **Botanical Slate** | Healthcare, climate, ops, ESG | `0B2923` | `FFFFFF` | `153E36` | `F4F7F5` | `0F766E` | `4B9B93` | `CCFBF1` | `B45309` | `FEF3C7` | `5C756E` |
| `coral` | **Graphite Coral** | Pitch decks, growth, marketing, design | `111827` | `FFFFFF` | `1F2937` | `F8F8FA` | `BE123C` | `DF5E79` | `FFE4E6` | `4338CA` | `E0E7FF` | `6B7280` |

Allowed neutrals: `334155`, `475569`, `94A3B8`, `CBD5E1`, `E2E8F0`, `F1F5F9`, `0A1628`.

### 2.1 Color Governance & Entity Color Lock (Hard Rules)

1. **One Dominant Hue + Neutrals + At Most One Contrast Hue**: never introduce ad-hoc chromatic colors outside `deck.colors` (e.g., stray amber/teal on a Cobalt deck). `validate.py` fails on any off-theme non-neutral color in slides or charts.
2. **Lock Entity Colors Upfront**: define one `ENTITY_COLOR` map before Slide 1 (e.g. `A = colors.accent1`, `B = colors.accent4`, `C = colors.accent2`) and keep that mapping identical across every slide, chart, KPI card, badge, and SVG diagram.
3. **SVG Infographics Must Obey the Same Palette**: reference `deck.colors` and `deck.neutrals` inside custom SVG strings; never hardcode extra chromatic hues.

---

## 3. Quick Start with `scripts/deck_kit.js`

```js
const path = require("node:path");
const { createDeck } = require(path.join(SKILL_DIR, "scripts/deck_kit.js"));

async function main() {
  const deck = createDeck("cobalt", {
    title: "Annual Operations Review",
    footer: "Source: Internal operations log", // placed on the layout once
  });
  const { pres, colors, scheme } = deck;

  await deck.addCoverSlide({
    kicker: "OPERATIONS REVIEW",
    title: "Main Executive Headline",
    subtitle: "Scope and key headline finding in one line",
    chips: ["Metric 1", "Metric 2", "Metric 3"],
    meta: "Prepared from source data · 2025",
    sectionTitle: "Overview",
  });

  const { slide, stage } = deck.addContentSlide({
    kicker: "01 · SUMMARY",
    title: "Action takeaway stating the conclusion",
    subtitle: "Supporting nuance or scope",
    sectionTitle: "Findings",
  });

  deck.addKpiCard(slide, {
    x: stage.x, y: stage.y, w: 3.8, h: 1.5,
    label: "TOTAL EVENTS", value: "128", delta: "-14% vs prior period",
    accent: scheme.accent1,
  });

  const chartBox = deck.addCard(slide, {
    x: stage.x, y: stage.y + 1.75, w: 7.8, h: 3.35, title: "Trend by Quarter",
  });
  slide.addChart(pres.charts.BAR, [{ name: "Count", labels: ["Q1", "Q2", "Q3", "Q4"], values: [30, 38, 28, 32] }], {
    x: chartBox.x, y: chartBox.y, w: chartBox.w, h: chartBox.h,
    ...deck.chartOptions({ barDir: "col", chartColors: [colors.accent1] }),
  });

  await deck.addClosingSlide({
    kicker: "RECOMMENDATIONS",
    title: "Four prioritized actions",
    items: [
      { title: "Action 1", body: "Concrete owner, scope, and measurable impact." },
      { title: "Action 2", body: "Concrete owner, scope, and measurable impact." },
    ],
    sectionTitle: "Next Steps",
  });

  await deck.save("outputs/deck.pptx"); // writes PPTX and applies THEME + CJK font slots
}
main().catch((err) => { console.error(err); process.exit(1); });
```

Available helpers on `deck`: `pres`, `theme`, `colors`, `scheme` (`pres.SchemeColor`), `neutrals`, `stage`, `toSchemeColor(val)`, `cardShadow()`, `svgToDataUri(svg)`, `escapeSvgText(str)`, `renderDarkCoverBg(opts)`, `addCard(slide, opts)`, `addKpiCard(slide, opts)`, `addBadge(slide, opts)`, `addCoverSlide(opts)`, `addDividerSlide(opts)`, `addContentSlide(opts)`, `addClosingSlide(opts)`, `chartOptions(overrides)`, `save(fileName)`.

---

## 4. Apple QuickLook & Custom Diagram Rules

- **Native cards, panels, and badges**: ALWAYS use **opaque `pres.shapes.RECTANGLE`** (`deck.addCard`, `deck.addKpiCard`, `deck.addBadge`) — Apple QuickLook's `OfficeImport.framework` can bleed native `ROUNDED_RECTANGLE`, `OVAL`, or semi-transparent vector shapes onto adjacent slides.
- **Never add accent edge stripes on cards or underline bars beneath titles.**
- **Custom diagrams & infographics** (bubble charts, flowcharts, funnels, architecture maps): compose crisp 2×–3× SVG using `font-family="Noto Sans CJK SC, Arial, sans-serif"`, rasterize via `await deck.svgToDataUri(svg)`, and insert via `slide.addImage({ data, x, y, w, h, altText })` with meaningful `altText`.

---

## 5. CJK Typography & Layout Rhythm

- `deck_kit.js` sets `eaHeadFontFace` and `eaBodyFontFace` to `"Noto Sans CJK SC"` by default, and `deck.save()` runs `applyTheme()` to write them into `theme1.xml` and mirror `+mj-ea`/`+mn-ea` onto chart runs.
- Keep copy scannable (max 12–18 CJK chars or concise phrase per card title; 1–2 short lines per card body; details in footer or speaker notes).
- **Never repeat the exact same layout on two consecutive content slides.** Alternate across: (1) dark atmospheric cover, (2) KPI row + visual/table below, (3) 65/35 chart + stacked insight cards, (4) dual side-by-side comparison cards, (5) full-width ranked horizontal bar chart, (6) custom SVG flow/architecture diagram, (7) chart + donut composition split, (8) dark atmospheric 2×2 closing action grid.
