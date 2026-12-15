"""Unit tests for xlsx/scripts/verify.py, pptx/scripts/deck_kit.js, and pptx/scripts/finalize.py."""

from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
import tempfile
import unittest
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
                 mock.patch.object(verify, "render_pages", return_value=(Path(tmp) / "sample.pdf", fake_pages)) as m_render:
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

            rendered_text = verify._format_human(report)
            self.assertIn("[verify] PASSED", rendered_text)
            self.assertIn("7 middle non-empty rows omitted", rendered_text)
            self.assertIn("sample-page-1.png", rendered_text)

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


if __name__ == "__main__":
    unittest.main()
