import json
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from xml.etree import ElementTree

ROOT = Path(__file__).resolve().parent.parent
ADS_SCRIPT = ROOT / "skills" / "ad-library-spy" / "scripts" / "ads.py"
ADS_XLSX = ROOT / "skills" / "ad-library-spy" / "references" / "build_xlsx.py"
RADAR_SCRIPT = ROOT / "skills" / "social-trend-radar" / "scripts" / "radar.py"
RADAR_XLSX = ROOT / "skills" / "social-trend-radar" / "references" / "build_xlsx.py"

NS = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}


def read_sheet_cells(xlsx_path: Path) -> dict[str, dict[str, tuple[str | None, str | None, str | None]]]:
    """Return {sheet_name: {cell_ref: (type_attr, text_or_value, formula)}} using stdlib only."""
    with zipfile.ZipFile(xlsx_path) as book:
        wb = ElementTree.fromstring(book.read("xl/workbook.xml"))
        sheets = [s.get("name", "") for s in wb.findall("m:sheets/m:sheet", NS)]
        out = {}
        for idx, name in enumerate(sheets, 1):
            ws = ElementTree.fromstring(book.read(f"xl/worksheets/sheet{idx}.xml"))
            cells = {}
            for c in ws.findall(".//m:sheetData/m:row/m:c", NS):
                ref = c.get("r", "")
                kind = c.get("t")
                formula_node = c.find("m:f", NS)
                val_node = c.find("m:v", NS)
                text = "".join(t.text or "" for t in c.iter(f"{{{NS['m']}}}t")) if kind == "inlineStr" else (val_node.text if val_node is not None else None)
                cells[ref] = (kind, text, formula_node.text if formula_node is not None else None)
            out[name] = cells
        return out


