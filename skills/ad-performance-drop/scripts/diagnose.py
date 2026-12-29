"""Decompose CPA or ROAS change between baseline and current periods into CPM, CTR, CVR, and AOV drivers."""
import json
import math
import sys
from decimal import Decimal, ROUND_HALF_UP


def q2(value):
    return str(Decimal(str(value)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


def pct(cur, base):
    if cur is None or base is None or base == 0:
        return None
    return q2(((Decimal(str(cur)) - Decimal(str(base))) * Decimal(100)) / Decimal(str(base)))


def validate_stats(obj):
    out = {}
    for key in ("spend", "impressions", "clicks", "conversions"):
        val = obj[key]
        if type(val) is not int or val < 0:
            raise ValueError(f"check {key}")
        out[key] = val
    rev = obj.get("revenue")
    if rev is not None:
        if type(rev) is not int or rev < 0:
            raise ValueError("check revenue")
        out["revenue"] = rev
    return out


def metrics(s):
    spend, imp, clicks, conv = s["spend"], s["impressions"], s["clicks"], s["conversions"]
    rev = s.get("revenue")
    cpm = (Decimal(spend) * Decimal(1000) / Decimal(imp)) if imp else None
    ctr = (Decimal(clicks) * Decimal(100) / Decimal(imp)) if imp else None
    cpc = (Decimal(spend) / Decimal(clicks)) if clicks else None
    cvr = (Decimal(conv) * Decimal(100) / Decimal(clicks)) if clicks else None
    cpa = (Decimal(spend) / Decimal(conv)) if conv else None
    roas = (Decimal(rev) / Decimal(spend)) if (rev is not None and spend) else None
    aov = (Decimal(rev) / Decimal(conv)) if (rev is not None and conv) else None
    return {
        "spend": spend,
        "impressions": imp,
        "clicks": clicks,
        "conversions": conv,
        **({"revenue": rev} if rev is not None else {}),
        "cpm": q2(cpm) if cpm is not None else None,
        "ctr_pct": q2(ctr) if ctr is not None else None,
        "cpc": q2(cpc) if cpc is not None else None,
        "cvr_pct": q2(cvr) if cvr is not None else None,
        "cpa": q2(cpa) if cpa is not None else None,
        "roas": q2(roas) if roas is not None else None,
        "aov": q2(aov) if aov is not None else None,
    }


def log_drivers(base_m, cur_m, goal):
    """Positive contribution means worsening (higher CPA or lower ROAS)."""
    b_cpm, c_cpm = base_m["cpm"], cur_m["cpm"]
    b_ctr, c_ctr = base_m["ctr_pct"], cur_m["ctr_pct"]
    b_cvr, c_cvr = base_m["cvr_pct"], cur_m["cvr_pct"]
    if base_m["conversions"] > 0 and cur_m["conversions"] == 0 and cur_m["clicks"] > 0:
        return {"primary_driver": "cvr_drop", "worsening_shares_pct": {"cvr": "100.00"}}
    if base_m["clicks"] > 0 and cur_m["clicks"] == 0 and cur_m["impressions"] > 0:
        return {"primary_driver": "ctr_drop", "worsening_shares_pct": {"ctr": "100.00"}}
    raw = {}
    if b_cpm and c_cpm and float(b_cpm) > 0 and float(c_cpm) > 0:
        raw["cpm"] = math.log(float(c_cpm) / float(b_cpm))
    if b_ctr and c_ctr and float(b_ctr) > 0 and float(c_ctr) > 0:
        raw["ctr"] = -math.log(float(c_ctr) / float(b_ctr))
    if b_cvr and c_cvr and float(b_cvr) > 0 and float(c_cvr) > 0:
        raw["cvr"] = -math.log(float(c_cvr) / float(b_cvr))
    if goal == "roas":
        b_aov, c_aov = base_m["aov"], cur_m["aov"]
        if b_aov and c_aov and float(b_aov) > 0 and float(c_aov) > 0:
            raw["aov"] = -math.log(float(c_aov) / float(b_aov))
    worsening = {k: v for k, v in raw.items() if v > 1e-6}
    if not raw:
        return {"primary_driver": "insufficient_data", "worsening_shares_pct": {}}
    if not worsening:
        return {"primary_driver": "improved_or_flat", "worsening_shares_pct": {}}
    total_bad = sum(worsening.values())
    shares = {k: q2(v * 100.0 / total_bad) for k, v in sorted(worsening.items(), key=lambda kv: -kv[1])}
    top = next(iter(shares))
    label = {"cpm": "cpm_increase", "ctr": "ctr_drop", "cvr": "cvr_drop", "aov": "aov_drop"}[top]
    return {"primary_driver": label, "worsening_shares_pct": shares}


def diagnose(data):
    goal = data.get("metric", "cpa")
    if goal not in ("cpa", "roas"):
        raise ValueError("check metric")
    segments_in = data["segments"]
    if not isinstance(segments_in, list) or not segments_in:
        raise ValueError("check segments")
    seen = set()
    tot_b = {"spend": 0, "impressions": 0, "clicks": 0, "conversions": 0}
    tot_c = {"spend": 0, "impressions": 0, "clicks": 0, "conversions": 0}
    all_have_rev = True
    tot_b_rev = 0
    tot_c_rev = 0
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
        for k in ("spend", "impressions", "clicks", "conversions"):
            tot_b[k] += b[k]
            tot_c[k] += c[k]
        if "revenue" in b and "revenue" in c:
            tot_b_rev += b["revenue"]
            tot_c_rev += c["revenue"]
        else:
            all_have_rev = False
        bm, cm = metrics(b), metrics(c)
        drv = log_drivers(bm, cm, goal)
        # Excess spend vs baseline CPA (positive = worse efficiency on current conversions)
        excess = None
        if bm["cpa"] is not None:
            if cm["cpa"] is not None:
                excess = int((Decimal(c["spend"]) - Decimal(c["conversions"]) * Decimal(bm["cpa"])).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
            elif c["spend"] > 0 and c["conversions"] == 0:
                excess = c["spend"]
        seg_out.append({
            "id": sid,
            "name": name,
            "baseline": bm,
            "current": cm,
            "delta_pct": {
                "spend": pct(c["spend"], b["spend"]),
                "cpm": pct(cm["cpm"], bm["cpm"]),
                "ctr": pct(cm["ctr_pct"], bm["ctr_pct"]),
                "cvr": pct(cm["cvr_pct"], bm["cvr_pct"]),
                "cpa": pct(cm["cpa"], bm["cpa"]),
                "roas": pct(cm["roas"], bm["roas"]),
            },
            "excess_spend_vs_baseline_cpa": excess,
            **drv,
        })
    if all_have_rev:
        tot_b["revenue"] = tot_b_rev
        tot_c["revenue"] = tot_c_rev
    tot_bm, tot_cm = metrics(tot_b), metrics(tot_c)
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
                "cpm": pct(tot_cm["cpm"], tot_bm["cpm"]),
                "ctr": pct(tot_cm["ctr_pct"], tot_bm["ctr_pct"]),
                "cvr": pct(tot_cm["cvr_pct"], tot_bm["cvr_pct"]),
                "cpa": pct(tot_cm["cpa"], tot_bm["cpa"]),
                "roas": pct(tot_cm["roas"], tot_bm["roas"]),
            },
            **log_drivers(tot_bm, tot_cm, goal),
        },
        "segments": seg_out,
    }


if __name__ == "__main__":
    try:
        print(json.dumps(diagnose(json.load(sys.stdin))))
    except (KeyError, ValueError, TypeError, ArithmeticError):
        sys.exit("Check segments, baseline/current integers, and metric. No diagnosis computed.")
