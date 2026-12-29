"""Run the eight ad-account skill examples and verify business boundaries and invalid-input rejections."""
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

    def test_client_report_roas_cpa_and_wow_delta(self):
        data = example("client-report")
        out = self.compute("client-report", data)
        self.assertEqual(out["total"]["roas"], "2.50")
        self.assertEqual(out["total"]["cpa"], "2000.00")
        self.assertEqual(out["total"]["conversions"], 20)
        self.assertEqual(out["prior"]["total"]["roas"], "2.57")
        self.assertEqual(out["delta"]["total"]["spend_delta"], 2000)
        self.assertEqual(out["delta"]["total"]["spend_delta_pct"], "5.26")
        self.assertEqual(out["delta"]["total"]["roas_delta"], "-0.07")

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
        ):
            data = example("client-report")
            data["rows"][0][field] = value
            self.compute("client-report", data, reject=True)

    def test_ad_spend_audit_caps_pacing_and_missing_rows(self):
        data = example("ad-spend-audit")
        data["rules"].append(dict(accounts=["A"], source="verified", cap=141000))
        data["rules"].append(dict(accounts=["B"], source="verified", cap=200000))
        out = self.compute("ad-spend-audit", data)
        pooled, individual, other = out["checks"]
        self.assertEqual((pooled["known"], pooled["over"], pooled["source"], pooled["status"]),
                         (312500, 12500, "handoff", "over"))
        self.assertEqual(pooled["pacing"]["expected_spend"], 150000)
        self.assertEqual(pooled["pacing"]["projected_spend"], 625000)
        self.assertEqual(pooled["pacing"]["pace_ratio"], "2.08")
        self.assertEqual(individual["status"], "at-cap")
        self.assertEqual(other["status"], "below")
        self.assertEqual(out["unverified_accounts"], ["A", "B"])

        # Partial missing rows and conflicting caps
        data2 = example("ad-spend-audit")
        data2["rows"].pop()
        for source, cap, status, over in (
            ("verified", 300000, "unknown", None),
            ("verified", 140000, "at-least-over", 1000),
            ("conflict", None, "unknown", None),
            ("missing", None, "unknown", None),
        ):
            data2["rules"][0].update(source=source, cap=cap)
            check = self.compute("ad-spend-audit", data2)["checks"][0]
            self.assertEqual((check["status"], check["over"], check["missing"]), (status, over, ["B"]))
            self.assertIsNone(check["pacing"])

        bad = example("ad-spend-audit")
        bad["elapsed_ratio"] = 0
        self.compute("ad-spend-audit", bad, reject=True)

    def test_ad_performance_drop_funnel_decomposition(self):
        data = example("ad-performance-drop")
        out = self.compute("ad-performance-drop", data)
        self.assertEqual(out["total"]["baseline"]["cpa"], "1500.00")
        self.assertEqual(out["total"]["current"]["cpa"], "2179.49")
        self.assertEqual(out["total"]["delta_pct"]["cpa"], "45.30")
        self.assertEqual(out["total"]["primary_driver"], "ctr_drop")
        self.assertEqual(out["segments"][0]["id"], "C1")
        self.assertEqual(out["segments"][0]["primary_driver"], "ctr_drop")
        self.assertEqual(out["segments"][0]["excess_spend_vs_baseline_cpa"], 60000)

        # Zero conversions handled cleanly without crash
        z = example("ad-performance-drop")
        z["segments"][0]["current"]["conversions"] = 0
        z_out = self.compute("ad-performance-drop", z)
        self.assertIsNone(z_out["segments"][0]["current"]["cpa"])

        bad = example("ad-performance-drop")
        bad["metric"] = "clicks"
        self.compute("ad-performance-drop", bad, reject=True)

    def test_ad_creative_fatigue_classification_and_sample_floor(self):
        data = example("ad-creative-fatigue")
        data["creatives"].append({
            "id": "AD3",
            "name": "Tiny Test",
            "baseline": {"spend": 500, "impressions": 200, "clicks": 4, "conversions": 0},
            "recent": {"spend": 500, "impressions": 250, "clicks": 2, "conversions": 0},
        })
        data["creatives"].append({
            "id": "AD4",
            "name": "High Freq Watch",
            "baseline": {"spend": 20000, "impressions": 20000, "clicks": 400, "conversions": 10, "reach": 10000},
            "recent": {"spend": 20000, "impressions": 20000, "clicks": 380, "conversions": 10, "reach": 5000},
        })
        out = self.compute("ad-creative-fatigue", data)
        by_id = {c["id"]: c for c in out["creatives"]}
        self.assertEqual(by_id["AD1"]["status"], "fatigued")
        self.assertEqual(by_id["AD1"]["ctr_change_pct"], "-44.00")
        self.assertEqual(by_id["AD1"]["cpa_change_pct"], "87.50")
        self.assertEqual(by_id["AD2"]["status"], "healthy")
        self.assertEqual(by_id["AD3"]["status"], "insufficient-data")
        self.assertEqual(by_id["AD4"]["status"], "watch")
        self.assertEqual(by_id["AD4"]["recent_frequency"], "4.00")
        self.assertEqual(out["summary"]["counts"], {"fatigued": 1, "watch": 1, "healthy": 1, "insufficient-data": 1})

        bad = example("ad-creative-fatigue")
        bad["creatives"][0]["recent"]["spend"] = -5
        self.compute("ad-creative-fatigue", bad, reject=True)

    def test_wasted_search_terms_aggregation_and_ngrams(self):
        data = example("wasted-search-terms")
        # Duplicate row for same term/campaign/ad_group should aggregate before judging
        data["terms"].append({
            "term": "free crm tutorial",
            "campaign": "Search - Core",
            "ad_group": "CRM",
            "impressions": 200,
            "clicks": 5,
            "spend": 1000,
            "conversions": 0,
        })
        out = self.compute("wasted-search-terms", data)
        self.assertEqual(out["summary"]["total_terms"], 4)
        self.assertEqual(out["summary"]["flagged_count"], 3)
        self.assertEqual(out["summary"]["wasted_spend"], 12500)
        free_gram = next(g for g in out["waste_ngrams"] if g["ngram"] == "free")
        self.assertEqual(free_gram["zero_conv_term_count"], 2)
        self.assertEqual(free_gram["zero_conv_spend"], 9000)
        self.assertFalse(free_gram["appears_in_converting_terms"])
        crm_gram = next(g for g in out["waste_ngrams"] if g["ngram"] == "crm")
        self.assertTrue(crm_gram["appears_in_converting_terms"])

        # Zero conversions across entire file stays valid with target_cpa unavailable
        zero_conv = {
            "terms": [{"term": "bad query", "campaign": "C", "impressions": 100, "clicks": 6, "spend": 1200, "conversions": 0}]
        }
        z_out = self.compute("wasted-search-terms", zero_conv)
        self.assertIsNone(z_out["summary"]["target_cpa"])
        self.assertEqual(z_out["summary"]["target_cpa_source"], "unavailable")

    def test_ad_budget_reallocation_budget_neutral_and_capped(self):
        data = example("ad-budget-reallocation")
        out = self.compute("ad-budget-reallocation", data)
        self.assertTrue(out["summary"]["budget_neutral"])
        self.assertEqual(out["summary"]["reallocated_amount"], 2000)
        by_id = {c["id"]: c for c in out["campaigns"]}
        self.assertEqual((by_id["C1"]["recommended_budget"], by_id["C1"]["delta"]), (12000, 2000))
        self.assertEqual((by_id["C2"]["recommended_budget"], by_id["C2"]["delta"]), (18000, -2000))
        self.assertEqual((by_id["C3"]["role"], by_id["C3"]["delta"]), ("hold-learning", 0))

        # ROAS mode
        roas_in = {
            "goal": "roas",
            "target": 3.0,
            "max_shift_pct": 20,
            "min_conversions": 5,
            "campaigns": [
                {"id": "W", "name": "Winner", "current_budget": 10000, "spend": 50000, "conversions": 20, "revenue": 200000},
                {"id": "L", "name": "Loser", "current_budget": 10000, "spend": 50000, "conversions": 10, "revenue": 90000},
            ],
        }
        roas_out = self.compute("ad-budget-reallocation", roas_in)
        self.assertTrue(roas_out["summary"]["budget_neutral"])
        self.assertEqual(roas_out["summary"]["reallocated_amount"], 2000)

        bad = example("ad-budget-reallocation")
        bad["max_shift_pct"] = 80
        self.compute("ad-budget-reallocation", bad, reject=True)

    def test_ad_landing_page_check_severity_and_blocked_pages(self):
        data = example("ad-landing-page-check")
        data["pairs"].append({
            "ad_id": "AD3",
            "ad_name": "Blocked Page Ad",
            "url": "https://example.com/blocked",
            "spend": 20000,
            "fetch_status": "blocked",
            "checks": {},
        })
        out = self.compute("ad-landing-page-check", data)
        self.assertEqual(out["summary"]["counts"], {"fail": 1, "warn": 0, "unverified": 1, "pass": 1})
        self.assertEqual(out["summary"]["fail_spend"], 50000)
        self.assertEqual(out["summary"]["fail_spend_share_pct"], "50.00")
        self.assertEqual([p["ad_id"] for p in out["pairs"]], ["AD1", "AD3", "AD2"])

        bad = example("ad-landing-page-check")
        bad["pairs"][0]["fetch_status"] = "unknown"
        self.compute("ad-landing-page-check", bad, reject=True)

    def test_ad_creative_brief_weighted_groupings(self):
        data = example("ad-creative-brief")
        out = self.compute("ad-creative-brief", data)
        self.assertEqual(out["account"]["cpa"], "2567.57")
        by_fmt = {b["name"]: b for b in out["by_format"]}
        self.assertEqual(by_fmt["video"]["cpa"], "2187.50")
        self.assertEqual(by_fmt["static"]["cpa"], "5000.00")
        self.assertEqual(out["by_angle"][0]["name"], "problem-solution")
        self.assertEqual([f["id"] for f in out["fatigued_slots"]], ["AD2"])

        bad = example("ad-creative-brief")
        bad["goal"] = "roas"
        # Missing revenue for roas goal should reject cleanly
        self.compute("ad-creative-brief", bad, reject=True)


if __name__ == "__main__":
    unittest.main()
