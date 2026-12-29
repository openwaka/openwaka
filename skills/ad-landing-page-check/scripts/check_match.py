"""Score ad-to-landing-page message match pairs and prioritize fixes by severity and spend."""
import json
import sys
from collections import Counter
from decimal import Decimal, ROUND_HALF_UP

CHECK_KEYS = (
    "headline_match",
    "offer_match",
    "price_match",
    "cta_match",
    "above_fold_clarity",
    "tracking_params",
)
CRITICAL_KEYS = {"headline_match", "offer_match", "price_match"}
VALID_VALUES = {"match", "partial", "mismatch", "not_applicable", "unverified"}
VALID_FETCH = {"ok", "blocked", "error", "not_fetched"}


def q2(value):
    return str(Decimal(str(value)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


def check_match(data):
    pairs = data["pairs"]
    if not isinstance(pairs, list) or not pairs:
        raise ValueError("check pairs")
    seen = set()
    rows = []
    counts = {"fail": 0, "warn": 0, "unverified": 0, "pass": 0}
    issue_counter = Counter()
    total_spend = 0
    fail_spend = 0

    for item in pairs:
        ad_id = item["ad_id"]
        ad_name = item.get("ad_name", ad_id)
        url = item["url"]
        fetch_status = item["fetch_status"]
        if not isinstance(ad_id, str) or not ad_id.strip() or ad_id in seen:
            raise ValueError("check ad_id")
        if not isinstance(ad_name, str) or not ad_name.strip():
            raise ValueError("check ad_name")
        if not isinstance(url, str) or not url.strip():
            raise ValueError("check url")
        if fetch_status not in VALID_FETCH:
            raise ValueError("check fetch_status")
        seen.add(ad_id)

        spend = item.get("spend", 0)
        clicks = item.get("clicks")
        conversions = item.get("conversions")
        if type(spend) is not int or spend < 0:
            raise ValueError("check spend")
        if clicks is not None and (type(clicks) is not int or clicks < 0):
            raise ValueError("check clicks")
        if conversions is not None and (type(conversions) is not int or conversions < 0):
            raise ValueError("check conversions")

        checks = item["checks"]
        if not isinstance(checks, dict):
            raise ValueError("check checks")
        norm_checks = {}
        for key in CHECK_KEYS:
            val = checks.get(key, "unverified")
            if val not in VALID_VALUES:
                raise ValueError(f"check {key}")
            norm_checks[key] = val

        mismatches = [k for k, v in norm_checks.items() if v == "mismatch"]
        partials = [k for k, v in norm_checks.items() if v == "partial"]
        unverified = [k for k, v in norm_checks.items() if v == "unverified"]

        if fetch_status == "error" or any(k in CRITICAL_KEYS for k in mismatches):
            status = "fail"
        elif fetch_status in ("blocked", "not_fetched"):
            status = "unverified"
        elif mismatches or partials:
            status = "warn"
        elif unverified:
            status = "unverified"
        else:
            status = "pass"

        counts[status] += 1
        total_spend += spend
        if status == "fail":
            fail_spend += spend
        if fetch_status == "error":
            issue_counter["page_error"] += 1
        for k in mismatches:
            issue_counter[k] += 1
        for k in partials:
            issue_counter[f"{k}_partial"] += 1

        rows.append({
            "ad_id": ad_id,
            "ad_name": ad_name,
            "url": url,
            "spend": spend,
            "clicks": clicks,
            "conversions": conversions,
            "fetch_status": fetch_status,
            "status": status,
            "mismatches": mismatches,
            "partials": partials,
            "unverified": unverified,
        })

    order = {"fail": 0, "warn": 1, "unverified": 2, "pass": 3}
    rows.sort(key=lambda x: (order[x["status"]], -x["spend"], x["ad_id"]))
    return {
        "summary": {
            "total_pairs": len(rows),
            "counts": counts,
            "total_spend": total_spend,
            "fail_spend": fail_spend,
            "fail_spend_share_pct": (
                q2(Decimal(fail_spend) * Decimal(100) / Decimal(total_spend)) if total_spend else None
            ),
            "top_issues": [{"issue": k, "count": v} for k, v in issue_counter.most_common()],
        },
        "pairs": rows,
    }


if __name__ == "__main__":
    try:
        print(json.dumps(check_match(json.load(sys.stdin))))
    except (KeyError, ValueError, TypeError, ArithmeticError):
        sys.exit("Check pairs, fetch_status, spend, and check values. No landing-page audit computed.")
