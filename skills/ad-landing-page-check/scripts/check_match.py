"""Score ad-to-landing-page message match pairs and prioritize fixes by severity and spend.

fetch_status semantics:
- "ok": page loaded and content was inspected
- "error": confirmed broken destination page that real visitors hit (e.g. HTTP 404, 410, 5xx)
- "blocked": temporary read failure, timeout, network error, or bot challenge (unverified, not fail)
- "not_fetched": page was not fetched (unverified)
"""
import json
import math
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


def parse_conversions(v):
    if v is None:
        return None
    if type(v) is bool or not isinstance(v, (int, float)) or not math.isfinite(v):
        raise ValueError("check conversions")
    dec = Decimal(str(v))
    if dec < 0:
        raise ValueError("check conversions")
    return int(dec) if dec == dec.to_integral_value() else float(dec)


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
    mismatch_spend = 0
    broken_spend = 0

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
        conversions = parse_conversions(item.get("conversions"))
        if type(spend) is not int or spend < 0:
            raise ValueError("check spend")
        if clicks is not None and (type(clicks) is not int or clicks < 0):
            raise ValueError("check clicks")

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
        has_critical_mismatch = any(k in CRITICAL_KEYS for k in mismatches)

        if fetch_status == "error":
            status = "fail"
            fail_reason = "broken_page"
        elif fetch_status in ("blocked", "not_fetched"):
            status = "unverified"
            fail_reason = None
        elif has_critical_mismatch:
            status = "fail"
            fail_reason = "message_mismatch"
        elif mismatches or partials:
            status = "warn"
            fail_reason = None
        elif unverified:
            status = "unverified"
            fail_reason = None
        else:
            status = "pass"
            fail_reason = None

        counts[status] += 1
        total_spend += spend
        if status == "fail":
            fail_spend += spend
            if fail_reason == "broken_page":
                broken_spend += spend
            else:
                mismatch_spend += spend
        if fetch_status == "error":
            issue_counter["broken_page"] += 1
        elif fetch_status == "ok":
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
            **({"fail_reason": fail_reason} if fail_reason else {}),
            "mismatches": mismatches if fetch_status == "ok" else [],
            "partials": partials if fetch_status == "ok" else [],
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
            "mismatch_spend": mismatch_spend,
            "broken_spend": broken_spend,
            "fail_spend_share_pct": (
                q2(Decimal(fail_spend) * Decimal(100) / Decimal(total_spend)) if total_spend else None
            ),
            "mismatch_spend_share_pct": (
                q2(Decimal(mismatch_spend) * Decimal(100) / Decimal(total_spend)) if total_spend else None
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
