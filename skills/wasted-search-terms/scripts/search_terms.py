"""Identify zero-conversion and high-CPA wasted Google Ads search terms and surface Unicode-aware waste n-grams.

Note: n-gram tokenization splits on Unicode word boundaries, so unspaced CJK queries stay as single tokens.
"""
import json
import math
import re
import sys
from collections import defaultdict
from decimal import Decimal, ROUND_HALF_UP

STOP_WORDS = {
    "a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "in", "is",
    "it", "of", "on", "or", "that", "the", "to", "was", "with", "vs",
    # Portuguese & German short stop words
    "de", "da", "do", "das", "dos", "em", "na", "no", "para", "por", "com", "sem",
    "der", "die", "das", "den", "dem", "des", "ein", "eine", "und", "für", "mit", "von", "zu", "im",
}
TOKEN_RE = re.compile(r"[^\W_]+", re.UNICODE)


def q2(value):
    return str(Decimal(str(value)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


def parse_conversions(v):
    if type(v) is bool or not isinstance(v, (int, float)) or not math.isfinite(v):
        raise ValueError("check conversions")
    dec = Decimal(str(v))
    if dec < 0:
        raise ValueError("check conversions")
    return dec


def fmt_number(dec):
    return int(dec) if dec == dec.to_integral_value() else float(dec)


def tokenize(term):
    return [t for t in TOKEN_RE.findall(term.lower()) if len(t) >= 2 and t not in STOP_WORDS]


def analyze(data):
    terms_in = data["terms"]
    if not isinstance(terms_in, list) or not terms_in:
        raise ValueError("check terms")
    min_clicks = data.get("min_clicks", 5)
    if type(min_clicks) is not int or min_clicks < 0:
        raise ValueError("check min_clicks")
    high_mult = data.get("high_cpa_multiplier", 1.5)
    if type(high_mult) is bool or not isinstance(high_mult, (int, float)) or not math.isfinite(high_mult) or high_mult <= 1:
        raise ValueError("check high_cpa_multiplier")

    # Aggregate duplicate rows by (normalized term, campaign, ad_group)
    grouped = {}
    for row in terms_in:
        term = row["term"]
        campaign = row["campaign"]
        ad_group = row.get("ad_group") or ""
        if not isinstance(term, str) or not term.strip():
            raise ValueError("check term")
        if not isinstance(campaign, str) or not campaign.strip():
            raise ValueError("check campaign")
        if not isinstance(ad_group, str):
            raise ValueError("check ad_group")
        for k in ("impressions", "clicks", "spend"):
            v = row[k]
            if type(v) is not int or v < 0:
                raise ValueError(f"check {k}")
        conv = parse_conversions(row["conversions"])
        key = (term.strip().lower(), campaign.strip(), ad_group.strip())
        if key not in grouped:
            grouped[key] = {
                "term": term.strip(),
                "campaign": campaign.strip(),
                "ad_group": ad_group.strip() or None,
                "impressions": 0,
                "clicks": 0,
                "spend": 0,
                "conversions": Decimal(0),
            }
        g = grouped[key]
        g["impressions"] += row["impressions"]
        g["clicks"] += row["clicks"]
        g["spend"] += row["spend"]
        g["conversions"] += conv

    rows = list(grouped.values())
    total_spend = sum(r["spend"] for r in rows)
    total_conv = sum((r["conversions"] for r in rows), Decimal(0))

    target_cpa_in = data.get("target_cpa")
    if target_cpa_in is not None:
        if type(target_cpa_in) is not int or target_cpa_in <= 0:
            raise ValueError("check target_cpa")
        target_cpa = Decimal(target_cpa_in)
        target_source = "provided"
    elif total_conv > 0:
        target_cpa = Decimal(total_spend) / total_conv
        target_source = "derived_from_account"
    else:
        target_cpa = None
        target_source = "unavailable"

    zero_min_in = data.get("zero_conv_min_spend")
    if zero_min_in is not None:
        if type(zero_min_in) is not int or zero_min_in < 0:
            raise ValueError("check zero_conv_min_spend")
        zero_min = Decimal(zero_min_in)
    elif target_cpa is not None:
        zero_min = target_cpa
    else:
        zero_min = None

    # Without conversions, a target CPA, or an explicit spend cutoff, conversion tracking may be missing: flag nothing.
    if zero_min is None:
        return {
            "status": "uncalibrated_no_conversions",
            "reason": "No conversions were recorded and neither target_cpa nor zero_conv_min_spend was provided; verify conversion tracking or supply a target CPA / spend cutoff before flagging terms as waste.",
            "summary": {
                "total_terms": len(rows),
                "total_spend": total_spend,
                "total_conversions": fmt_number(total_conv),
                "target_cpa": None,
                "target_cpa_source": target_source,
                "zero_conv_min_spend": None,
                "flagged_count": 0,
                "wasted_spend": None,
                "wasted_spend_share_pct": None,
            },
            "flagged_terms": [],
            "waste_ngrams": [],
        }

    converting_tokens = set()
    for r in rows:
        if r["conversions"] > 0:
            converting_tokens.update(tokenize(r["term"]))

    flagged = []
    wasted_spend = 0
    ngram_stats = defaultdict(lambda: {"spend": 0, "terms": set()})
    for r in rows:
        cpa = (Decimal(r["spend"]) / r["conversions"]) if r["conversions"] > 0 else None
        reason = None
        if r["conversions"] == 0:
            if r["spend"] > 0:
                toks = tokenize(r["term"])
                grams = set(toks) | {f"{toks[i]} {toks[i+1]}" for i in range(len(toks) - 1)}
                for g in grams:
                    ngram_stats[g]["spend"] += r["spend"]
                    ngram_stats[g]["terms"].add(r["term"].lower())
            if r["spend"] >= zero_min and r["clicks"] >= min_clicks:
                reason = "zero_conversion_waste"
        elif target_cpa is not None and cpa is not None and cpa > target_cpa * Decimal(str(high_mult)):
            reason = "high_cpa_waste"

        if reason:
            wasted_spend += r["spend"]
            flagged.append({
                "term": r["term"],
                "campaign": r["campaign"],
                "ad_group": r["ad_group"],
                "impressions": r["impressions"],
                "clicks": r["clicks"],
                "spend": r["spend"],
                "conversions": fmt_number(r["conversions"]),
                "cpa": q2(cpa) if cpa is not None else None,
                "reason": reason,
            })

    flagged.sort(key=lambda x: (-x["spend"], x["term"]))
    ngrams = []
    for gram, st in ngram_stats.items():
        if len(st["terms"]) >= 2:
            parts = set(gram.split())
            ngrams.append({
                "ngram": gram,
                "zero_conv_term_count": len(st["terms"]),
                "zero_conv_spend": st["spend"],
                "appears_in_converting_terms": bool(parts & converting_tokens),
            })
    ngrams.sort(key=lambda x: (-x["zero_conv_spend"], -x["zero_conv_term_count"], x["ngram"]))

    return {
        "status": "ok",
        "summary": {
            "total_terms": len(rows),
            "total_spend": total_spend,
            "total_conversions": fmt_number(total_conv),
            "target_cpa": q2(target_cpa) if target_cpa is not None else None,
            "target_cpa_source": target_source,
            "zero_conv_min_spend": q2(zero_min),
            "flagged_count": len(flagged),
            "wasted_spend": wasted_spend,
            "wasted_spend_share_pct": (
                q2(Decimal(wasted_spend) * Decimal(100) / Decimal(total_spend)) if total_spend else None
            ),
        },
        "flagged_terms": flagged,
        "waste_ngrams": ngrams[:15],
    }


if __name__ == "__main__":
    try:
        print(json.dumps(analyze(json.load(sys.stdin))))
    except (KeyError, ValueError, TypeError, ArithmeticError):
        sys.exit("Check terms, spend/counts, and thresholds. No search-term audit computed.")
