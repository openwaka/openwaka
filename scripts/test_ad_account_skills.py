"""Run the ad-account skill examples and verify business boundaries, API-shaped inputs, and invalid rejections."""
import json
import re
import subprocess
import sys
import unittest
from pathlib import Path

SKILLS = Path(__file__).resolve().parents[1] / "skills"


def example(skill):
    body = (SKILLS / skill / "SKILL.md").read_text(encoding="utf-8")
    return json.loads(re.search(r"```json\n(.*?)\n```", body, re.S)[1])


class AdAccountSkills(unittest.TestCase):
    def compute(self, skill, data, *, reject=False):
        script, = (SKILLS / skill / "scripts").glob("*.py")
        result = subprocess.run(
            [sys.executable, "-B", str(script)],
            input=json.dumps(data),
            capture_output=True,
            text=True,
            check=False,
        )
        if reject:
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(result.stdout, "")
            self.assertNotIn("Traceback", result.stderr)
            self.assertNotIn("private-key", result.stderr)
            return None
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout)

    def test_client_report_roas_cpa_wow_and_lead_gen_without_revenue(self):
        data = example("client-report")
        out = self.compute("client-report", data)
        self.assertEqual(out["total"]["roas"], "2.50")
        self.assertEqual(out["total"]["cpa"], "2000.00")
        self.assertEqual(out["total"]["conversions"], 20)
        self.assertEqual(out["prior"]["total"]["roas"], "2.57")
        self.assertEqual(out["delta"]["total"]["spend_delta"], 2000)
        self.assertEqual(out["delta"]["total"]["spend_delta_pct"], "5.26")
        self.assertEqual(out["delta"]["total"]["roas_delta"], "-0.07")

        # Lead-generation client with fractional conversions and no purchase/revenue tracking
        lead_gen = {
            "client": "L1",
            "period": "2026-W12",
            "channels": ["meta_ads", "google_ads"],
            "rows": [
                {"client": "L1", "period": "2026-W12", "channel": "meta_ads", "spend": 25000, "conversions": 12.5},
                {"client": "L1", "period": "2026-W12", "channel": "google_ads", "spend": 15000, "revenue": None, "conversions": 7.5},
            ],
        }
        lead_out = self.compute("client-report", lead_gen)
        self.assertIsNone(lead_out["channels"]["meta_ads"]["roas"])
        self.assertIsNone(lead_out["total"]["revenue"])
        self.assertIsNone(lead_out["total"]["roas"])
        self.assertEqual(lead_out["total"]["conversions"], 20)
        self.assertEqual(lead_out["total"]["cpa"], "2000.00")
        self.assertEqual(lead_out["channels"]["meta_ads"]["conversions"], 12.5)
        self.assertEqual(lead_out["channels"]["meta_ads"]["cpa"], "2000.00")

        # Incomplete channel suppresses blended total; zero spend leaves ROAS null; zero conversions leaves CPA null.
        partial_in = example("client-report")
        partial_in["rows"].pop()
        partial_in["rows"][0]["spend"] = 0
        partial_in["rows"][0]["conversions"] = 0
        partial = self.compute("client-report", partial_in)
        self.assertIsNone(partial["channels"]["meta_ads"]["roas"])
        self.assertIsNone(partial["channels"]["meta_ads"]["cpa"])
        self.assertEqual(partial["missing"], ["google_ads"])
        self.assertIsNone(partial["total"])

    def test_client_report_rejects_cross_client_period_and_duplicates(self):
        for field, value in (
            ("client", "private-key"),
            ("period", "prior"),
            ("channel", "google_ads"),
            ("spend", True),
            ("revenue", 1.5),
            ("conversions", -1),
            ("conversions", True),
        ):
            data = example("client-report")
            data["rows"][0][field] = value
            self.compute("client-report", data, reject=True)

    def test_ad_creative_brief_weighted_groupings_and_fractional_conv(self):
        data = example("ad-creative-brief")
        data["creatives"][0]["conversions"] = 20.5
        out = self.compute("ad-creative-brief", data)
        self.assertEqual(out["account"]["conversions"], 37.5)
        self.assertEqual(out["account"]["cpa"], "2533.33")
        by_fmt = {b["name"]: b for b in out["by_format"]}
        self.assertEqual(by_fmt["video"]["cpa"], "2153.85")
        self.assertEqual(by_fmt["static"]["cpa"], "5000.00")
        self.assertEqual(out["by_angle"][0]["name"], "problem-solution")
        self.assertEqual([f["id"] for f in out["fatigued_slots"]], ["AD2"])

        bad = example("ad-creative-brief")
        bad["goal"] = "roas"
        self.compute("ad-creative-brief", bad, reject=True)


if __name__ == "__main__":
    unittest.main()