class AdAndTrendSkillHelpersTest(unittest.TestCase):
    def test_ads_parse_and_build_xlsx(self) -> None:
        sample_run = {
            "calls": [
                {
                    "tool": "adyntel.meta-ads-library-advertiser",
                    "ok": True,
                    "costUsd": 0.011,
                    "data": {
                        "number_of_ads": 42,
                        "platform": ["facebook", "instagram"],
                        "results": [
                            [
                                {
                                    "ad_archive_id": "1001",
                                    "is_active": True,
                                    "start_date_formatted": "2026-10-29T07:00:00.000Z",
                                    "publisher_platform": ["FACEBOOK", "INSTAGRAM"],
                                    "snapshot": {
                                        "page_name": "Acme Shoes",
                                        "display_format": "VIDEO",
                                        "title": "Waterproof Comfort",
                                        "body": {"text": "=NotAFormula Stay dry all day"},
                                        "cta_text": "Shop now",
                                        "link_url": "https://acme.example/products/runner",
                                    },
                                }
                            ],
                            {
                                "ad_archive_id": "1002",
                                "is_active": True,
                                "start_date_formatted": "2026-11-15T07:00:00.000Z",
                                "publisher_platform": ["INSTAGRAM"],
                                "snapshot": {
                                    "page_name": "Acme Shoes",
                                    "display_format": "DCO",
                                    "title": "{{product.name}}",
                                    "body": {"text": "{{product.description}}"},
                                    "cards": [
                                        {
                                            "title": "Holiday Runner",
                                            "body": "Lightweight wool knit",
                                            "cta_text": "Learn more",
                                            "link_url": "https://acme.example/products/holiday",
                                        }
                                    ],
                                },
                            },
                        ],
                    },
                }
            ]
        }

        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            run_path = tmp_path / "run.json"
            spec_path = tmp_path / "spec.json"
            xlsx_path = tmp_path / "ad-library-teardown.xlsx"
            run_path.write_text(json.dumps(sample_run), encoding="utf-8")

            res = subprocess.run(
                [sys.executable, str(ADS_SCRIPT), "parse", str(run_path), "--collected", "2026-12-18", "-o", str(spec_path)],
                check=True,
                capture_output=True,
                text=True,
            )
            self.assertIn("ads=2", res.stdout)
            self.assertIn("reported total 42", res.stdout)

            subprocess.run([sys.executable, str(ADS_XLSX), str(spec_path), str(xlsx_path)], check=True)
            sheets = read_sheet_cells(xlsx_path)
            self.assertEqual(list(sheets.keys()), ["Ads", "Brand Summary"])

            ads = sheets["Ads"]
            self.assertEqual(ads["A2"][1], "Acme Shoes")
            self.assertEqual(ads["E2"][1], "VIDEO")
            # Source text starting with "=" must be stored as plain text, never as a formula.
            self.assertEqual(ads["G2"][1], "=NotAFormula Stay dry all day")
            self.assertIsNone(ads["G2"][2])
            # DCO card fallback should resolve placeholder templates
            self.assertEqual(ads["F3"][1], "Holiday Runner")
            self.assertEqual(ads["G3"][1], "Lightweight wool knit")

            summary = sheets["Brand Summary"]
            self.assertEqual(summary["A2"][1], "Acme Shoes")
            self.assertEqual(summary["B2"][2], 'COUNTIF(Ads!A2:A3,"Acme Shoes")')
            self.assertEqual(summary["C2"][1], "42")
            self.assertEqual(summary["B3"][2], "COUNTA(Ads!A2:A3)")

    def test_radar_match_filters_off_topic_posts(self) -> None:
        sample_run = {
            "calls": [
                {
                    "tool": "get_reddit_subreddit",
                    "ok": True,
                    "costUsd": 0.002,
                    "data": {
                        "posts": [
                            {
                                "title": "Best protein coffee recipe with cold brew",
                                "selftext": "Mixing whey shake and espresso",
                                "subreddit": "Coffee",
                                "permalink": "/r/Coffee/comments/1/proffee",
                                "created_utc": 1797465600,  # 2026-12-17 UTC
                                "score": 120,
                                "num_comments": 35,
                            },
                            {
                                "title": "Best burr grinder under $300",
                                "selftext": "Looking for pour over gear",
                                "subreddit": "Coffee",
                                "permalink": "/r/Coffee/comments/2/grinder",
                                "created_utc": 1797465600,
                                "score": 400,
                                "num_comments": 90,
                            },
                        ]
                    },
                }
            ]
        }

        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            run_path = tmp_path / "run.json"
            posts_path = tmp_path / "posts.json"
            themes_path = tmp_path / "themes.json"
            spec_path = tmp_path / "spec.json"
            xlsx_path = tmp_path / "trend-radar.xlsx"
            run_path.write_text(json.dumps(sample_run), encoding="utf-8")
            themes_path.write_text(
                json.dumps([{"theme": "Cold brew recipes", "patterns": ["cold brew", "espresso"]}]),
                encoding="utf-8",
            )

            res = subprocess.run(
                [
                    sys.executable,
                    str(RADAR_SCRIPT),
                    "posts",
                    str(run_path),
                    "--since",
                    "2026-12-11",
                    "--until",
                    "2026-12-18",
                    "--collected",
                    "2026-12-18",
                    "--match",
                    "protein|proffee",
                    "-o",
                    str(posts_path),
                ],
                check=True,
                capture_output=True,
                text=True,
            )
            self.assertIn("in-window posts=1", res.stdout)
            self.assertIn("off-topic excluded=1", res.stdout)

            subprocess.run(
                [
                    sys.executable,
                    str(RADAR_SCRIPT),
                    "report",
                    str(posts_path),
                    str(themes_path),
                    "--title",
                    "Protein coffee",
                    "-o",
                    str(spec_path),
                ],
                check=True,
                capture_output=True,
                text=True,
            )
            subprocess.run([sys.executable, str(RADAR_XLSX), str(spec_path), str(xlsx_path)], check=True)
            sheets = read_sheet_cells(xlsx_path)
            self.assertEqual(list(sheets.keys()), ["Themes", "Posts", "Summary"])
            self.assertEqual(sheets["Posts"]["A2"][1], "Cold brew recipes")
            self.assertNotIn("A3", sheets["Posts"])
            summary = sheets["Summary"]
            summary_kv = {summary[f"A{r}"][1]: summary[f"B{r}"][1] for r in range(2, 20) if f"A{r}" in summary}
            self.assertEqual(summary_kv["Off-topic posts excluded"], "1")

            # Filtering out all posts must emit numeric 0 instead of =COUNTA(Posts!A2:A1)
            empty_spec_path = tmp_path / "empty-spec.json"
            subprocess.run(
                [
                    sys.executable,
                    str(RADAR_SCRIPT),
                    "report",
                    str(posts_path),
                    str(themes_path),
                    "--match",
                    "no_such_topic_xyz",
                    "-o",
                    str(empty_spec_path),
                ],
                check=True,
                capture_output=True,
                text=True,
            )
            empty_spec = json.loads(empty_spec_path.read_text(encoding="utf-8"))
            empty_summary = {row[0]: row[1] for row in empty_spec["sheets"][2]["rows"]}
            self.assertEqual(empty_summary["Posts in window"], 0)
            self.assertEqual(empty_summary["Total engagement"], 0)
            self.assertEqual(empty_summary["Off-topic posts excluded"], 2)

    def test_build_xlsx_escapes_quotes_in_attributes(self) -> None:
        spec = {
            "sheets": [
                {
                    "name": 'Ads "US"',
                    "headers": ["Spend"],
                    "rows": [[12.5]],
                    "formats": {"A": '"$"#,##0.00'},
                }
            ]
        }
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            spec_path = tmp_path / "quoted.json"
            xlsx_path = tmp_path / "quoted.xlsx"
            spec_path.write_text(json.dumps(spec), encoding="utf-8")
            subprocess.run([sys.executable, str(ADS_XLSX), str(spec_path), str(xlsx_path)], check=True)
            with zipfile.ZipFile(xlsx_path) as book:
                wb_xml = ElementTree.fromstring(book.read("xl/workbook.xml"))
                styles_xml = ElementTree.fromstring(book.read("xl/styles.xml"))
            sheet_names = [s.get("name") for s in wb_xml.findall("m:sheets/m:sheet", NS)]
            self.assertEqual(sheet_names, ['Ads "US"'])
            fmt_codes = [f.get("formatCode") for f in styles_xml.findall(".//m:numFmt", NS)]
            self.assertIn('"$"#,##0.00', fmt_codes)


if __name__ == "__main__":
    unittest.main()
