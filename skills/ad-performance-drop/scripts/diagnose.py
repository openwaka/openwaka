"""Decompose CPA or ROAS change between baseline and current periods into mix shift, CPM, CTR, CVR, and AOV drivers."""
import json
import math
import sys
from decimal import Decimal, ROUND_HALF_UP


def q2(value):
    return str(Decimal(str(value)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


def pct(cur, base):
    if cur is None or base is None or base == 0:
        return None
    return q2(((Decimal(cur) - Decimal(base)) * Decimal(100)) / Decimal(base))


def parse_conversions(val):
    if type(val) is bool or not isinstance(val, (int, float)) or not math.isfinite(val):
        raise ValueError("check conversions")
    dec = Decimal(str(val))
    if dec < 0:
        raise ValueError("check conversions")
    return dec


def fmt_number(dec):
    return int(dec) if dec == dec.to_integral_value() else float(dec)


def validate_stats(obj):
    out = {}
    for key in ("spend", "impressions", "clicks"):
        val = obj[key]
        if type(val) is not int or val < 0:
            raise ValueError(f"check {key}")
        out[key] = val
    out["conversions"] = parse_conversions(obj["conversions"])
    rev = obj.get("revenue")
    if rev is not None:
        if type(rev) is not int or rev < 0:
            raise ValueError("check revenue")
        out["revenue"] = rev
    return out


def raw_metrics(s):
    spend, imp, clicks, conv = Decimal(s["spend"]), Decimal(s["impressions"]), Decimal(s["clicks"]), s["conversions"]
    rev = Decimal(s["revenue"]) if "revenue" in s else None
    return {
        "spend": spend,
        "impressions": imp,
        "clicks": clicks,
        "conversions": conv,
        "revenue": rev,
        "cpm": (spend * Decimal(1000) / imp) if imp > 0 else None,
        "ctr": (clicks * Decimal(100) / imp) if imp > 0 else None,
        "cpc": (spend / clicks) if clicks > 0 else None,
        "cvr": (conv * Decimal(100) / clicks) if clicks > 0 else None,
        "cpa": (spend / conv) if conv > 0 else None,
        "roas": (rev / spend) if (rev is not None and spend > 0) else None,
        "aov": (rev / conv) if (rev is not None and conv > 0) else None,
    }


def display_metrics(s, r):
    return {
        "spend": s["spend"],
        "impressions": s["impressions"],
        "clicks": s["clicks"],
        "conversions": fmt_number(s["conversions"]),
        **({"revenue": s["revenue"]} if "revenue" in s else {}),
        "cpm": q2(r["cpm"]) if r["cpm"] is not None else None,
        "ctr_pct": q2(r["ctr"]) if r["ctr"] is not None else None,
        "cpc": q2(r["cpc"]) if r["cpc"] is not None else None,
        "cvr_pct": q2(r["cvr"]) if r["cvr"] is not None else None,
        "cpa": q2(r["cpa"]) if r["cpa"] is not None else None,
        "roas": q2(r["roas"]) if r["roas"] is not None else None,
        "aov": q2(r["aov"]) if r["aov"] is not None else None,
    }


def segment_log_terms(br, cr, goal):
    """Exact unrounded log-worsening terms for one segment (positive = higher CPA or lower ROAS)."""
    if br["conversions"] > 0 and cr["conversions"] == 0 and cr["clicks"] > 0:
        return {"cvr": float("inf")}, "cvr_drop"
    if br["clicks"] > 0 and cr["clicks"] == 0 and cr["impressions"] > 0:
        return {"ctr": float("inf")}, "ctr_drop"
    if goal == "roas" and br["revenue"] is not None and br["revenue"] > 0 and cr["revenue"] == 0 and cr["conversions"] > 0:
        return {"aov": float("inf")}, "aov_drop"
    terms = {}
    if br["cpm"] and cr["cpm"] and br["cpm"] > 0 and cr["cpm"] > 0:
        terms["cpm"] = math.log(float(cr["cpm"] / br["cpm"]))
    if br["ctr"] and cr["ctr"] and br["ctr"] > 0 and cr["ctr"] > 0:
        terms["ctr"] = -math.log(float(cr["ctr"] / br["ctr"]))
    if br["cvr"] and cr["cvr"] and br["cvr"] > 0 and cr["cvr"] > 0:
        terms["cvr"] = -math.log(float(cr["cvr"] / br["cvr"]))
    if goal == "roas":
        if br["aov"] and cr["aov"] and br["aov"] > 0 and cr["aov"] > 0:
            terms["aov"] = -math.log(float(cr["aov"] / br["aov"]))
    return terms, None


def normalized_worsening_shares(terms, forced):
    """Return dict of factor -> share in (0, 1] summing to 1, or empty dict if no worsening."""
    if forced:
        key = forced.replace("_drop", "").replace("_increase", "")
        return {key: 1.0}
    worsening = {k: v for k, v in terms.items() if v > 1e-6}
    if not worsening:
        return {}
    total_bad = sum(worsening.values())
    return {k: v / total_bad for k, v in worsening.items()}


def summarize_drivers(raw_terms, forced=None, total_worsened=False):
    if forced:
        key = forced.replace("_drop", "").replace("_increase", "")
        return {"primary_driver": forced, "worsening_shares_pct": {key: "100.00"}}
    if not raw_terms:
        return {"primary_driver": "insufficient_data", "worsening_shares_pct": {}}
    worsening = {k: v for k, v in raw_terms.items() if v > 1e-6}
    if not worsening:
        if total_worsened:
            return {"primary_driver": "insufficient_data", "worsening_shares_pct": {}}
        return {"primary_driver": "improved_or_flat", "worsening_shares_pct": {}}
    total_bad = sum(worsening.values())
    shares = {k: q2(v * 100.0 / total_bad) for k, v in sorted(worsening.items(), key=lambda kv: -kv[1])}
    top = next(iter(shares))
    labels = {
        "mix_shift": "mix_shift",
        "cpm": "cpm_increase",
        "ctr": "ctr_drop",
        "cvr": "cvr_drop",
        "aov": "aov_drop",
    }
    return {"primary_driver": labels[top], "worsening_shares_pct": shares}


def did_total_worsen(tot_br, tot_cr, goal):
    if goal == "cpa":
        if tot_br["cpa"] is not None and tot_cr["cpa"] is not None:
            return tot_cr["cpa"] > tot_br["cpa"]
        return tot_br["conversions"] > 0 and tot_cr["conversions"] == 0 and tot_cr["spend"] > 0
    if tot_br["roas"] is not None and tot_cr["roas"] is not None:
        return tot_cr["roas"] < tot_br["roas"]
    return tot_br["roas"] is not None and tot_br["roas"] > 0 and tot_cr["roas"] == 0 and tot_cr["spend"] > 0


def total_drivers(tot_br, tot_cr, parsed_segments, goal):
    """Separate mix shift (including new campaigns) from impact-weighted within-segment funnel changes."""
    worsened = did_total_worsen(tot_br, tot_cr, goal)
    if len(parsed_segments) == 1:
        terms, forced = segment_log_terms(parsed_segments[0]["br"], parsed_segments[0]["cr"], goal)
        return summarize_drivers(terms, forced, total_worsened=worsened)

    if tot_br["conversions"] > 0 and tot_cr["conversions"] == 0 and tot_cr["clicks"] > 0:
        return {"primary_driver": "cvr_drop", "worsening_shares_pct": {"cvr": "100.00"}}
    if tot_br["clicks"] > 0 and tot_cr["clicks"] == 0 and tot_cr["impressions"] > 0:
        return {"primary_driver": "ctr_drop", "worsening_shares_pct": {"ctr": "100.00"}}
    if goal == "roas" and tot_br["revenue"] is not None and tot_br["revenue"] > 0 and tot_cr["revenue"] == 0 and tot_cr["conversions"] > 0:
        return {"primary_driver": "aov_drop", "worsening_shares_pct": {"aov": "100.00"}}

    # Counterfactual mix-only efficiency: continuing segments keep their baseline rate, new segments enter at their current rate.
    c_spend_sum = sum((Decimal(s["c"]["spend"]) for s in parsed_segments), Decimal(0))
    mix_log = None
    within_log = None

    if c_spend_sum > 0:
        if goal == "cpa" and tot_br["cpa"] and tot_br["cpa"] > 0:
            expected_conv = Decimal(0)
            for s in parsed_segments:
                if s["c"]["spend"] <= 0:
                    continue
                if s["b"]["spend"] > 0:
                    expected_conv += Decimal(s["c"]["spend"]) * (s["b"]["conversions"] / Decimal(s["b"]["spend"]))
                else:
                    expected_conv += s["c"]["conversions"]
            if expected_conv > 0:
                cpa_mix = c_spend_sum / expected_conv
                mix_log = math.log(float(cpa_mix / tot_br["cpa"]))
                if tot_cr["cpa"] and tot_cr["cpa"] > 0:
                    within_log = math.log(float(tot_cr["cpa"] / cpa_mix))
        elif goal == "roas" and tot_br["roas"] and tot_br["roas"] > 0:
            if all("revenue" in s["b"] and "revenue" in s["c"] for s in parsed_segments):
                expected_rev = Decimal(0)
                for s in parsed_segments:
                    if s["c"]["spend"] <= 0:
                        continue
                    if s["b"]["spend"] > 0:
                        expected_rev += Decimal(s["c"]["spend"]) * (Decimal(s["b"]["revenue"]) / Decimal(s["b"]["spend"]))
                    else:
                        expected_rev += Decimal(s["c"]["revenue"])
                if expected_rev > 0:
                    roas_mix = expected_rev / c_spend_sum
                    mix_log = -math.log(float(roas_mix / tot_br["roas"]))
                    if tot_cr["roas"] and tot_cr["roas"] > 0:
                        within_log = -math.log(float(tot_cr["roas"] / roas_mix))

    combined = {}
    if mix_log is not None and mix_log > 1e-6:
        combined["mix_shift"] = mix_log

    # Attribute the within-segment worsening magnitude across funnel drivers by each continuing segment's positive impact
    # (excess spend vs baseline CPA, or lost revenue vs baseline ROAS), so zero-conversion segments scale by their spend.
    if within_log is not None and within_log > 1e-6:
        seg_parts = []
        for s in parsed_segments:
            if s["b"]["spend"] <= 0 or s["c"]["spend"] <= 0:
                continue
            impact = s["excess"] if goal == "cpa" else s["lost_rev"]
            if impact is None or impact <= 0:
                continue
            terms, forced = segment_log_terms(s["br"], s["cr"], goal)
            shares = normalized_worsening_shares(terms, forced)
            if shares:
                seg_parts.append((float(impact), shares))
        total_impact = sum(w for w, _ in seg_parts)
        if total_impact > 0:
            for w, shares in seg_parts:
                seg_mag = within_log * (w / total_impact)
                for k, sh in shares.items():
                    combined[k] = combined.get(k, 0.0) + seg_mag * sh

    if not combined:
        if worsened:
            return {"primary_driver": "insufficient_data", "worsening_shares_pct": {}}
        return {"primary_driver": "improved_or_flat", "worsening_shares_pct": {}}
    return summarize_drivers(combined, total_worsened=worsened)


def diagnose(data):
    goal = data.get("metric", "cpa")
    if goal not in ("cpa", "roas"):
        raise ValueError("check metric")
    segments_in = data["segments"]
    if not isinstance(segments_in, list) or not segments_in:
        raise ValueError("check segments")
    seen = set()
    tot_b = {"spend": 0, "impressions": 0, "clicks": 0, "conversions": Decimal(0)}
    tot_c = {"spend": 0, "impressions": 0, "clicks": 0, "conversions": Decimal(0)}
    all_have_rev = True
    tot_b_rev = 0
    tot_c_rev = 0
    parsed = []
    seg_out = []

    for seg in segments_in:
        sid = seg["id"]
        name = seg.get("name", sid)
        if not isinstance(sid, str) or not sid.strip() or sid in seen:
            raise ValueError("check segment id")
        if not isinstance(name, str) or not name.strip():
            raise ValueError("check segment name")
        seen.add(sid)
        b = validate_stats(seg["baseline"])
        c = validate_stats(seg["current"])
        if goal == "roas" and ("revenue" not in b or "revenue" not in c):
            raise ValueError("check revenue for roas metric")
        for k in ("spend", "impressions", "clicks"):
            tot_b[k] += b[k]
            tot_c[k] += c[k]
        tot_b["conversions"] += b["conversions"]
        tot_c["conversions"] += c["conversions"]
        if "revenue" in b and "revenue" in c:
            tot_b_rev += b["revenue"]
            tot_c_rev += c["revenue"]
        else:
            all_have_rev = False

        br, cr = raw_metrics(b), raw_metrics(c)
        bm, cm = display_metrics(b, br), display_metrics(c, cr)
        terms, forced = segment_log_terms(br, cr, goal)
        drv = summarize_drivers(terms, forced, total_worsened=did_total_worsen(br, cr, goal))

        excess = None
        if br["cpa"] is not None:
            if cr["cpa"] is not None:
                excess = int((Decimal(c["spend"]) - c["conversions"] * br["cpa"]).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
            elif c["spend"] > 0 and c["conversions"] == 0:
                excess = c["spend"]

        lost_rev = None
        if br["roas"] is not None and "revenue" in c:
            expected_rev = Decimal(c["spend"]) * br["roas"]
            lost_rev = int((expected_rev - Decimal(c["revenue"])).quantize(Decimal("1"), rounding=ROUND_HALF_UP))

        parsed.append({"id": sid, "b": b, "c": c, "br": br, "cr": cr, "excess": excess, "lost_rev": lost_rev})

        seg_out.append({
            "id": sid,
            "name": name,
            "baseline": bm,
            "current": cm,
            "delta_pct": {
                "spend": pct(c["spend"], b["spend"]),
                "cpm": pct(cr["cpm"], br["cpm"]),
                "ctr": pct(cr["ctr"], br["ctr"]),
                "cvr": pct(cr["cvr"], br["cvr"]),
                "cpa": pct(cr["cpa"], br["cpa"]),
                "roas": pct(cr["roas"], br["roas"]),
                "aov": pct(cr["aov"], br["aov"]),
            },
            "excess_spend_vs_baseline_cpa": excess,
            "lost_revenue_vs_baseline_roas": lost_rev,
            **drv,
        })

    if all_have_rev:
        tot_b["revenue"] = tot_b_rev
        tot_c["revenue"] = tot_c_rev
    tot_br, tot_cr = raw_metrics(tot_b), raw_metrics(tot_c)
    tot_bm, tot_cm = display_metrics(tot_b, tot_br), display_metrics(tot_c, tot_cr)

    if goal == "roas":
        seg_out.sort(key=lambda r: (r["lost_revenue_vs_baseline_roas"] is None, -(r["lost_revenue_vs_baseline_roas"] or 0), -r["current"]["spend"]))
    else:
        seg_out.sort(key=lambda r: (r["excess_spend_vs_baseline_cpa"] is None, -(r["excess_spend_vs_baseline_cpa"] or 0), -r["current"]["spend"]))

    return {
        "metric": goal,
        "baseline_label": data.get("baseline_label", "baseline"),
        "current_label": data.get("current_label", "current"),
        "total": {
            "baseline": tot_bm,
            "current": tot_cm,
            "delta_pct": {
                "spend": pct(tot_c["spend"], tot_b["spend"]),
                "cpm": pct(tot_cr["cpm"], tot_br["cpm"]),
                "ctr": pct(tot_cr["ctr"], tot_br["ctr"]),
                "cvr": pct(tot_cr["cvr"], tot_br["cvr"]),
                "cpa": pct(tot_cr["cpa"], tot_br["cpa"]),
                "roas": pct(tot_cr["roas"], tot_br["roas"]),
                "aov": pct(tot_cr["aov"], tot_br["aov"]),
            },
            **total_drivers(tot_br, tot_cr, parsed, goal),
        },
        "segments": seg_out,
    }


if __name__ == "__main__":
    try:
        print(json.dumps(diagnose(json.load(sys.stdin))))
    except (KeyError, ValueError, TypeError, ArithmeticError):
        sys.exit("Check segments, baseline/current metrics, and goal. No diagnosis computed.")
