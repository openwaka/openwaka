"use strict";

/**
 * Reusable PPTX design system & structured-deck helpers for PptxGenJS.
 *
 * Encapsulates the five curated studio palettes, structured slide layouts with named
 * title/subtitle/footer placeholders and layout-level slide numbers, pres.SchemeColor
 * theme-aware colors, QuickLook-safe opaque cards & KPI tiles, cached sharp-rendered
 * SVG cover/divider backdrops, palette-safe chart defaults, and save()+applyTheme().
 *
 * Usage:
 *   const { createDeck, PALETTES } = require("<skill_dir>/scripts/deck_kit.js");
 *   const deck = createDeck("cobalt", { title: "Q3 Review", footer: "Source: Operations log" });
 *   await deck.addCoverSlide({ kicker: "Q3 REVIEW", title: "...", subtitle: "..." });
 *   const { slide, stage } = deck.addContentSlide({ kicker: "01 · OVERVIEW", title: "..." });
 *   deck.addKpiCard(slide, { x: stage.x, y: stage.y, w: 3.8, h: 1.5, label: "Revenue", value: "$4.2M", delta: "+18% YoY" });
 *   await deck.save("outputs/deck.pptx");
 */

const fs = require("node:fs");
const { applyTheme } = require("./apply_theme.js");

function requirePreinstalled(name) {
  try {
    return require(name);
  } catch {
    throw new Error(`Module "${name}" is not available from ${__filename}. Run with NODE_PATH pointing to the installed node_modules folder.`);
  }
}

function loadJSZip() {
  try {
    return require(require.resolve("jszip", { paths: [require.resolve("pptxgenjs")] }));
  } catch {
    throw new Error(`pptxgenjs and its bundled jszip are not available from ${__filename}. Run with NODE_PATH pointing to the installed node_modules folder.`);
  }
}

// Exact Arial Bold / Liberation Sans Bold advance widths (thousandths of an em) for ASCII 32..126.
const ARIAL_BOLD_ASCII_EM = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611,
  975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556,
  333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611,
  611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
];
const CJK_WIDE_RE = /[\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFFEF]/;

function charEmWidth(ch) {
  const code = ch.charCodeAt(0);
  if (code >= 32 && code <= 126) return ARIAL_BOLD_ASCII_EM[code - 32] / 1000;
  if (ch === "\u2014") return 1.0;
  if (ch === "\u2013") return 0.556;
  if (ch === "\u00B7") return 0.333;
  if (CJK_WIDE_RE.test(ch)) return 1.0;
  return 0.58;
}

function estimateTitleLines(text, boxWidthInches, fontSizePt) {
  const raw = String(text || "").trim();
  if (!raw) return 1;
  // Simulate word-boundary line wrapping using Arial Bold / Liberation Sans Bold metrics
  // (with 2% slack for kerning / subtle font differences so 1-line titles never falsely wrap).
  const maxWidthPt = boxWidthInches * 72 * 0.98;
  const spaceW = (ARIAL_BOLD_ASCII_EM[0] / 1000) * fontSizePt;
  let totalLines = 0;

  for (const para of raw.split(/\r?\n/)) {
    const trimmed = para.trim();
    if (!trimmed) {
      totalLines += 1;
      continue;
    }
    const tokens = [];
    let buf = "";
    const flush = () => {
      if (buf) {
        tokens.push(buf);
        buf = "";
      }
    };
    for (const ch of trimmed) {
      if (/\s/.test(ch)) {
        flush();
        if (tokens.length && tokens[tokens.length - 1] !== " ") tokens.push(" ");
      } else if (CJK_WIDE_RE.test(ch)) {
        flush();
        tokens.push(ch);
      } else {
        buf += ch;
      }
    }
    flush();

    let lines = 1;
    let lineW = 0;
    for (const tok of tokens) {
      if (tok === " ") {
        if (lineW > 0) lineW += spaceW;
        continue;
      }
      let tokW = 0;
      for (const ch of tok) tokW += charEmWidth(ch) * fontSizePt;
      if (lineW === 0) {
        if (tokW <= maxWidthPt) {
          lineW = tokW;
        } else {
          let cur = 0;
          for (const ch of tok) {
            const cw = charEmWidth(ch) * fontSizePt;
            if (cur > 0 && cur + cw > maxWidthPt) {
              lines += 1;
              cur = cw;
            } else {
              cur += cw;
            }
          }
          lineW = cur;
        }
      } else if (lineW + tokW <= maxWidthPt) {
        lineW += tokW;
      } else {
        lines += 1;
        lineW = tokW;
      }
    }
    totalLines += lines;
  }
  return totalLines;
}

function isEmptyPlaceholderShape(spXml) {
  if (!/<p:ph\b/.test(spXml)) return false;
  if (/<a:fld\b/.test(spXml)) return false;
  if (/\br:(?:id|embed|link)=/.test(spXml)) return false;
  const textTags = spXml.match(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g) || [];
  for (const tag of textTags) {
    const inner = tag.replace(/^<a:t(?:\s[^>]*)?>/, "").replace(/<\/a:t>$/, "");
    if (inner.trim().length > 0) return false;
  }
  return true;
}

function stripStrayMidParagraphPPr(xml) {
  // PptxGenJS emits a duplicate <a:pPr><a:buNone/></a:pPr> before continuation runs inside the same <a:p>.
  // In OOXML, <a:pPr> is only valid as the first child of <a:p>; stripping stray mid-paragraph <a:pPr>
  // keeps multi-run bullet paragraphs valid and prevents LibreOffice/PowerPoint from dropping bullets.
  return xml.replace(/<a:p\b[^>]*>[\s\S]*?<\/a:p>/g, (paraXml) => {
    const firstRunIdx = paraXml.search(/<a:(?:r|br|fld)\b/);
    if (firstRunIdx === -1) return paraXml;
    const head = paraXml.slice(0, firstRunIdx);
    const tail = paraXml
      .slice(firstRunIdx)
      .replace(/<a:pPr(?:\s[^>]*)?\/>|<a:pPr(?:\s[^>]*)?>[\s\S]*?<\/a:pPr>/g, "");
    return head + tail;
  });
}

