"""Run the packaged skill examples and perturb the inputs at business boundaries."""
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


class ClientWorkflows(unittest.TestCase):
    def compute(self, skill, data, *, reject=False):
        script, = (SKILLS / skill / "scripts").glob("*.py")
        result = subprocess.run([sys.executable, "-B", str(script)], input=json.dumps(data),
                                capture_output=True, text=True, check=False)
        if reject:
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(result.stdout, "")
            self.assertNotIn("Traceback", result.stderr)
            self.assertNotIn("private-key", result.stderr)
            return
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout)

    def test_weighted_return_and_incomplete_channels(self):
        data = example("client-report")
        self.assertEqual(self.compute("client-report", data)["total"]["roas"], "2.50")
        data["rows"].pop()
        data["rows"][0]["spend"] = 0
        partial = self.compute("client-report", data)
        self.assertIsNone(partial["channels"]["search"]["roas"])
        self.assertEqual(partial["missing"], ["social"])
        self.assertIsNone(partial["total"])

    def test_report_rejects_cross_client_period_and_duplicates(self):
        for field, value in (("client", "private-key"), ("period", "prior"), ("channel", "social"),
                             ("spend", True), ("revenue", 1.5)):
            data = example("client-report")
            data["rows"][0][field] = value
            self.compute("client-report", data, reject=True)
        data = example("client-report")
        data["client"] = None
        for row in data["rows"]:
            row["client"] = None
        self.compute("client-report", data, reject=True)

    def test_signature_cutoff_and_late_payment(self):
        data = example("contract-reconciliation")
        data["signed"].update({"same": "2026-03-01T20:37:00Z", "pending": None})
        data["entries"].append(dict(data["entries"][1], id="P2", posted="2026-03-01T20:38:00Z"))
        review = self.compute("contract-reconciliation", data)
        self.assertEqual(review["signatures"], {"base/buyer": "future", "same": "by-cutoff", "pending": "unknown"})
        self.assertEqual(review["excluded"], ["P2"])
        self.assertEqual(review["open_amount"], 7000)
        data["as_of"] = "2026-03-02T04:37:00"
        self.compute("contract-reconciliation", data, reject=True)

    def test_no_netting_or_orphan_credits(self):
        data = example("contract-reconciliation")
        invoice, receipt = data["entries"]
        data["entries"] += [dict(invoice, id="I2"), dict(receipt, kind="credit", id="P2", amount=9000)]
        result = self.compute("contract-reconciliation", data)
        self.assertEqual((result["open_amount"], result["excess"]), (10000, 2000))
        receipt["invoice"] = "private-key"
        self.compute("contract-reconciliation", data, reject=True)
        data["entries"] = []
        self.assertIsNone(self.compute("contract-reconciliation", data)["open_amount"])

    def test_job_loss_excludes_estimates_and_handles_zero_revenue(self):
        data = example("client-profitability")
        data["rows"][-1]["amount"] = 81000
        review = self.compute("client-profitability", data)
        self.assertEqual((review["profit"], review["margin_pct"], review["excluded"]), (-1000, "-10.00", ["Q"]))
        data["rows"][0]["amount"] = 0
        result = self.compute("client-profitability", data)
        self.assertEqual(result["profit"], -11000)
        self.assertIsNone(result["margin_pct"])

    def test_incomplete_and_unrelated_job_lines(self):
        data = example("client-profitability")
        data["complete"] = False
        self.assertIsNone(self.compute("client-profitability", data)["profit"])
        data["complete"] = True
        data["rows"] = data["rows"][:1]
        self.assertIsNone(self.compute("client-profitability", data)["profit"])
        for field, value in (("client", "private-key"), ("job", "other"), ("id", "L")):
            data = example("client-profitability")
            data["rows"][0][field] = value
            self.compute("client-profitability", data, reject=True)

    def test_inclusive_dates_strict_increase_and_unknown_price(self):
        data = example("renewal-triage")
        base = data["rows"][1]
        data["rows"] += [dict(base, policy="late", expires="2026-03-03"),
                         dict(base, policy="past", expires="2025-12-31"),
                         dict(base, policy="today", expires=data["as_of"]),
                         dict(base, policy="free", old=0),
                         dict(base, policy="missing", new=None)]
        rows = self.compute("renewal-triage", data)
        self.assertEqual({k: r["match"] for k, r in rows.items()},
                         dict(A=False, B=True, late=False, past=False, today=True, free=None, missing=None))

    def test_distinct_policy_ids(self):
        for key in ("A", 1, None, " "):
            data = example("renewal-triage")
            data["rows"][1]["policy"] = key
            self.compute("renewal-triage", data, reject=True)

    def test_shared_cap_and_unverified_handoff(self):
        data = example("ad-spend-audit")
        data["rules"].append(dict(accounts=["A"], source="verified", cap=141000))
        data["rules"].append(dict(accounts=["B"], source="verified", cap=200000))
        result = self.compute("ad-spend-audit", data)
        pooled, individual, other = result["checks"]
        self.assertEqual(other["status"], "below")
        self.assertEqual((pooled["known"], pooled["over"], pooled["source"]), (312500, 12500, "handoff"))
        self.assertEqual(individual["status"], "at-cap")
        self.assertEqual(result["unverified_accounts"], ["A", "B"])

    def test_missing_spend_and_conflicting_limits(self):
        data = example("ad-spend-audit")
        data["rows"].pop()
        rule = data["rules"][0]
        for source, cap, status, over in (("verified", 300000, "unknown", None),
                                           ("verified", 140000, "at-least-over", 1000),
                                           ("conflict", None, "unknown", None),
                                           ("missing", None, "unknown", None)):
            rule.update(source=source, cap=cap)
            check = self.compute("ad-spend-audit", data)["checks"][0]
            self.assertEqual((check["status"], check["over"], check["missing"]), (status, over, ["B"]))

    def test_invalid_shared_membership(self):
        for members in ("AB", ["A", "A"], ["A", None]):
            data = example("ad-spend-audit")
            data["rules"][0]["accounts"] = members
            self.compute("ad-spend-audit", data, reject=True)
