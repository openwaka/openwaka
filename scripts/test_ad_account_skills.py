"""Run the eight ad-account skill examples and verify business boundaries, API-shaped inputs, and invalid rejections."""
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

    def test_ad_performance_drop_funnel_mix_shift_low_ctr_and_roas_ranking(self):
        data = example("ad-performance-drop")
        out = self.compute("ad-performance-drop", data)
        self.assertEqual(out["total"]["baseline"]["cpa"], "1500.00")
        self.assertEqual(out["total"]["current"]["cpa"], "2179.49")
        self.assertEqual(out["total"]["delta_pct"]["cpa"], "45.30")
        self.assertEqual(out["total"]["primary_driver"], "ctr_drop")
        self.assertEqual(out["segments"][0]["id"], "C1")
        self.assertEqual(out["segments"][0]["primary_driver"], "ctr_drop")
        self.assertEqual(out["segments"][0]["excess_spend_vs_baseline_cpa"], 60000)

        # Pure mix shift: both campaigns have unchanged CPM/CTR/CVR, spend moves from cheap to expensive
        mix = {
            "metric": "cpa",
            "segments": [
                {
                    "id": "cheap",
                    "name": "Brand",
                    "baseline": {"spend": 80000, "impressions": 80000, "clicks": 1600, "conversions": 80},
                    "current": {"spend": 20000, "impressions": 20000, "clicks": 400, "conversions": 20},
                },
                {
                    "id": "expensive",
                    "name": "Prospecting",
                    "baseline": {"spend": 20000, "impressions": 20000, "clicks": 400, "conversions": 4},
                    "current": {"spend": 80000, "impressions": 80000, "clicks": 1600, "conversions": 16},
                },
            ],
        }
        mix_out = self.compute("ad-performance-drop", mix)
        self.assertEqual(mix_out["total"]["primary_driver"], "mix_shift")
        self.assertEqual(mix_out["total"]["worsening_shares_pct"], {"mix_shift": "100.00"})
        self.assertTrue(all(s["primary_driver"] == "improved_or_flat" for s in mix_out["segments"]))

        # Low-CTR display campaign (0.044% -> 0.036%): unrounded drivers catch CTR drop rather than 0.00%
        low_ctr = {
            "metric": "cpa",
            "segments": [
                {
                    "id": "disp",
                    "name": "Display",
                    "baseline": {"spend": 100000, "impressions": 1000000, "clicks": 440, "conversions": 11.0},
                    "current": {"spend": 100000, "impressions": 1000000, "clicks": 360, "conversions": 9.0},
                }
            ],
        }
        low_out = self.compute("ad-performance-drop", low_ctr)
        self.assertEqual(low_out["total"]["primary_driver"], "ctr_drop")
        self.assertEqual(low_out["segments"][0]["delta_pct"]["ctr"], "-18.18")

        # ROAS metric ranks by lost revenue against baseline ROAS (not CPA excess spend)
        roas_data = {
            "metric": "roas",
            "segments": [
                {
                    "id": "roas_up",
                    "name": "Higher ROAS Lower Conv",
                    "baseline": {"spend": 50000, "impressions": 50000, "clicks": 1000, "conversions": 20, "revenue": 100000},
                    "current": {"spend": 50000, "impressions": 50000, "clicks": 1000, "conversions": 15, "revenue": 120000},
                },
                {
                    "id": "aov_halved",
                    "name": "ROAS Halved by AOV",
                    "baseline": {"spend": 50000, "impressions": 50000, "clicks": 1000, "conversions": 25.5, "revenue": 200000},
                    "current": {"spend": 50000, "impressions": 50000, "clicks": 1000, "conversions": 25.5, "revenue": 100000},
                },
            ],
        }
        roas_out = self.compute("ad-performance-drop", roas_data)
        self.assertEqual(roas_out["segments"][0]["id"], "aov_halved")
        self.assertEqual(roas_out["segments"][0]["lost_revenue_vs_baseline_roas"], 100000)
        self.assertEqual(roas_out["segments"][0]["primary_driver"], "aov_drop")
        self.assertEqual(roas_out["segments"][1]["lost_revenue_vs_baseline_roas"], -20000)

        # Zero conversions handled cleanly without crash
        z = example("ad-performance-drop")
        z["segments"][0]["current"]["conversions"] = 0
        z_out = self.compute("ad-performance-drop", z)
        self.assertIsNone(z_out["segments"][0]["current"]["cpa"])

        # Case 1: Conversions stop in a big campaign while spend only ticks up 2% -> cvr_drop (NOT mix_shift)
        for goal in ("cpa", "roas"):
            stop_big = {
                "metric": goal,
                "segments": [
                    {
                        "id": "A",
                        "name": "Big A",
                        "baseline": {"spend": 100000, "impressions": 1000000, "clicks": 10000, "conversions": 90, "revenue": 270000},
                        "current": {"spend": 102000, "impressions": 1020000, "clicks": 10200, "conversions": 0, "revenue": 0},
                    },
                    {
                        "id": "B",
                        "name": "Steady B",
                        "baseline": {"spend": 100000, "impressions": 1000000, "clicks": 10000, "conversions": 100, "revenue": 300000},
                        "current": {"spend": 100000, "impressions": 1000000, "clicks": 10000, "conversions": 100, "revenue": 300000},
                    },
                ],
            }
            out_stop = self.compute("ad-performance-drop", stop_big)
            self.assertEqual(out_stop["total"]["primary_driver"], "cvr_drop", f"failed stop_big for {goal}")
            self.assertGreater(float(out_stop["total"]["worsening_shares_pct"]["cvr"]), 95.0)

        # Case 2: New expensive campaign launches while existing stays flat -> mix_shift (NEVER improved_or_flat)
        for goal in ("cpa", "roas"):
            new_exp = {
                "metric": goal,
                "segments": [
                    {
                        "id": "A",
                        "name": "Existing A",
                        "baseline": {"spend": 100000, "impressions": 1000000, "clicks": 10000, "conversions": 100, "revenue": 400000},
                        "current": {"spend": 100000, "impressions": 1000000, "clicks": 10000, "conversions": 100, "revenue": 400000},
                    },
                    {
                        "id": "NEW",
                        "name": "New Expensive",
                        "baseline": {"spend": 0, "impressions": 0, "clicks": 0, "conversions": 0, "revenue": 0},
                        "current": {"spend": 100000, "impressions": 1000000, "clicks": 10000, "conversions": 20, "revenue": 80000},
                    },
                ],
            }
            out_new = self.compute("ad-performance-drop", new_exp)
            self.assertEqual(out_new["total"]["primary_driver"], "mix_shift", f"failed new_exp for {goal}")
            self.assertEqual(out_new["total"]["worsening_shares_pct"], {"mix_shift": "100.00"})

        # Case 3: Tiny campaign loses its conversion while Main campaign's CPM doubles -> cpm_increase (NOT cvr_drop)
        for goal in ("cpa", "roas"):
            tiny_zero = {
                "metric": goal,
                "segments": [
                    {
                        "id": "MAIN",
                        "name": "Main",
                        "baseline": {"spend": 100000, "impressions": 1000000, "clicks": 10000, "conversions": 100, "revenue": 300000},
                        "current": {"spend": 200000, "impressions": 1000000, "clicks": 10000, "conversions": 100, "revenue": 300000},
                    },
                    {
                        "id": "TINY",
                        "name": "Tiny",
                        "baseline": {"spend": 500, "impressions": 5000, "clicks": 50, "conversions": 0.1, "revenue": 300},
                        "current": {"spend": 500, "impressions": 5000, "clicks": 50, "conversions": 0, "revenue": 0},
                    },
                ],
            }
            out_tiny = self.compute("ad-performance-drop", tiny_zero)
            self.assertEqual(out_tiny["total"]["primary_driver"], "cpm_increase", f"failed tiny_zero for {goal}")
            self.assertGreater(float(out_tiny["total"]["worsening_shares_pct"]["cpm"]), 95.0)

        bad = example("ad-performance-drop")
        bad["metric"] = "clicks"
        self.compute("ad-performance-drop", bad, reject=True)

    def test_ad_creative_fatigue_classification_sample_floor_and_fractional_conv(self):
        data = example("ad-creative-fatigue")
        data["creatives"][0]["baseline"]["conversions"] = 25.5
        data["creatives"][0]["recent"]["conversions"] = 12.5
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
        self.assertEqual(by_id["AD1"]["recent_cpa"], "3600.00")
        self.assertEqual(by_id["AD2"]["status"], "healthy")
        self.assertEqual(by_id["AD3"]["status"], "insufficient-data")
        self.assertEqual(by_id["AD4"]["status"], "watch")
        self.assertEqual(by_id["AD4"]["recent_frequency"], "4.00")
        self.assertEqual(out["summary"]["counts"], {"fatigued": 1, "watch": 1, "healthy": 1, "insufficient-data": 1})

        bad = example("ad-creative-fatigue")
        bad["creatives"][0]["recent"]["spend"] = -5
        self.compute("ad-creative-fatigue", bad, reject=True)

    def test_wasted_search_terms_aggregation_unicode_and_zero_conv_guard(self):
        data = example("wasted-search-terms")
        data["terms"][2]["conversions"] = 4.5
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
        self.assertEqual(out["status"], "ok")
        self.assertEqual(out["summary"]["total_terms"], 4)
        self.assertEqual(out["summary"]["total_conversions"], 4.5)
        self.assertEqual(out["summary"]["flagged_count"], 3)
        self.assertEqual(out["summary"]["wasted_spend"], 12500)
        free_gram = next(g for g in out["waste_ngrams"] if g["ngram"] == "free")
        self.assertEqual(free_gram["zero_conv_term_count"], 2)
        self.assertEqual(free_gram["zero_conv_spend"], 9000)
        self.assertFalse(free_gram["appears_in_converting_terms"])
        crm_gram = next(g for g in out["waste_ngrams"] if g["ngram"] == "crm")
        self.assertTrue(crm_gram["appears_in_converting_terms"])

        # Zero conversions with no target_cpa and no zero_conv_min_spend -> flag NOTHING
        zero_conv = {
            "terms": [
                {"term": "b2b crm pricing", "campaign": "C", "impressions": 200, "clicks": 10, "spend": 2500, "conversions": 0},
                {"term": "crm demo", "campaign": "C", "impressions": 150, "clicks": 8, "spend": 1800, "conversions": 0},
            ]
        }
        z_out = self.compute("wasted-search-terms", zero_conv)
        self.assertEqual(z_out["status"], "uncalibrated_no_conversions")
        self.assertEqual(z_out["summary"]["flagged_count"], 0)
        self.assertIsNone(z_out["summary"]["wasted_spend"])
        self.assertIsNone(z_out["summary"]["wasted_spend_share_pct"])
        self.assertEqual(z_out["flagged_terms"], [])
        self.assertEqual(z_out["waste_ngrams"], [])
        self.assertIn("conversion tracking", z_out["reason"].lower())

        # Unicode accented words (Portuguese & German) stay intact in n-grams
        intl = {
            "target_cpa": 2000,
            "min_clicks": 5,
            "terms": [
                {"term": "crm grátis", "campaign": "BR", "impressions": 300, "clicks": 12, "spend": 3000, "conversions": 0},
                {"term": "planilha grátis", "campaign": "BR", "impressions": 250, "clicks": 10, "spend": 2500, "conversions": 0},
                {"term": "crm günstig kaufen", "campaign": "DE", "impressions": 200, "clicks": 9, "spend": 2200, "conversions": 0},
                {"term": "software günstig", "campaign": "DE", "impressions": 200, "clicks": 8, "spend": 2100, "conversions": 0},
            ],
        }
        intl_out = self.compute("wasted-search-terms", intl)
        grams = {g["ngram"]: g for g in intl_out["waste_ngrams"]}
        self.assertIn("grátis", grams)
        self.assertIn("günstig", grams)
        self.assertNotIn("gr", grams)
        self.assertNotIn("tis", grams)

    def test_ad_budget_reallocation_neutral_shared_budget_types_and_zero_headroom(self):
        data = example("ad-budget-reallocation")
        out = self.compute("ad-budget-reallocation", data)
        self.assertTrue(out["summary"]["budget_neutral"])
        self.assertEqual(out["summary"]["budget_type"], "daily")
        self.assertEqual(out["summary"]["reallocated_amount"], 2000)
        by_id = {c["id"]: c for c in out["campaigns"]}
        self.assertEqual((by_id["C1"]["recommended_budget"], by_id["C1"]["delta"]), (12000, 2000))
        self.assertEqual((by_id["C2"]["recommended_budget"], by_id["C2"]["delta"]), (18000, -2000))
        self.assertEqual((by_id["C3"]["role"], by_id["C3"]["delta"]), ("hold-learning", 0))

        # Known impression_share_lost_budget_pct == 0 must NOT get a raise
        no_headroom = {
            "goal": "cpa",
            "target": 2500,
            "max_shift_pct": 20,
            "campaigns": [
                {"id": "G1", "name": "Not Limited", "budget_type": "daily", "current_budget": 10000, "spend": 70000, "conversions": 40.5, "impression_share_lost_budget_pct": 0},
                {"id": "M1", "name": "Donor", "budget_type": "daily", "current_budget": 20000, "spend": 140000, "conversions": 35.0},
            ],
        }
        nh_out = self.compute("ad-budget-reallocation", no_headroom)
        nh_by_id = {c["id"]: c for c in nh_out["campaigns"]}
        self.assertEqual(nh_by_id["G1"]["role"], "keep-not-budget-limited")
        self.assertEqual(nh_by_id["G1"]["delta"], 0)
        self.assertEqual(nh_out["summary"]["reallocated_amount"], 0)

        # Shared budget counted ONCE across member campaigns
        shared = {
            "goal": "cpa",
            "target": 2500,
            "max_shift_pct": 20,
            "campaigns": [
                {"id": "C1", "name": "Shared A", "budget_type": "daily", "shared_budget_id": "SB-1", "current_budget": 10000, "spend": 35000, "conversions": 20.5, "impression_share_lost_budget_pct": 30},
                {"id": "C2", "name": "Shared B", "budget_type": "daily", "shared_budget_id": "SB-1", "current_budget": 10000, "spend": 35000, "conversions": 19.5, "impression_share_lost_budget_pct": 40},
                {"id": "C3", "name": "Inefficient", "budget_type": "daily", "current_budget": 20000, "spend": 140000, "conversions": 35.0},
            ],
        }
        sh_out = self.compute("ad-budget-reallocation", shared)
        # Shared budget ($100) counted ONCE + C3 ($200) = $300 total (not $400!)
        self.assertEqual(sh_out["summary"]["total_current_budget"], 30000)
        self.assertEqual(sh_out["summary"]["reallocated_amount"], 2000)
        sh_row = next(c for c in sh_out["campaigns"] if c["id"] == "SB-1")
        self.assertEqual(sh_row["member_campaigns"], ["C1", "C2"])
        self.assertEqual(sh_row["recommended_budget"], 12000)

        # Mixing daily and lifetime budgets must be rejected
        mixed = {
            "goal": "cpa",
            "target": 2500,
            "campaigns": [
                {"id": "D1", "name": "Daily", "budget_type": "daily", "current_budget": 10000, "spend": 50000, "conversions": 30},
                {"id": "L1", "name": "Lifetime", "budget_type": "lifetime", "current_budget": 500000, "spend": 100000, "conversions": 20},
            ],
        }
        self.compute("ad-budget-reallocation", mixed, reject=True)

        bad = example("ad-budget-reallocation")
        bad["max_shift_pct"] = 80
        self.compute("ad-budget-reallocation", bad, reject=True)

    def test_ad_landing_page_check_severity_broken_vs_blocked_and_fractional_conv(self):
        data = example("ad-landing-page-check")
        data["pairs"][0]["conversions"] = 6.5
        data["pairs"].append({
            "ad_id": "AD3",
            "ad_name": "Timed Out Read",
            "url": "https://example.com/timeout",
            "spend": 20000,
            "fetch_status": "blocked",
            "checks": {},
        })
        data["pairs"].append({
            "ad_id": "AD4",
            "ad_name": "Confirmed 404 Page",
            "url": "https://example.com/missing",
            "spend": 10000,
            "fetch_status": "error",
            "checks": {},
        })
        out = self.compute("ad-landing-page-check", data)
        self.assertEqual(out["summary"]["counts"], {"fail": 2, "warn": 0, "unverified": 1, "pass": 1})
        self.assertEqual(out["summary"]["mismatch_spend"], 50000)
        self.assertEqual(out["summary"]["broken_spend"], 10000)
        self.assertEqual(out["summary"]["fail_spend"], 60000)
        by_id = {p["ad_id"]: p for p in out["pairs"]}
        self.assertEqual(by_id["AD3"]["status"], "unverified")
        self.assertEqual(by_id["AD4"]["fail_reason"], "broken_page")
        self.assertEqual(by_id["AD1"]["conversions"], 6.5)

        bad = example("ad-landing-page-check")
        bad["pairs"][0]["fetch_status"] = "unknown"
        self.compute("ad-landing-page-check", bad, reject=True)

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