async function normalizeSlideXml(fileName) {
  const JSZip = loadJSZip();
  const zip = await JSZip.loadAsync(fs.readFileSync(fileName));
  let changed = false;
  for (const [name, entry] of Object.entries(zip.files)) {
    if (entry.dir || !/^ppt\/slides\/slide\d+\.xml$/.test(name)) continue;
    const xml = await entry.async("string");
    let updated = xml.replace(/<p:sp\b[\s\S]*?<\/p:sp>/g, (spXml) =>
      isEmptyPlaceholderShape(spXml) ? "" : spXml
    );
    updated = stripStrayMidParagraphPPr(updated);
    if (updated !== xml) {
      zip.file(name, updated);
      changed = true;
    }
  }
  if (changed) {
    const buf = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
    fs.writeFileSync(fileName, buf);
  }
}

const SLIDE_W = 13.333;
const SLIDE_H = 7.5;
const STAGE = Object.freeze({ x: 0.65, y: 1.62, w: 12.03, h: 5.10 });
const NEUTRALS = Object.freeze({
  inkSecondary: "334155",
  inkMuted: "475569",
  slate400: "94A3B8",
  borderStrong: "CBD5E1",
  border: "E2E8F0",
  surfaceSubtle: "F1F5F9",
  darkBackdrop: "0A1628",
});

const PALETTES = Object.freeze({
  cobalt: Object.freeze({
    name: "Executive Cobalt",
    headFontFace: "Arial",
    bodyFontFace: "Arial",
    eaHeadFontFace: "Noto Sans CJK SC",
    eaBodyFontFace: "Noto Sans CJK SC",
    colors: Object.freeze({
      dk1: "0F172A", lt1: "FFFFFF", dk2: "142642", lt2: "F4F6FA",
      accent1: "1D4ED8", accent2: "5B8DEF", accent3: "DBEAFE",
      accent4: "E11D48", accent5: "FFE4E6", accent6: "64748B",
      hlink: "1D4ED8", folHlink: "64748B",
    }),
  }),
  editorial: Object.freeze({
    name: "Warm Editorial",
    headFontFace: "Arial",
    bodyFontFace: "Arial",
    eaHeadFontFace: "Noto Sans CJK SC",
    eaBodyFontFace: "Noto Sans CJK SC",
    colors: Object.freeze({
      dk1: "1C1917", lt1: "FFFFFF", dk2: "292524", lt2: "F7F5F0",
      accent1: "C2410C", accent2: "D97745", accent3: "FFEDD5",
      accent4: "0F766E", accent5: "CCFBF1", accent6: "78716C",
      hlink: "C2410C", folHlink: "78716C",
    }),
  }),
  indigo: Object.freeze({
    name: "Midnight Indigo",
    headFontFace: "Arial",
    bodyFontFace: "Arial",
    eaHeadFontFace: "Noto Sans CJK SC",
    eaBodyFontFace: "Noto Sans CJK SC",
    colors: Object.freeze({
      dk1: "0B1120", lt1: "FFFFFF", dk2: "172038", lt2: "F3F5FB",
      accent1: "4338CA", accent2: "737BE8", accent3: "E0E7FF",
      accent4: "0369A1", accent5: "E0F2FE", accent6: "64748B",
      hlink: "4338CA", folHlink: "64748B",
    }),
  }),
  slate: Object.freeze({
    name: "Botanical Slate",
    headFontFace: "Arial",
    bodyFontFace: "Arial",
    eaHeadFontFace: "Noto Sans CJK SC",
    eaBodyFontFace: "Noto Sans CJK SC",
    colors: Object.freeze({
      dk1: "0B2923", lt1: "FFFFFF", dk2: "153E36", lt2: "F4F7F5",
      accent1: "0F766E", accent2: "4B9B93", accent3: "CCFBF1",
      accent4: "B45309", accent5: "FEF3C7", accent6: "5C756E",
      hlink: "0F766E", folHlink: "5C756E",
    }),
  }),
  coral: Object.freeze({
    name: "Graphite Coral",
    headFontFace: "Arial",
    bodyFontFace: "Arial",
    eaHeadFontFace: "Noto Sans CJK SC",
    eaBodyFontFace: "Noto Sans CJK SC",
    colors: Object.freeze({
      dk1: "111827", lt1: "FFFFFF", dk2: "1F2937", lt2: "F8F8FA",
      accent1: "BE123C", accent2: "DF5E79", accent3: "FFE4E6",
      accent4: "4338CA", accent5: "E0E7FF", accent6: "6B7280",
      hlink: "BE123C", folHlink: "6B7280",
    }),
  }),
});

const PALETTE_ALIASES = new Map([
  ["cobalt", "cobalt"],
  ["executive cobalt", "cobalt"],
  ["editorial", "editorial"],
  ["warm editorial", "editorial"],
  ["indigo", "indigo"],
  ["midnight indigo", "indigo"],
  ["slate", "slate"],
  ["botanical slate", "slate"],
  ["coral", "coral"],
  ["graphite coral", "coral"],
]);

function getTheme(themeOrName = "cobalt", overrides = {}) {
  let base;
  if (typeof themeOrName === "string") {
    const key = PALETTE_ALIASES.get(themeOrName.trim().toLowerCase());
    if (!key) {
      throw new Error(`Unknown palette "${themeOrName}". Available: ${Object.keys(PALETTES).join(", ")}`);
    }
    base = PALETTES[key];
  } else if (themeOrName && typeof themeOrName === "object" && themeOrName.colors) {
    base = themeOrName;
  } else {
    throw new Error("themeOrName must be a palette key or a theme object with .colors");
  }
  return {
    name: overrides.name || base.name,
    headFontFace: overrides.headFontFace || base.headFontFace || "Arial",
    bodyFontFace: overrides.bodyFontFace || base.bodyFontFace || "Arial",
    eaHeadFontFace: overrides.eaHeadFontFace || base.eaHeadFontFace || "Noto Sans CJK SC",
    eaBodyFontFace: overrides.eaBodyFontFace || base.eaBodyFontFace || "Noto Sans CJK SC",
    colors: { ...base.colors, ...(overrides.colors || {}) },
  };
}

