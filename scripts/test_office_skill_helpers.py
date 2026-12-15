"""Unit tests for xlsx/scripts/verify.py, pptx/scripts/deck_kit.js, and pptx/scripts/finalize.py."""

from __future__ import annotations

import importlib.util
import json
import re
import subprocess
import sys
import tempfile
import unittest
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path
from unittest import mock

REPO_ROOT = Path(__file__).resolve().parents[1]
XLSX_VERIFY_PATH = REPO_ROOT / "skills/xlsx/scripts/verify.py"
PPTX_FINALIZE_PATH = REPO_ROOT / "skills/pptx/scripts/finalize.py"
PPTX_DECK_KIT_PATH = REPO_ROOT / "skills/pptx/scripts/deck_kit.js"


def _load_module(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _has_openpyxl() -> bool:
    try:
        import openpyxl  # noqa: F401
        return True
    except ImportError:
        return False


def _has_pptx_node_deps() -> bool:
    proc = subprocess.run(
        ["node", "-e", 'require("pptxgenjs"); require("sharp");'],
        capture_output=True,
        text=True,
        check=False,
    )
    return proc.returncode == 0


class XlsxVerifyTest(unittest.TestCase):
    @unittest.skipUnless(_has_openpyxl(), "openpyxl not installed on host")
    def test_verify_workbook_passes_and_previews_head_and_tail(self):
        import openpyxl

        verify = _load_module("xlsx_verify", XLSX_VERIFY_PATH)
        with tempfile.TemporaryDirectory() as tmp:
            wb_path = Path(tmp) / "sample.xlsx"
            wb = openpyxl.Workbook()
            ws = wb.active
            ws.title = "Summary"
            ws["A1"] = "Item"
            ws["B1"] = "Value"
            for r in range(2, 27):
                ws[f"A{r}"] = f"Row {r}"
                ws[f"B{r}"] = r * 10
            ws["A27"] = "Total"
            ws["B27"] = "=SUM(B2:B26)"
            wb.save(wb_path)

            fake_recalc = {
                "status": "success",
                "total_formulas": 1,
                "total_errors": 0,
                "error_summary": {},
            }
            fake_pages = [Path(tmp) / "sample-page-1.png"]
            fake_pages[0].write_bytes(b"\x89PNG\r\n\x1a\n")

            with mock.patch.object(verify, "recalc", return_value=fake_recalc) as m_recalc, \
                 mock.patch.object(verify, "render_pages", return_value=(Path(tmp) / "sample.pdf", fake_pages, 1)) as m_render:
                report = verify.verify_workbook(wb_path, out_dir=Path(tmp) / "out", dpi=150, timeout=30, render=True)

            m_recalc.assert_called_once()
            m_render.assert_called_once()
            self.assertTrue(report["ok"])
            self.assertEqual(report["step"], "complete")
            self.assertEqual(len(report["sheets"]), 1)
            sheet = report["sheets"][0]
            self.assertEqual(sheet["name"], "Summary")
            self.assertEqual(sheet["formula_count"], 1)
            # 27 non-empty rows -> 12 head + 8 tail = 20 shown, 7 omitted
            self.assertEqual(sheet["omitted_middle_rows"], 7)
            self.assertEqual(sheet["preview_rows"][0]["row"], 1)
            self.assertEqual(sheet["preview_rows"][-1]["row"], 27)
            self.assertEqual(len(report["rendered_pages"]), 1)
            self.assertEqual(report["total_pdf_pages"], 1)
            self.assertEqual(report["omitted_pages"], 0)

            rendered_text = verify._format_human(report)
            self.assertIn("[verify] PASSED", rendered_text)
            self.assertIn("7 middle non-empty rows omitted", rendered_text)
            self.assertIn("sample-page-1.png", rendered_text)

    @unittest.skipUnless(_has_openpyxl(), "openpyxl not installed on host")
    def test_verify_workbook_caps_rendered_pages_and_reports_omitted(self):
        import openpyxl

        verify = _load_module("xlsx_verify_cap", XLSX_VERIFY_PATH)
        with tempfile.TemporaryDirectory() as tmp:
            wb_path = Path(tmp) / "big.xlsx"
            out_dir = Path(tmp) / "out"
            wb = openpyxl.Workbook()
            ws = wb.active
            ws["A1"] = "Header"
            ws["A2"] = "=1+1"
            wb.save(wb_path)

            captured_ppm_cmds: list[list[str]] = []

            def fake_soffice(args, **kwargs):
                (out_dir / "big.pdf").write_bytes(b"%PDF-1.4\n%%EOF\n")
                return subprocess.CompletedProcess(args, 0, stdout="", stderr="")

            def fake_subproc(cmd, **kwargs):
                captured_ppm_cmds.append(list(cmd))
                for idx in range(1, 13):
                    (out_dir / f"big-page-{idx:02d}.png").write_bytes(b"\x89PNG\r\n\x1a\n")
                return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")

            fake_recalc = {
                "status": "success",
                "total_formulas": 1,
                "total_errors": 0,
                "error_summary": {},
            }

            with mock.patch.object(verify, "recalc", return_value=fake_recalc), \
                 mock.patch.object(verify, "run_soffice", side_effect=fake_soffice), \
                 mock.patch.object(verify, "_count_pdf_pages", return_value=48), \
                 mock.patch.object(verify.subprocess, "run", side_effect=fake_subproc):
                report = verify.verify_workbook(wb_path, out_dir=out_dir, dpi=150, timeout=30, max_pages=12, render=True)

            self.assertTrue(report["ok"])
            self.assertEqual(len(captured_ppm_cmds), 1)
            self.assertIn("-f", captured_ppm_cmds[0])
            self.assertIn("-l", captured_ppm_cmds[0])
            self.assertEqual(captured_ppm_cmds[0][captured_ppm_cmds[0].index("-l") + 1], "12")
            self.assertEqual(len(report["rendered_pages"]), 12)
            self.assertEqual(report["total_pdf_pages"], 48)
            self.assertEqual(report["omitted_pages"], 36)

            text = verify._format_human(report)
            self.assertIn("12 of 48 PNGs", text)
            self.assertIn("36 additional PDF page(s) omitted", text)
            self.assertIn("entire workbook", text)

    @unittest.skipUnless(_has_openpyxl(), "openpyxl not installed on host")
    def test_verify_workbook_fails_and_skips_render_on_formula_errors(self):
        import openpyxl

        verify = _load_module("xlsx_verify_err", XLSX_VERIFY_PATH)
        with tempfile.TemporaryDirectory() as tmp:
            wb_path = Path(tmp) / "bad.xlsx"
            wb = openpyxl.Workbook()
            ws = wb.active
            ws["A1"] = "=1/0"
            wb.save(wb_path)

            fake_recalc = {
                "status": "errors_found",
                "total_formulas": 1,
                "total_errors": 1,
                "error_summary": {"#DIV/0!": {"count": 1, "locations": ["Sheet!A1"]}},
            }
            with mock.patch.object(verify, "recalc", return_value=fake_recalc), \
                 mock.patch.object(verify, "render_pages") as m_render:
                report = verify.verify_workbook(wb_path, render=True)

            self.assertFalse(report["ok"])
            self.assertEqual(report["step"], "recalc")
            m_render.assert_not_called()
            text = verify._format_human(report)
            self.assertIn("FAILED at step recalc", text)
            self.assertIn("#DIV/0!", text)

    @unittest.skipUnless(_has_openpyxl(), "openpyxl not installed on host")
    def test_verify_workbook_missing_file_returns_input_failure(self):
        verify = _load_module("xlsx_verify_missing", XLSX_VERIFY_PATH)
        report = verify.verify_workbook(Path("/nonexistent/path/missing.xlsx"))
        self.assertFalse(report["ok"])
        self.assertEqual(report["step"], "input")


class PptxDeckKitTest(unittest.TestCase):
    def test_palettes_theme_shadow_and_chart_options_contract(self):
        script = f"""
const assert = require("node:assert/strict");
const kit = require({json.dumps(str(PPTX_DECK_KIT_PATH))});

const SLOTS = ["dk1","lt1","dk2","lt2","accent1","accent2","accent3","accent4","accent5","accent6","hlink","folHlink"];
const keys = Object.keys(kit.PALETTES);
assert.deepEqual(keys.sort(), ["cobalt", "coral", "editorial", "indigo", "slate"]);

for (const key of keys) {{
  const theme = kit.getTheme(key);
  assert.equal(theme.eaHeadFontFace, "Noto Sans CJK SC");
  assert.equal(theme.eaBodyFontFace, "Noto Sans CJK SC");
  for (const slot of SLOTS) {{
    assert.match(theme.colors[slot], /^[0-9A-F]{{6}}$/i, key + "." + slot);
  }}
  // Alias by display name also resolves.
  const byName = kit.getTheme(theme.name);
  assert.deepEqual(byName.colors, theme.colors);
}}

// Unknown palette throws clearly.
assert.throws(() => kit.getTheme("unknown-palette"), /Unknown palette/);

// cardShadow returns fresh objects every call (safe against pptxgenjs mutation).
const s1 = kit.cardShadow();
const s2 = kit.cardShadow();
assert.notEqual(s1, s2);
s1.offset = 99;
assert.equal(s2.offset, 3);
assert.match(s2.color, /^[0-9A-F]{{6}}$/i);
assert.ok(s2.offset >= 0);

// escapeSvgText escapes XML entities.
assert.equal(kit.escapeSvgText('A & B <"C">'), 'A &amp; B &lt;&quot;C&quot;&gt;');
console.log("OK");
"""
        proc = subprocess.run(["node", "-e", script], capture_output=True, text=True, check=False)
        self.assertEqual(proc.returncode, 0, f"stdout={proc.stdout}\nstderr={proc.stderr}")
        self.assertEqual(proc.stdout.strip(), "OK")

    @unittest.skipUnless(_has_pptx_node_deps(), "pptxgenjs/sharp not available in current NODE_PATH")
    def test_structured_deck_uses_placeholders_scheme_colors_and_layout_slide_numbers(self):
        with tempfile.TemporaryDirectory() as tmp:
            out_pptx = Path(tmp) / "structured.pptx"
            script = f"""
const {{ createDeck }} = require({json.dumps(str(PPTX_DECK_KIT_PATH))});
(async () => {{
  const deck = createDeck("cobalt", {{ title: "Quarterly Review", footer: "Source: Internal Ops" }});
  const {{ pres, scheme }} = deck;
  await deck.addCoverSlide({{ kicker: "REVIEW", title: "Cover Title", subtitle: "Cover Subtitle", chips: ["A", "B"] }});
  const {{ slide, stage }} = deck.addContentSlide({{ kicker: "01 · KPI", title: "Content Title", subtitle: "Sub", sectionTitle: "KPIs" }});
  deck.addKpiCard(slide, {{ x: stage.x, y: stage.y, w: 3.8, h: 1.5, label: "ARR", value: "$4.2M", accent: scheme.accent1 }});
  const box = deck.addCard(slide, {{ x: stage.x, y: stage.y + 1.8, w: 7.5, h: 3.0, title: "Trend" }});
  slide.addChart(pres.charts.BAR, [{{ name: "S", labels: ["Q1", "Q2"], values: [10, 20] }}], {{
    x: box.x, y: box.y, w: box.w, h: box.h,
    ...deck.chartOptions({{ title: "Quarterly", barDir: "col" }}),
  }});
  await deck.addDividerSlide({{ kicker: "02", title: "Divider Title", subtitle: "Divider Sub" }});
  await deck.addClosingSlide({{ title: "Next Steps", items: [{{ title: "Step 1", body: "Do X" }}] }});
  await deck.save({json.dumps(str(out_pptx))});
}})();
"""
            proc = subprocess.run(["node", "-e", script], capture_output=True, text=True, check=False)
            self.assertEqual(proc.returncode, 0, f"stdout={proc.stdout}\nstderr={proc.stderr}")
            self.assertTrue(out_pptx.is_file())

            with zipfile.ZipFile(out_pptx) as zf:
                slide_files = sorted(n for n in zf.namelist() if re.match(r"ppt/slides/slide\d+\.xml$", n))
                self.assertEqual(len(slide_files), 4)
                for sname in slide_files:
                    xml = zf.read(sname).decode("utf-8")
                    self.assertRegex(xml, r'<p:ph[^>]*type="title"', f"{sname} missing title placeholder")
                    self.assertIn("<a:schemeClr ", xml, f"{sname} missing scheme colors")
                    # Never write a scheme slot token like "bg2" or "tx1" into srgbClr.
                    self.assertNotRegex(xml, r'<a:srgbClr val="(?:bg|tx|accent)[0-9]"', f"{sname} invalid srgbClr")

                # Content slide (slide2) and its layout must carry slide number field.
                slide2_xml = zf.read("ppt/slides/slide2.xml").decode("utf-8")
                self.assertIn("slidenum", slide2_xml)
                layouts_xml = "\n".join(
                    zf.read(n).decode("utf-8")
                    for n in zf.namelist()
                    if re.match(r"ppt/slideLayouts/slideLayout\d+\.xml$", n)
                )
                self.assertIn("slidenum", layouts_xml)
                self.assertIn("Source: Internal Ops", layouts_xml)

                # Dark slides use <p:bg> blipFill rather than a foreground image covering layout footers.
                for dark_slide in ("ppt/slides/slide1.xml", "ppt/slides/slide3.xml", "ppt/slides/slide4.xml"):
                    dark_xml = zf.read(dark_slide).decode("utf-8")
                    self.assertIn("<p:bg>", dark_xml, f"{dark_slide} should set background via <p:bg>")
                    self.assertIn("<a:blipFill", dark_xml, f"{dark_slide} missing background blipFill")

    @unittest.skipUnless(_has_pptx_node_deps(), "pptxgenjs/sharp not available in current NODE_PATH")
    def test_two_line_title_does_not_overlap_kicker_or_subtitle(self):
        emu_per_inch = 914400
        ns = {
            "p": "http://schemas.openxmlformats.org/presentationml/2006/main",
            "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
        }
        with tempfile.TemporaryDirectory() as tmp:
            out_pptx = Path(tmp) / "two-line.pptx"
            meta_json = Path(tmp) / "meta.json"
            script = f"""
const fs = require("node:fs");
const {{ createDeck }} = require({json.dumps(str(PPTX_DECK_KIT_PATH))});
(async () => {{
  const deck = createDeck("cobalt", {{ title: "Two-Line Title Test" }});
  const {{ stage }} = deck.addContentSlide({{
    kicker: "01 · INVENTORY ANALYSIS",
    title: "Regional stockout incidents rose 42% in Q4 across three distribution hubs after lead times lengthened",
    subtitle: "Covers all 18 SKUs shipped between October and December",
    footer: "Source: Warehouse log",
  }});
  await deck.addClosingSlide({{
    kicker: "NEXT STEPS",
    title: "Four prioritized operational actions to cut regional stockouts by 40% before peak season",
    subtitle: "Assigned owners and measurable targets across supply chain teams",
    items: [{{ title: "Action 1", body: "Rebalance safety stock weekly across top hubs." }}],
    footer: "Source: Supply chain ops",
  }});
  await deck.save({json.dumps(str(out_pptx))});
  fs.writeFileSync({json.dumps(str(meta_json))}, JSON.stringify({{ stage }}));
}})();
"""
            proc = subprocess.run(["node", "-e", script], capture_output=True, text=True, check=False)
            self.assertEqual(proc.returncode, 0, f"stdout={proc.stdout}\nstderr={proc.stderr}")
            stage = json.loads(meta_json.read_text(encoding="utf-8"))["stage"]

            def shape_boxes(xml_bytes: bytes) -> dict[str, tuple[float, float, str | None]]:
                root = ET.fromstring(xml_bytes)
                boxes: dict[str, tuple[float, float, str | None]] = {}
                for sp in root.findall(".//p:sp", ns):
                    c_nv = sp.find("./p:nvSpPr/p:cNvPr", ns)
                    ph = sp.find("./p:nvSpPr/p:nvPr/p:ph", ns)
                    off = sp.find("./p:spPr/a:xfrm/a:off", ns)
                    ext = sp.find("./p:spPr/a:xfrm/a:ext", ns)
                    body_pr = sp.find("./p:txBody/a:bodyPr", ns)
                    if off is None or ext is None:
                        continue
                    y = int(off.attrib["y"]) / emu_per_inch
                    h = int(ext.attrib["cy"]) / emu_per_inch
                    anchor = body_pr.attrib.get("anchor") if body_pr is not None else None
                    name = c_nv.attrib.get("name", "") if c_nv is not None else ""
                    if ph is not None:
                        ph_type = ph.attrib.get("type", "")
                        ph_idx = ph.attrib.get("idx", "")
                        key = f"ph:{ph_type}:{ph_idx}"
                    else:
                        key = name
                    boxes[key] = (y, y + h, anchor)
                return boxes

            with zipfile.ZipFile(out_pptx) as zf:
                # Slide 1: 2-line content slide
                s1 = shape_boxes(zf.read("ppt/slides/slide1.xml"))
                kicker_y, kicker_bottom, _ = s1["slide-kicker"]
                title_y, title_bottom, title_anchor = s1["ph:title:100"]
                sub_y, sub_bottom, _ = s1["ph:body:101"]
                self.assertEqual(title_anchor, "t")
                self.assertGreaterEqual(title_bottom - title_y, 0.88)
                self.assertLessEqual(kicker_bottom, title_y)
                self.assertLessEqual(title_bottom, sub_y)
                self.assertLessEqual(sub_bottom, stage["y"])

                # Slide 2: 2-line closing slide + 14pt card body floor
                s2_xml = zf.read("ppt/slides/slide2.xml")
                s2 = shape_boxes(s2_xml)
                ck_y, ck_bottom, _ = s2["closing-kicker"]
                ct_y, ct_bottom, ct_anchor = s2["ph:title:100"]
                cs_y, cs_bottom, _ = s2["ph:body:101"]
                card_y, _, _ = s2["closing-card-1"]
                self.assertEqual(ct_anchor, "t")
                self.assertGreaterEqual(ct_bottom - ct_y, 0.95)
                self.assertLessEqual(ck_bottom, ct_y)
                self.assertLessEqual(ct_bottom, cs_y)
                self.assertLessEqual(cs_bottom, card_y)

                s2_root = ET.fromstring(s2_xml)
                body_sizes = [
                    int(rpr.attrib["sz"])
                    for sp in s2_root.findall(".//p:sp", ns)
                    if (sp.find("./p:nvSpPr/p:cNvPr", ns) is not None and sp.find("./p:nvSpPr/p:cNvPr", ns).attrib.get("name") == "closing-item-body-1")
                    for rpr in sp.findall(".//a:rPr[@sz]", ns)
                ]
                self.assertTrue(body_sizes and all(sz >= 1400 for sz in body_sizes), f"body_sizes={body_sizes}")

    @unittest.skipUnless(_has_pptx_node_deps(), "pptxgenjs/sharp not available in current NODE_PATH")
    def test_title_only_slide_strips_empty_placeholders_but_keeps_layout_placeholders(self):
        ns = {
            "p": "http://schemas.openxmlformats.org/presentationml/2006/main",
            "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
        }
        with tempfile.TemporaryDirectory() as tmp:
            out_pptx = Path(tmp) / "title-only.pptx"
            script = f"""
const {{ createDeck }} = require({json.dumps(str(PPTX_DECK_KIT_PATH))});
(async () => {{
  const deck = createDeck("cobalt", {{ title: "Title Only" }});
  deck.addContentSlide({{ title: "Only Title On Content Slide" }});
  await deck.addClosingSlide({{ title: "Only Title On Closing Slide" }});
  await deck.save({json.dumps(str(out_pptx))});
}})();
"""
            proc = subprocess.run(["node", "-e", script], capture_output=True, text=True, check=False)
            self.assertEqual(proc.returncode, 0, f"stdout={proc.stdout}\nstderr={proc.stderr}")

            with zipfile.ZipFile(out_pptx) as zf:
                for slide_name in ("ppt/slides/slide1.xml", "ppt/slides/slide2.xml"):
                    root = ET.fromstring(zf.read(slide_name))
                    ph_shapes = [sp for sp in root.findall(".//p:sp", ns) if sp.find("./p:nvSpPr/p:nvPr/p:ph", ns) is not None]
                    self.assertGreaterEqual(len(ph_shapes), 1)
                    for sp in ph_shapes:
                        has_fld = sp.find(".//a:fld", ns) is not None
                        texts = ["".join(t.itertext()).strip() for t in sp.findall(".//a:t", ns)]
                        has_text = any(bool(t) for t in texts)
                        self.assertTrue(
                            has_fld or has_text,
                            f"{slide_name} contains an empty placeholder shape: {ET.tostring(sp, encoding='unicode')[:200]}",
                        )

                # Slide layouts must retain their title/subtitle/footer placeholders.
                layout_ph_counts = [
                    len([sp for sp in ET.fromstring(zf.read(n)).findall(".//p:sp", ns) if sp.find("./p:nvSpPr/p:nvPr/p:ph", ns) is not None])
                    for n in zf.namelist()
                    if re.match(r"ppt/slideLayouts/slideLayout\d+\.xml$", n)
                ]
                self.assertTrue(any(c >= 3 for c in layout_ph_counts), f"layout placeholder counts={layout_ph_counts}")

    def test_estimate_title_lines_matches_arial_bold_metrics(self):
        script = f"""
const assert = require("node:assert/strict");
const {{ estimateTitleLines }} = require({json.dumps(str(PPTX_DECK_KIT_PATH))});

// 1-line titles up to ~60 English chars must NOT falsely trigger 2-line layout at 26pt on 12.03".
assert.equal(estimateTitleLines("Three hubs drove 78% of Q4 inventory variance across regions", 12.03, 26), 1);
assert.equal(estimateTitleLines("Revenue grew 18% YoY on strong enterprise demand", 12.03, 26), 1);
assert.equal(estimateTitleLines("库存事故集中在三个大区仓库并引发连续缺货", 12.03, 26), 1);

// Genuine 2-line titles must return >= 2.
assert.ok(estimateTitleLines("Regional stockout incidents rose 42% in Q4 across three distribution hubs after lead times lengthened", 12.03, 26) >= 2);
assert.ok(estimateTitleLines("Line one\\nLine two", 12.03, 26) >= 2);
assert.ok(estimateTitleLines("华东与华南三个核心仓库缺货率同比上升并导致大客户履约持续延期需要全面重构补货节奏", 12.03, 26) >= 2);

// Cover slide at 44pt on 11.4": short headline is 1 line, long headline is 2 lines.
assert.equal(estimateTitleLines("Q4 Operations Review", 11.4, 44), 1);
assert.ok(estimateTitleLines("Quarterly Supply Chain Performance and Regional Recovery Plan", 11.4, 44) >= 2);
console.log("OK");
"""
        proc = subprocess.run(["node", "-e", script], capture_output=True, text=True, check=False)
        self.assertEqual(proc.returncode, 0, f"stdout={proc.stdout}\nstderr={proc.stderr}")
        self.assertEqual(proc.stdout.strip(), "OK")

    @unittest.skipUnless(_has_pptx_node_deps(), "pptxgenjs/sharp not available in current NODE_PATH")
    def test_cover_one_line_spacing_unified_fonts_and_card_helpers(self):
        emu_per_inch = 914400
        ns = {
            "p": "http://schemas.openxmlformats.org/presentationml/2006/main",
            "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
        }
        with tempfile.TemporaryDirectory() as tmp:
            out_pptx = Path(tmp) / "helpers-and-fonts.pptx"
            script = f"""
const assert = require("node:assert/strict");
const {{ createDeck }} = require({json.dumps(str(PPTX_DECK_KIT_PATH))});
(async () => {{
  const deck = createDeck("cobalt", {{
    title: "Unified Fonts & Helpers",
    footer: "Source: Verified ops export",
    headFontFace: "Cambria",
    bodyFontFace: "Calibri",
  }});
  assert.equal(deck.fonts.head, "Cambria");
  assert.equal(deck.fonts.body, "Calibri");

  await deck.addCoverSlide({{
    kicker: "EXECUTIVE REVIEW",
    title: "Q4 Operations Review",
    subtitle: "Compact spacing below a single-line cover title",
    chips: ["KPI 1", "KPI 2"],
  }});

  const {{ slide: s2, stage: st2 }} = deck.addContentSlide({{
    kicker: "01 · DRIVERS",
    title: "Three hubs drove 78% of Q4 inventory variance across regions",
    subtitle: "Single-line title keeps stage tight and consistent",
  }});
  deck.addChartCard(s2, {{
    x: st2.x, y: st2.y, w: 7.2, h: st2.h,
    title: "Quarterly Trend",
    chartType: "col",
    data: [{{ name: "Events", labels: ["Q1", "Q2", "Q3", "Q4"], values: [12, 19, 14, 24] }}],
    caption: "Unit: verified incident count",
  }});
  deck.addBulletCard(s2, {{
    x: st2.x + 7.5, y: st2.y, w: st2.w - 7.5, h: st2.h,
    title: "Root Causes",
    items: [
      {{ lead: "Lead times:", text: "Supplier delays stretched replenishment by 9 days." }},
      "Safety stock thresholds were not updated for seasonal peaks.",
    ],
  }});

  const {{ slide: s3, stage: st3 }} = deck.addContentSlide({{
    kicker: "02 · BREAKDOWN",
    title: "Site Performance Breakdown",
  }});
  deck.addTableCard(s3, {{
    x: st3.x, y: st3.y, w: st3.w, h: 3.4,
    title: "Regional Summary",
    headers: ["Site", "Events", "Share"],
    colW: [3, 1.5, 1.5],
    colAlign: ["left", "right", "right"],
    rows: [
      ["North Hub", "48", "37.5%"],
      ["East Hub", "32", "25.0%"],
    ],
  }});

  await deck.save({json.dumps(str(out_pptx))});
}})();
"""
            proc = subprocess.run(["node", "-e", script], capture_output=True, text=True, check=False)
            self.assertEqual(proc.returncode, 0, f"stdout={proc.stdout}\nstderr={proc.stderr}")

            with zipfile.ZipFile(out_pptx) as zf:
                # 1-line cover slide: subtitle sits close beneath 1-line title (no >0.5" void).
                s1_root = ET.fromstring(zf.read("ppt/slides/slide1.xml"))
                ph_y = {}
                for sp in s1_root.findall(".//p:sp", ns):
                    ph = sp.find("./p:nvSpPr/p:nvPr/p:ph", ns)
                    off = sp.find("./p:spPr/a:xfrm/a:off", ns)
                    ext = sp.find("./p:spPr/a:xfrm/a:ext", ns)
                    if ph is not None and off is not None and ext is not None:
                        ph_y[ph.attrib.get("type", "")] = (
                            int(off.attrib["y"]) / emu_per_inch,
                            int(ext.attrib["cy"]) / emu_per_inch,
                        )
                title_y, title_h = ph_y["title"]
                sub_y, _ = ph_y["body"]
                self.assertLessEqual(title_h, 0.95)
                self.assertLessEqual(sub_y - (title_y + title_h), 0.30)

                # Slide 2 (58-char 1-line title) stays on 1-line layout (title h <= 0.55"), has chart + bullet card.
                s2_xml = zf.read("ppt/slides/slide2.xml").decode("utf-8")
                self.assertIn("Root Causes", s2_xml)
                self.assertIn("Supplier delays", s2_xml)
                self.assertIn("Cambria", s2_xml)
                self.assertIn("Calibri", s2_xml)
                self.assertNotIn('typeface="Arial"', s2_xml)
                s2_root = ET.fromstring(s2_xml)
                for sp in s2_root.findall(".//p:sp", ns):
                    ph = sp.find("./p:nvSpPr/p:nvPr/p:ph", ns)
                    if ph is not None and ph.attrib.get("type") == "title":
                        h = int(sp.find("./p:spPr/a:xfrm/a:ext", ns).attrib["cy"]) / emu_per_inch
                        self.assertLessEqual(h, 0.55, f"1-line title should not trigger 2-line layout (h={h})")
                    cnv = sp.find("./p:nvSpPr/p:cNvPr", ns)
                    if cnv is not None and cnv.attrib.get("name") == "bullet-card-bullets":
                        paras = sp.findall(".//a:p", ns)
                        self.assertEqual(len(paras), 2)
                        for p in paras:
                            self.assertEqual(len(p.findall("./a:pPr", ns)), 1)
                            self.assertIsNotNone(p.find("./a:pPr/a:buChar", ns))

                # Slide 3 has native table built by addTableCard with Cambria/Calibri.
                s3_xml = zf.read("ppt/slides/slide3.xml").decode("utf-8")
                self.assertIn("<a:tbl>", s3_xml)
                self.assertIn("North Hub", s3_xml)
                self.assertNotIn('typeface="Arial"', s3_xml)


class PptxFinalizeTest(unittest.TestCase):
    def test_rejects_dpi_below_150(self):
        with tempfile.TemporaryDirectory() as tmp:
            dummy = Path(tmp) / "deck.pptx"
            dummy.write_bytes(b"PK\x05\x06" + b"\x00" * 18)
            proc = subprocess.run(
                [sys.executable, str(PPTX_FINALIZE_PATH), str(dummy), "--dpi", "100"],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(proc.returncode, 2)
            self.assertIn("FAILED at step 0 (args)", proc.stderr)
            self.assertIn("150", proc.stderr)

    def test_rejects_missing_deck(self):
        proc = subprocess.run(
            [sys.executable, str(PPTX_FINALIZE_PATH), "/nonexistent/missing.pptx"],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(proc.returncode, 2)
        self.assertIn("FAILED at step 0 (args)", proc.stderr)

    def test_stops_immediately_and_names_failing_step(self):
        finalize = _load_module("pptx_finalize", PPTX_FINALIZE_PATH)
        calls: list[str] = []

        def fake_run(cmd, cwd=None, capture_output=True, text=True, timeout=120):
            calls.append(" ".join(cmd))
            if "embed_chart_fallbacks.py" in " ".join(cmd):
                return subprocess.CompletedProcess(cmd, 0, stdout="ok", stderr="")
            if "validate.py" in " ".join(cmd):
                return subprocess.CompletedProcess(cmd, 1, stdout="", stderr="off-theme color detected")
            return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")

        with tempfile.TemporaryDirectory() as tmp:
            dummy = Path(tmp) / "deck.pptx"
            dummy.write_bytes(b"PK\x05\x06" + b"\x00" * 18)
            out_dir = Path(tmp) / "qa"
            with mock.patch.object(finalize.subprocess, "run", side_effect=fake_run), \
                 mock.patch.object(sys, "argv", ["finalize.py", str(dummy), "--out-dir", str(out_dir)]):
                with self.assertRaises(SystemExit) as ctx:
                    finalize.main()

            self.assertEqual(ctx.exception.code, 1)
            # Must stop at step 3 (validate) and never invoke soffice/pdftoppm/thumbnail/slide_text.
            self.assertEqual(len(calls), 2)
            self.assertTrue(any("embed_chart_fallbacks.py" in c for c in calls))
            self.assertTrue(any("validate.py" in c for c in calls))

    def test_original_mode_preserves_native_charts_and_skips_rasterization(self):
        finalize = _load_module("pptx_finalize_orig", PPTX_FINALIZE_PATH)
        calls: list[str] = []

        with tempfile.TemporaryDirectory() as tmp:
            orig = Path(tmp) / "template.pptx"
            edited = Path(tmp) / "edited.pptx"
            out_dir = Path(tmp) / "qa"

            def write_chart_pptx(path: Path) -> None:
                with zipfile.ZipFile(path, "w") as zf:
                    zf.writestr("ppt/slides/slide1.xml", '<p:sld><c:chart r:id="rId1"/></p:sld>')
                    zf.writestr("ppt/charts/chart1.xml", "<c:chartSpace/>")

            write_chart_pptx(orig)
            write_chart_pptx(edited)
            before_bytes = edited.read_bytes()

            def fake_run(cmd, cwd=None, capture_output=True, text=True, timeout=120):
                joined = " ".join(cmd)
                calls.append(joined)
                if "soffice.py" in joined:
                    (out_dir / "edited.pdf").write_bytes(b"%PDF-1.4\n%%EOF\n")
                elif cmd[0] == "pdftoppm":
                    (out_dir / "slide-1.jpg").write_bytes(b"\xff\xd8\xff\xd9")
                elif "thumbnail.py" in joined:
                    (out_dir / "qa-overview.jpg").write_bytes(b"\xff\xd8\xff\xd9")
                elif "slide_text.py" in joined:
                    return subprocess.CompletedProcess(cmd, 0, stdout="<!-- Slide number: 1 -->\nTitle\n", stderr="")
                return subprocess.CompletedProcess(cmd, 0, stdout="ok", stderr="")

            with mock.patch.object(finalize.subprocess, "run", side_effect=fake_run), \
                 mock.patch.object(
                     sys,
                     "argv",
                     ["finalize.py", str(edited), "--original", str(orig), "--out-dir", str(out_dir)],
                 ):
                finalize.main()

            self.assertFalse(any("embed_chart_fallbacks.py" in c for c in calls))
            self.assertTrue(any("validate.py" in c and "--original" in c for c in calls))
            self.assertEqual(edited.read_bytes(), before_bytes)
            with zipfile.ZipFile(edited) as zf:
                self.assertIn("ppt/charts/chart1.xml", zf.namelist())
                self.assertIn("<c:chart", zf.read("ppt/slides/slide1.xml").decode("utf-8"))


if __name__ == "__main__":
    unittest.main()