function cardShadow(color = "0F172A") {
  return {
    type: "outer",
    blur: 10,
    offset: 3,
    angle: 90,
    color: String(color).replace(/^#/, ""),
    opacity: 0.06,
  };
}

async function svgToDataUri(svg) {
  const sharp = requirePreinstalled("sharp");
  const buf = await sharp(Buffer.from(svg)).png({ compressionLevel: 9 }).toBuffer();
  return "image/png;base64," + buf.toString("base64");
}

function escapeSvgText(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escapeXmlEntity(text) {
  return String(text).replace(/&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[0-9a-fA-F]+;)/g, "&amp;");
}

async function renderDarkCoverBg({ bg = "#0A1628", glow1 = "#1D4ED8", glow2 = "#5B8DEF" } = {}) {
  const norm = (hex) => (hex.startsWith("#") ? hex : `#${hex}`);
  const cBg = norm(bg);
  const cG1 = norm(glow1);
  const cG2 = norm(glow2);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080">
  <defs>
    <radialGradient id="g1" cx="82%" cy="22%" r="55%">
      <stop offset="0%" stop-color="${cG1}" stop-opacity="0.32"/>
      <stop offset="100%" stop-color="${cBg}" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="g2" cx="18%" cy="88%" r="48%">
      <stop offset="0%" stop-color="${cG2}" stop-opacity="0.22"/>
      <stop offset="100%" stop-color="${cBg}" stop-opacity="0"/>
    </radialGradient>
    <pattern id="dots" width="40" height="40" patternUnits="userSpaceOnUse">
      <circle cx="2" cy="2" r="1.2" fill="#94A3B8" fill-opacity="0.14"/>
    </pattern>
  </defs>
  <rect width="1920" height="1080" fill="${cBg}"/>
  <rect width="1920" height="1080" fill="url(#dots)"/>
  <rect width="1920" height="1080" fill="url(#g1)"/>
  <rect width="1920" height="1080" fill="url(#g2)"/>
  <circle cx="1580" cy="240" r="320" fill="none" stroke="#94A3B8" stroke-opacity="0.09" stroke-width="1.5"/>
  <circle cx="1580" cy="240" r="460" fill="none" stroke="#94A3B8" stroke-opacity="0.05" stroke-width="1"/>
</svg>`;
  return svgToDataUri(svg);
}

function createDeck(themeOrName = "cobalt", meta = {}) {
  const PptxGenJS = requirePreinstalled("pptxgenjs");
  const themeOverrides = {
    ...(meta.themeOverrides || {}),
    ...(meta.headFontFace ? { headFontFace: meta.headFontFace } : {}),
    ...(meta.bodyFontFace ? { bodyFontFace: meta.bodyFontFace } : {}),
    ...(meta.eaHeadFontFace ? { eaHeadFontFace: meta.eaHeadFontFace } : {}),
    ...(meta.eaBodyFontFace ? { eaBodyFontFace: meta.eaBodyFontFace } : {}),
  };
  const theme = getTheme(themeOrName, themeOverrides);
  const colors = theme.colors;
  const fonts = Object.freeze({
    head: theme.headFontFace,
    body: theme.bodyFontFace,
    eaHead: theme.eaHeadFontFace,
    eaBody: theme.eaBodyFontFace,
  });

  const pres = new PptxGenJS();
  const C = pres.SchemeColor;
  pres.layout = "LAYOUT_WIDE";
  pres.theme = { headFontFace: theme.headFontFace, bodyFontFace: theme.bodyFontFace };
  if (meta.title) pres.title = String(meta.title);
  if (meta.subject) pres.subject = String(meta.subject);
  if (meta.author) pres.author = String(meta.author);
  if (meta.company) pres.company = escapeXmlEntity(meta.company);

  // Map palette hex values to pres.SchemeColor slots so theme-aware fills/text
  // always emit <a:schemeClr> (and re-theme cleanly in PowerPoint).
  const hexToScheme = new Map([
    [colors.dk1.toUpperCase(), C.text1],
    [colors.lt1.toUpperCase(), C.background1],
    [colors.dk2.toUpperCase(), C.text2],
    [colors.lt2.toUpperCase(), C.background2],
    [colors.accent1.toUpperCase(), C.accent1],
    [colors.accent2.toUpperCase(), C.accent2],
    [colors.accent3.toUpperCase(), C.accent3],
    [colors.accent4.toUpperCase(), C.accent4],
    [colors.accent5.toUpperCase(), C.accent5],
    [colors.accent6.toUpperCase(), C.accent6],
  ]);
  const schemeValues = new Set(Object.values(C));

  function toSchemeColor(value, fallback = C.text1) {
    if (!value) return fallback;
    if (schemeValues.has(value)) return value;
    const key = String(value).replace(/^#/, "").toUpperCase();
    return hexToScheme.get(key) || key;
  }

  const defaultFooter = meta.footer ? String(meta.footer) : "";

  function makeContentObjects({ titleH, subtitleY }) {
    return [
      {
        placeholder: {
          options: {
            name: "title",
            type: "title",
            x: STAGE.x,
            y: 0.58,
            w: STAGE.w,
            h: titleH,
            fontFace: theme.headFontFace,
            fontSize: 26,
            bold: true,
            color: C.text1,
            align: "left",
            valign: "top",
            margin: 0,
          },
          text: "",
        },
      },
      {
        placeholder: {
          options: {
            name: "subtitle",
            type: "body",
            x: STAGE.x,
            y: subtitleY,
            w: STAGE.w,
            h: 0.34,
            fontFace: theme.bodyFontFace,
            fontSize: 13,
            color: C.accent6,
            align: "left",
            valign: "top",
            margin: 0,
          },
          text: "",
        },
      },
      ...(defaultFooter
        ? [
            {
              text: {
                text: defaultFooter,
                options: {
                  x: STAGE.x,
                  y: 6.96,
                  w: 10.6,
                  h: 0.28,
                  fontFace: theme.bodyFontFace,
                  fontSize: 10,
                  color: C.accent6,
                  align: "left",
                  margin: 0,
                },
              },
            },
          ]
        : [
            {
              placeholder: {
                options: {
                  name: "footer",
                  type: "body",
                  x: STAGE.x,
                  y: 6.96,
                  w: 10.6,
                  h: 0.28,
                  fontFace: theme.bodyFontFace,
                  fontSize: 10,
                  color: C.accent6,
                  align: "left",
                  margin: 0,
                },
                text: "",
              },
            },
          ]),
    ];
  }

  const contentSlideNumber = {
    x: 11.4,
    y: 6.96,
    w: 1.28,
    h: 0.28,
    fontFace: theme.bodyFontFace,
    fontSize: 10,
    color: C.accent6,
    align: "right",
  };

  pres.defineSlideMaster({
    title: "STUDIO_CONTENT",
    background: { color: C.background2 },
    objects: makeContentObjects({ titleH: 0.48, subtitleY: 1.12 }),
    slideNumber: { ...contentSlideNumber },
  });

  pres.defineSlideMaster({
    title: "STUDIO_CONTENT_2L",
    background: { color: C.background2 },
    objects: makeContentObjects({ titleH: 0.92, subtitleY: 1.56 }),
    slideNumber: { ...contentSlideNumber },
  });

  function makeCoverObjects({ titleY, titleH, subtitleY }) {
    return [
      {
        placeholder: {
          options: {
            name: "title",
            type: "title",
            x: 0.85,
            y: titleY,
            w: 11.4,
            h: titleH,
            fontFace: theme.headFontFace,
            fontSize: 44,
            bold: true,
            color: C.background1,
            align: "left",
            valign: "top",
            margin: 0,
          },
          text: "",
        },
      },
      {
        placeholder: {
          options: {
            name: "subtitle",
            type: "body",
            x: 0.85,
            y: subtitleY,
            w: 10.6,
            h: 0.95,
            fontFace: theme.bodyFontFace,
            fontSize: 18,
            color: NEUTRALS.borderStrong,
            align: "left",
            valign: "top",
            lineSpacingMultiple: 1.25,
            margin: 0,
          },
          text: "",
        },
      },
    ];
  }

  pres.defineSlideMaster({
    title: "STUDIO_COVER",
    background: { color: C.text2 },
    objects: makeCoverObjects({ titleY: 2.05, titleH: 0.86, subtitleY: 3.06 }),
  });

  pres.defineSlideMaster({
    title: "STUDIO_COVER_2L",
    background: { color: C.text2 },
    objects: makeCoverObjects({ titleY: 1.88, titleH: 1.66, subtitleY: 3.70 }),
  });

  pres.defineSlideMaster({
    title: "STUDIO_DIVIDER",
    background: { color: C.text2 },
    objects: [
      {
        placeholder: {
          options: {
            name: "title",
            type: "title",
            x: 0.85,
            y: 2.82,
            w: 11.4,
            h: 1.35,
            fontFace: theme.headFontFace,
            fontSize: 40,
            bold: true,
            color: C.background1,
            align: "left",
            valign: "bottom",
            margin: 0,
          },
          text: "",
        },
      },
      {
        placeholder: {
          options: {
            name: "subtitle",
            type: "body",
            x: 0.85,
            y: 4.30,
            w: 10.6,
            h: 0.85,
            fontFace: theme.bodyFontFace,
            fontSize: 16,
            color: NEUTRALS.borderStrong,
            align: "left",
            valign: "top",
            margin: 0,
          },
          text: "",
        },
      },
    ],
  });

  function makeClosingObjects({ titleH, subtitleY }) {
    return [
      {
        placeholder: {
          options: {
            name: "title",
            type: "title",
            x: STAGE.x,
            y: 0.66,
            w: STAGE.w,
            h: titleH,
            fontFace: theme.headFontFace,
            fontSize: 28,
            bold: true,
            color: C.background1,
            align: "left",
            valign: "top",
            margin: 0,
          },
          text: "",
        },
      },
      {
        placeholder: {
          options: {
            name: "subtitle",
            type: "body",
            x: STAGE.x,
            y: subtitleY,
            w: STAGE.w,
            h: 0.34,
            fontFace: theme.bodyFontFace,
            fontSize: 14,
            color: NEUTRALS.borderStrong,
            align: "left",
            valign: "top",
            margin: 0,
          },
          text: "",
        },
      },
      ...(defaultFooter
        ? [
            {
              text: {
                text: defaultFooter,
                options: {
                  x: STAGE.x,
                  y: 6.96,
                  w: 10.6,
                  h: 0.28,
                  fontFace: theme.bodyFontFace,
                  fontSize: 10,
                  color: NEUTRALS.slate400,
                  align: "left",
                  margin: 0,
                },
              },
            },
          ]
        : [
            {
              placeholder: {
                options: {
                  name: "footer",
                  type: "body",
                  x: STAGE.x,
                  y: 6.96,
                  w: 10.6,
                  h: 0.28,
                  fontFace: theme.bodyFontFace,
                  fontSize: 10,
                  color: NEUTRALS.slate400,
                  align: "left",
                  margin: 0,
                },
                text: "",
              },
            },
          ]),
    ];
  }

  pres.defineSlideMaster({
    title: "STUDIO_CLOSING",
    background: { color: C.text2 },
    objects: makeClosingObjects({ titleH: 0.54, subtitleY: 1.26 }),
  });

  pres.defineSlideMaster({
    title: "STUDIO_CLOSING_2L",
    background: { color: C.text2 },
    objects: makeClosingObjects({ titleH: 1.00, subtitleY: 1.72 }),
  });

  const sections = new Set();
  let cachedDarkBgPromise = null;

  function ensureSection(sectionTitle) {
    if (!sectionTitle) return undefined;
    if (!sections.has(sectionTitle)) {
      pres.addSection({ title: sectionTitle });
      sections.add(sectionTitle);
    }
    return sectionTitle;
  }

  function getDarkBg() {
    if (!cachedDarkBgPromise) {
      cachedDarkBgPromise = renderDarkCoverBg({
        bg: colors.dk2,
        glow1: colors.accent1,
        glow2: colors.accent2,
      });
    }
    return cachedDarkBgPromise;
  }

  function addCard(slide, { x, y, w, h, title, fill = C.background1, border = NEUTRALS.border, name = "card" }) {
    slide.addShape(pres.shapes.RECTANGLE, {
      x, y, w, h,
      fill: { color: toSchemeColor(fill, C.background1) },
      line: { color: toSchemeColor(border, NEUTRALS.border), pt: 1 },
      shadow: cardShadow(colors.dk1),
      objectName: name,
    });
    if (title) {
      slide.addText(title, {
        x: x + 0.24,
        y: y + 0.16,
        w: w - 0.48,
        h: 0.34,
        fontFace: theme.headFontFace,
        fontSize: 15,
        bold: true,
        color: C.text1,
        isTextBox: true,
        margin: 0,
        objectName: `${name}-title`,
      });
    }
    return {
      x: x + 0.24,
      y: y + (title ? 0.56 : 0.2),
      w: w - 0.48,
      h: h - (title ? 0.74 : 0.4),
    };
  }

  function addKpiCard(slide, {
    x, y, w, h, label, value, delta,
    accent = C.accent1,
    muted = C.accent6,
    ink = C.text1,
    fill = C.background1,
    border = NEUTRALS.border,
    valueFontSize = 36,
    name,
  }) {
    const safeName = name || `kpi-${String(label || "metric").slice(0, 24)}`;
    addCard(slide, { x, y, w, h, fill, border, name: safeName });
    slide.addText(String(label || ""), {
      x: x + 0.26,
      y: y + 0.18,
      w: w - 0.52,
      h: 0.28,
      fontFace: theme.bodyFontFace,
      fontSize: 11.5,
      bold: true,
      color: toSchemeColor(muted, C.accent6),
      isTextBox: true,
      margin: 0,
      objectName: `${safeName}-label`,
    });
    const valY = y + 0.48;
    const valH = delta ? Math.max(0.55, h - 0.96) : Math.max(0.65, h - 0.66);
    slide.addText(String(value ?? ""), {
      x: x + 0.26,
      y: valY,
      w: w - 0.52,
      h: valH,
      fontFace: theme.headFontFace,
      fontSize: valueFontSize,
      bold: true,
      color: toSchemeColor(accent || ink, C.accent1),
      isTextBox: true,
      margin: 0,
      valign: "middle",
      objectName: `${safeName}-value`,
    });
    if (delta) {
      slide.addText(String(delta), {
        x: x + 0.26,
        y: y + h - 0.40,
        w: w - 0.52,
        h: 0.28,
        fontFace: theme.bodyFontFace,
        fontSize: 11,
        color: toSchemeColor(muted, C.accent6),
        isTextBox: true,
        margin: 0,
        objectName: `${safeName}-delta`,
      });
    }
  }

  function addBadge(slide, { x, y, w = 1.6, h = 0.30, text, fill = C.accent3, color = C.accent1, fontSize = 10.5, name = "badge" }) {
    const fillColor = toSchemeColor(fill, C.accent3);
    slide.addShape(pres.shapes.RECTANGLE, {
      x, y, w, h,
      fill: { color: fillColor },
      line: { color: fillColor, pt: 0 },
      objectName: `${name}-bg`,
    });
    slide.addText(String(text || ""), {
      x: x + 0.08,
      y,
      w: w - 0.16,
      h,
      fontFace: theme.bodyFontFace,
      fontSize,
      bold: true,
      color: toSchemeColor(color, C.accent1),
      align: "center",
      valign: "middle",
      isTextBox: true,
      margin: 0,
      objectName: `${name}-text`,
    });
  }

  function addBulletCard(slide, {
    x, y, w, h, title, subtitle = "", items = [],
    fontSize = 14,
    color = C.text1,
    leadColor = C.text1,
    muted = C.accent6,
    fill = C.background1,
    border = NEUTRALS.border,
    paraSpaceAfter = 8,
    name = "bullet-card",
  }) {
    const inner = addCard(slide, { x, y, w, h, title, fill, border, name });
    let bodyY = inner.y;
    let bodyH = inner.h;
    if (subtitle) {
      slide.addText(String(subtitle), {
        x: inner.x,
        y: bodyY,
        w: inner.w,
        h: 0.26,
        fontFace: fonts.body,
        fontSize: 11.5,
        color: toSchemeColor(muted, C.accent6),
        isTextBox: true,
        margin: 0,
        objectName: `${name}-subtitle`,
      });
      bodyY += 0.30;
      bodyH = Math.max(0.4, bodyH - 0.30);
    }

    const runs = [];
    const bodyColor = toSchemeColor(color, C.text1);
    const boldColor = toSchemeColor(leadColor, C.text1);
    const list = Array.isArray(items) ? items : [];
    list.forEach((entry, idx) => {
      const isLast = idx === list.length - 1;
      if (typeof entry === "string") {
        runs.push({
          text: entry,
          options: {
            bullet: true,
            breakLine: !isLast,
            fontFace: fonts.body,
            fontSize,
            color: bodyColor,
            paraSpaceAfter,
          },
        });
      } else if (entry && typeof entry === "object") {
        const lead = entry.lead ?? entry.title ?? "";
        const rest = entry.text ?? entry.body ?? "";
        if (lead && rest) {
          runs.push({
            text: `${lead} `,
            options: {
              bullet: true,
              bold: true,
              fontFace: fonts.head,
              fontSize,
              color: boldColor,
              paraSpaceAfter,
            },
          });
          runs.push({
            text: String(rest),
            options: {
              breakLine: !isLast,
              fontFace: fonts.body,
              fontSize,
              color: bodyColor,
            },
          });
        } else {
          runs.push({
            text: String(lead || rest),
            options: {
              bullet: true,
              bold: Boolean(lead && !rest),
              breakLine: !isLast,
              fontFace: lead && !rest ? fonts.head : fonts.body,
              fontSize,
              color: lead && !rest ? boldColor : bodyColor,
              paraSpaceAfter,
            },
          });
        }
      }
    });

    if (runs.length > 0) {
      slide.addText(runs, {
        x: inner.x,
        y: bodyY,
        w: inner.w,
        h: bodyH,
        valign: "top",
        isTextBox: true,
        margin: 0,
        objectName: `${name}-bullets`,
      });
    }
    return inner;
  }

  function addTableCard(slide, {
    x, y, w, h, title, subtitle = "", headers = [], rows = [],
    colW,
    colAlign = [],
    fontSize,
    headerFontSize,
    headerFill = C.accent1,
    headerColor = C.background1,
    stripeFill = C.background2,
    fill = C.background1,
    border = NEUTRALS.border,
    name = "table-card",
  }) {
    const inner = addCard(slide, { x, y, w, h, title, fill, border, name });
    let tableY = inner.y;
    let tableH = inner.h;
    if (subtitle) {
      slide.addText(String(subtitle), {
        x: inner.x,
        y: tableY,
        w: inner.w,
        h: 0.26,
        fontFace: fonts.body,
        fontSize: 11.5,
        color: C.accent6,
        isTextBox: true,
        margin: 0,
        objectName: `${name}-subtitle`,
      });
      tableY += 0.30;
      tableH = Math.max(0.5, tableH - 0.30);
    }

    const colCount = headers.length || (rows[0] ? rows[0].length : 0);
    if (colCount === 0) return inner;

    const bodySize = fontSize ?? (rows.length <= 5 ? 13 : 11.5);
    const headSize = headerFontSize ?? bodySize;
    const hFill = toSchemeColor(headerFill, C.accent1);
    const hColor = toSchemeColor(headerColor, C.background1);
    const sFill = toSchemeColor(stripeFill, C.background2);

    let resolvedColW;
    if (Array.isArray(colW) && colW.length === colCount) {
      const sum = colW.reduce((acc, v) => acc + Number(v || 0), 0);
      resolvedColW = sum > 0 && Math.abs(sum - inner.w) > 0.05
        ? colW.map((v) => Number(((Number(v) / sum) * inner.w).toFixed(3)))
        : colW.map((v) => Number(v));
    } else {
      resolvedColW = Array.from({ length: colCount }, () => Number((inner.w / colCount).toFixed(3)));
    }

    const tableRows = [];
    if (headers.length > 0) {
      tableRows.push(
        headers.map((cell, ci) => ({
          text: String(cell ?? ""),
          options: {
            bold: true,
            fontFace: fonts.head,
            fontSize: headSize,
            color: hColor,
            fill: { color: hFill },
            align: colAlign[ci] || "left",
            valign: "middle",
          },
        }))
      );
    }

    rows.forEach((row, ri) => {
      const rowFill = ri % 2 === 1 ? sFill : C.background1;
      tableRows.push(
        row.map((cell, ci) => {
          const isObj = cell !== null && typeof cell === "object" && !Array.isArray(cell);
          const cellText = isObj ? String(cell.text ?? "") : String(cell ?? "");
          const cellColor = isObj && cell.color ? toSchemeColor(cell.color, C.text1) : C.text1;
          const cellFill = isObj && cell.fill ? toSchemeColor(cell.fill, rowFill) : rowFill;
          return {
            text: cellText,
            options: {
              bold: isObj ? Boolean(cell.bold) : false,
              fontFace: isObj && cell.bold ? fonts.head : fonts.body,
              fontSize: bodySize,
              color: cellColor,
              fill: { color: cellFill },
              align: (isObj && cell.align) || colAlign[ci] || "left",
              valign: "middle",
            },
          };
        })
      );
    });

    const totalRows = Math.max(1, tableRows.length);
    const rowH = Number(Math.min(0.46, Math.max(0.28, tableH / totalRows)).toFixed(3));
    slide.addTable(tableRows, {
      x: inner.x,
      y: tableY,
      w: inner.w,
      colW: resolvedColW,
      rowH,
      border: { pt: 0.75, color: NEUTRALS.border },
      margin: [0.04, 0.08, 0.04, 0.08],
    });
    return inner;
  }

  function addChartCard(slide, {
    x, y, w, h, title, subtitle = "", caption = "",
    chartType = "col",
    data = [],
    options = {},
    fill = C.background1,
    border = NEUTRALS.border,
    name = "chart-card",
  }) {
    const inner = addCard(slide, { x, y, w, h, title, fill, border, name });
    let chartY = inner.y;
    let chartH = inner.h;
    if (subtitle) {
      slide.addText(String(subtitle), {
        x: inner.x,
        y: chartY,
        w: inner.w,
        h: 0.24,
        fontFace: fonts.body,
        fontSize: 11.5,
        color: C.accent6,
        isTextBox: true,
        margin: 0,
        objectName: `${name}-subtitle`,
      });
      chartY += 0.28;
      chartH = Math.max(0.8, chartH - 0.28);
    }
    if (caption) {
      chartH = Math.max(0.8, chartH - 0.30);
    }

    let resolvedType = chartType;
    const typeDefaults = {};
    if (typeof chartType === "string") {
      const key = chartType.trim().toLowerCase();
      if (key === "col" || key === "column") {
        resolvedType = pres.charts.BAR;
        typeDefaults.barDir = "col";
      } else if (key === "bar") {
        resolvedType = pres.charts.BAR;
        typeDefaults.barDir = "bar";
      } else if (key === "line") {
        resolvedType = pres.charts.LINE;
      } else if (key === "area") {
        resolvedType = pres.charts.AREA;
      } else if (key === "pie") {
        resolvedType = pres.charts.PIE;
      } else if (key === "doughnut" || key === "donut") {
        resolvedType = pres.charts.DOUGHNUT;
      }
    }

    slide.addChart(resolvedType, data, {
      x: inner.x,
      y: chartY,
      w: inner.w,
      h: chartH,
      ...chartOptions({ ...typeDefaults, ...options }),
    });

    if (caption) {
      slide.addText(String(caption), {
        x: inner.x,
        y: inner.y + inner.h - 0.26,
        w: inner.w,
        h: 0.24,
        fontFace: fonts.body,
        fontSize: 10.5,
        color: C.accent6,
        isTextBox: true,
        margin: 0,
        objectName: `${name}-caption`,
      });
    }
    return inner;
  }

  async function addCoverSlide({ kicker = "", title, subtitle = "", chips = [], meta: metaLine = "", sectionTitle, twoLineTitle } = {}) {
    const sec = ensureSection(sectionTitle);
    const isTwoLine = twoLineTitle ?? estimateTitleLines(title, 11.4, 44) >= 2;
    const masterName = isTwoLine ? "STUDIO_COVER_2L" : "STUDIO_COVER";
    const slide = pres.addSlide({ masterName, ...(sec ? { sectionTitle: sec } : {}) });
    const bgData = await getDarkBg();
    slide.background = { data: bgData };

    if (kicker) {
      slide.addText(String(kicker).toUpperCase(), {
        x: 0.85,
        y: isTwoLine ? 1.42 : 1.58,
        w: 11.4,
        h: 0.34,
        fontFace: theme.headFontFace,
        fontSize: 12,
        bold: true,
        charSpacing: 2,
        color: C.accent2,
        isTextBox: true,
        margin: 0,
        objectName: "cover-kicker",
      });
    }
    slide.addText(String(title || ""), { placeholder: "title" });
    if (subtitle) {
      slide.addText(String(subtitle), { placeholder: "subtitle" });
    }
    if (Array.isArray(chips) && chips.length > 0) {
      const chipGap = 0.22;
      const chipY = isTwoLine ? 5.05 : 4.65;
      const chipW = Math.min(3.4, (11.4 - chipGap * (chips.length - 1)) / chips.length);
      chips.slice(0, 4).forEach((chip, idx) => {
        const cx = 0.85 + idx * (chipW + chipGap);
        slide.addShape(pres.shapes.RECTANGLE, {
          x: cx,
          y: chipY,
          w: chipW,
          h: 0.72,
          fill: { color: C.text1 },
          line: { color: C.accent2, pt: 1 },
          objectName: `cover-chip-${idx + 1}`,
        });
        slide.addText(String(chip), {
          x: cx + 0.18,
          y: chipY + 0.06,
          w: chipW - 0.36,
          h: 0.60,
          fontFace: theme.bodyFontFace,
          fontSize: 12.5,
          bold: true,
          color: C.background1,
          valign: "middle",
          isTextBox: true,
          margin: 0,
          objectName: `cover-chip-text-${idx + 1}`,
        });
      });
    }
    if (metaLine) {
      slide.addText(String(metaLine), {
        x: 0.85,
        y: 6.50,
        w: 11.4,
        h: 0.36,
        fontFace: theme.bodyFontFace,
        fontSize: 11.5,
        color: NEUTRALS.slate400,
        isTextBox: true,
        margin: 0,
        objectName: "cover-meta",
      });
    }
    return slide;
  }

  async function addDividerSlide({ kicker = "", title, subtitle = "", sectionTitle } = {}) {
    const sec = ensureSection(sectionTitle || title);
    const slide = pres.addSlide({ masterName: "STUDIO_DIVIDER", ...(sec ? { sectionTitle: sec } : {}) });
    const bgData = await getDarkBg();
    slide.background = { data: bgData };

    if (kicker) {
      slide.addText(String(kicker).toUpperCase(), {
        x: 0.85,
        y: 2.35,
        w: 11.4,
        h: 0.34,
        fontFace: theme.headFontFace,
        fontSize: 12,
        bold: true,
        charSpacing: 2,
        color: C.accent2,
        isTextBox: true,
        margin: 0,
        objectName: "divider-kicker",
      });
    }
    slide.addText(String(title || ""), { placeholder: "title" });
    if (subtitle) {
      slide.addText(String(subtitle), { placeholder: "subtitle" });
    }
    return slide;
  }

  function addContentSlide({
    kicker = "",
    title = "",
    subtitle = "",
    footer = "",
    sectionTitle,
    twoLineTitle,
  } = {}) {
    const sec = ensureSection(sectionTitle);
    const isTwoLine = twoLineTitle ?? estimateTitleLines(title, STAGE.w, 26) >= 2;
    const masterName = isTwoLine ? "STUDIO_CONTENT_2L" : "STUDIO_CONTENT";
    const slide = pres.addSlide({ masterName, ...(sec ? { sectionTitle: sec } : {}) });

    if (kicker) {
      slide.addText(String(kicker).toUpperCase(), {
        x: STAGE.x,
        y: 0.30,
        w: STAGE.w,
        h: 0.24,
        fontFace: theme.headFontFace,
        fontSize: 10.5,
        bold: true,
        charSpacing: 1.5,
        color: C.accent1,
        isTextBox: true,
        margin: 0,
        objectName: "slide-kicker",
      });
    }
    slide.addText(String(title || ""), { placeholder: "title" });
    if (subtitle) {
      slide.addText(String(subtitle), { placeholder: "subtitle" });
    }
    if (footer && !defaultFooter) {
      slide.addText(String(footer), { placeholder: "footer" });
    }

    const stageY = isTwoLine ? (subtitle ? 2.02 : 1.64) : (subtitle ? 1.58 : 1.20);
    const stage = { ...STAGE, y: stageY, h: Number((6.72 - stageY).toFixed(2)) };
    return { slide, stage };
  }

  async function addClosingSlide({
    kicker = "NEXT STEPS",
    title = "",
    subtitle = "",
    items = [],
    footer = "",
    sectionTitle,
    twoLineTitle,
  } = {}) {
    const sec = ensureSection(sectionTitle);
    const isTwoLine = twoLineTitle ?? estimateTitleLines(title, STAGE.w, 28) >= 2;
    const masterName = isTwoLine ? "STUDIO_CLOSING_2L" : "STUDIO_CLOSING";
    const slide = pres.addSlide({ masterName, ...(sec ? { sectionTitle: sec } : {}) });
    const bgData = await getDarkBg();
    slide.background = { data: bgData };

    if (kicker) {
      slide.addText(String(kicker).toUpperCase(), {
        x: STAGE.x,
        y: 0.36,
        w: STAGE.w,
        h: 0.24,
        fontFace: theme.headFontFace,
        fontSize: 11,
        bold: true,
        charSpacing: 1.8,
        color: C.accent2,
        isTextBox: true,
        margin: 0,
        objectName: "closing-kicker",
      });
    }
    slide.addText(String(title || ""), { placeholder: "title" });
    if (subtitle) {
      slide.addText(String(subtitle), { placeholder: "subtitle" });
    }

    const list = items.slice(0, 4);
    const cols = list.length <= 2 ? list.length || 1 : 2;
    const rows = Math.ceil(list.length / cols);
    const gapX = 0.30;
    const gapY = 0.28;
    const gridY = isTwoLine ? (subtitle ? 2.24 : 1.86) : (subtitle ? 1.78 : 1.40);
    const gridH = Number((6.70 - gridY).toFixed(2));
    const cellW = (STAGE.w - gapX * (cols - 1)) / cols;
    const cellH = (gridH - gapY * (rows - 1)) / Math.max(rows, 1);

    list.forEach((item, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const cx = STAGE.x + col * (cellW + gapX);
      const cy = gridY + row * (cellH + gapY);
      const numText = item.number || String(idx + 1).padStart(2, "0");

      slide.addShape(pres.shapes.RECTANGLE, {
        x: cx,
        y: cy,
        w: cellW,
        h: cellH,
        fill: { color: C.text1 },
        line: { color: C.accent2, pt: 1 },
        objectName: `closing-card-${idx + 1}`,
      });
      slide.addShape(pres.shapes.RECTANGLE, {
        x: cx + 0.24,
        y: cy + 0.22,
        w: 0.56,
        h: 0.34,
        fill: { color: C.accent1 },
        line: { color: C.accent1, pt: 0 },
        objectName: `closing-badge-${idx + 1}`,
      });
      slide.addText(numText, {
        x: cx + 0.24,
        y: cy + 0.22,
        w: 0.56,
        h: 0.34,
        fontFace: theme.headFontFace,
        fontSize: 12,
        bold: true,
        color: C.background1,
        align: "center",
        valign: "middle",
        isTextBox: true,
        margin: 0,
        objectName: `closing-badge-text-${idx + 1}`,
      });
      slide.addText(String(item.title || ""), {
        x: cx + 0.94,
        y: cy + 0.20,
        w: cellW - 1.18,
        h: 0.42,
        fontFace: theme.headFontFace,
        fontSize: 16,
        bold: true,
        color: C.background1,
        valign: "middle",
        isTextBox: true,
        margin: 0,
        objectName: `closing-item-title-${idx + 1}`,
      });
      if (item.body) {
        slide.addText(String(item.body), {
          x: cx + 0.24,
          y: cy + 0.72,
          w: cellW - 0.48,
          h: cellH - 0.92,
          fontFace: theme.bodyFontFace,
          fontSize: 14,
          color: NEUTRALS.borderStrong,
          lineSpacingMultiple: 1.25,
          valign: "top",
          isTextBox: true,
          margin: 0,
          objectName: `closing-item-body-${idx + 1}`,
        });
      }
    });

    if (footer && !defaultFooter) {
      slide.addText(String(footer), { placeholder: "footer" });
    }
    return slide;
  }

  function chartOptions(overrides = {}) {
    // Hex-only options (chartColors, valGridLine.color, catGridLine.color) stay 6-digit hex per apply_theme.js.
    const baseColors = [colors.accent1, colors.accent4, colors.accent2, colors.accent6];
    const hasTitle = Boolean(overrides.title);
    return {
      chartColors: baseColors,
      showTitle: hasTitle,
      titleColor: C.text1,
      titleFontFace: "+mj-lt",
      titleFontSize: 13,
      showLegend: false,
      legendPos: "b",
      legendFontFace: "+mn-lt",
      legendFontSize: 10,
      legendColor: C.accent6,
      showValue: true,
      dataLabelFontFace: "+mn-lt",
      dataLabelFontSize: 10,
      dataLabelColor: C.text1,
      catAxisLabelFontFace: "+mn-lt",
      catAxisLabelFontSize: 10,
      catAxisLabelColor: C.accent6,
      valAxisLabelFontFace: "+mn-lt",
      valAxisLabelFontSize: 10,
      valAxisLabelColor: C.accent6,
      valGridLine: { color: NEUTRALS.border, size: 0.75 },
      catGridLine: { style: "none" },
      catAxisLineShow: true,
      valAxisLineShow: false,
      ...overrides,
    };
  }

  async function save(fileName, { writeThemeJson = false } = {}) {
    await pres.writeFile({ fileName });
    await normalizeSlideXml(fileName);
    await applyTheme(fileName, theme);
    if (writeThemeJson) {
      fs.writeFileSync(`${fileName}.theme.json`, JSON.stringify(theme, null, 2));
    }
    return fileName;
  }

  return {
    pres,
    theme,
    fonts,
    colors,
    scheme: C,
    neutrals: NEUTRALS,
    stage: { ...STAGE },
    toSchemeColor,
    cardShadow: () => cardShadow(colors.dk1),
    svgToDataUri,
    escapeSvgText,
    renderDarkCoverBg,
    addCard,
    addKpiCard,
    addBadge,
    addBulletCard,
    addTableCard,
    addChartCard,
    addCoverSlide,
    addDividerSlide,
    addContentSlide,
    addClosingSlide,
    chartOptions,
    save,
  };
}

module.exports = {
  PALETTES,
  NEUTRALS,
  STAGE,
  estimateTitleLines,
  getTheme,
  cardShadow,
  svgToDataUri,
  escapeSvgText,
  renderDarkCoverBg,
  createDeck,
};
