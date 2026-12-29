"""Classify ad creatives into fatigued, watch, healthy, or insufficient-data from baseline vs recent metrics."""
import json
import math
import sys
from decimal import Decimal, ROUND_HALF_UP

DEFAULTS = {
    "min_impressions": 1000,
    "min_clicks": 20,
    "ctr_drop_pct": 20.0,
    "freq_high": 3.0,
    "cpa_rise_pct": 25.0,
}


def q2(value):
    return str(Decimal(str(value)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


def parse_conversions(v):
    if type(v) is bool or not isinstance(v, (int, float)) or not math.isfinite(v):
        raise ValueError("check conversions")
    dec = Decimal(str(v))
    if dec < 0:
        raise ValueError("check conversions")
    return dec


def parse_window(w):
    out = {}
    for k in ("spend", "impressions", "clicks"):
        v = w[k]
        if type(v) is not int or v < 0:
            raise ValueError(f"check {k}")
        out[k] = v
    out["conversions"] = parse_conversions(w["conversions"])
    freq = w.get("frequency")
    reach = w.get("reach")
    if freq is not None:
        if type(freq) is bool or not isinstance(freq, (int, float)) or not math.isfinite(freq) or freq < 0:
            raise ValueError("check frequency")
        out["frequency"] = Decimal(str(freq))
    elif reach is not None:
        if type(reach) is not int or reach < 0:
            raise ValueError("check reach")
        out["frequency"] = (Decimal(out["impressions"]) / Decimal(reach)) if reach > 0 else None
    else:
        out["frequency"] = None
    return out


def pct_change(cur, base):
    if cur is None or base is None or base == 0:
        return None
    return ((cur - base) * Decimal(100)) / base


def analyze(data):
    th = dict(DEFAULTS)
    if "thresholds" in data and data["thresholds"] is not None:
        if not isinstance(data["thresholds"], dict):
            raise ValueError("check thresholds")
        for k, v in data["thresholds"].items():
            if k not in DEFAULTS or type(v) is bool or not isinstance(v, (int, float)) or not math.isfinite(v) or v < 0:
                raise ValueError("check threshold value")
            th[k] = v
    creatives = data["creatives"]
    if not isinstance(creatives, list) or not creatives:
        raise ValueError("check creatives")
    seen = set()
    parsed = []
    total_recent_spend = 0
    for item in creatives:
        cid = item["id"]
        name = item.get("name", cid)
        if not isinstance(cid, str) or not cid.strip() or cid in seen:
            raise ValueError("check creative id")
        if not isinstance(name, str) or not name.strip():
            raise ValueError("check creative name")
        seen.add(cid)
        b = parse_window(item["baseline"])
        r = parse_window(item["recent"])
        total_recent_spend += r["spend"]
        parsed.append((item, b, r))

    rows = []
    counts = {"fatigued": 0, "watch": 0, "healthy": 0, "insufficient-data": 0}
    fatigued_spend = 0
    for item, b, r in parsed:
        b_ctr = (Decimal(b["clicks"]) * Decimal(100) / Decimal(b["impressions"])) if b["impressions"] else None
        r_ctr = (Decimal(r["clicks"]) * Decimal(100) / Decimal(r["impressions"])) if r["impressions"] else None
        b_cpa = (Decimal(b["spend"]) / b["conversions"]) if b["conversions"] > 0 else None
        r_cpa = (Decimal(r["spend"]) / r["conversions"]) if r["conversions"] > 0 else None
        ctr_chg = pct_change(r_ctr, b_ctr)
        cpa_chg = pct_change(r_cpa, b_cpa)
        freq_delta = (r["frequency"] - b["frequency"]) if (r["frequency"] is not None and b["frequency"] is not None) else None
        share = (Decimal(r["spend"]) * Decimal(100) / Decimal(total_recent_spend)) if total_recent_spend else None

        signals = []
        if b["impressions"] < th["min_impressions"] or r["impressions"] < th["min_impressions"] or b["clicks"] < th["min_clicks"]:
            status = "insufficient-data"
        else:
            ctr_bad = ctr_chg is not None and ctr_chg <= -Decimal(str(th["ctr_drop_pct"]))
            freq_bad = r["frequency"] is not None and r["frequency"] >= Decimal(str(th["freq_high"]))
            cpa_bad = (cpa_chg is not None and cpa_chg >= Decimal(str(th["cpa_rise_pct"]))) or (
                b_cpa is not None and r["conversions"] == 0 and Decimal(r["spend"]) >= b_cpa * Decimal(2)
            )
            if ctr_bad:
                signals.append("ctr_drop")
            if freq_bad:
                signals.append("high_frequency")
            if cpa_bad:
                signals.append("cpa_rise")
            if ctr_bad and (freq_bad or cpa_bad):
                status = "fatigued"
            elif signals:
                status = "watch"
            else:
                status = "healthy"
        counts[status] += 1
        if status == "fatigued":
            fatigued_spend += r["spend"]
        rows.append({
            "id": item["id"],
            "name": item.get("name", item["id"]),
            "campaign": item.get("campaign"),
            "format": item.get("format"),
            "status": status,
            "signals": signals,
            "recent_spend": r["spend"],
            "recent_spend_share_pct": q2(share) if share is not None else None,
            "baseline_ctr_pct": q2(b_ctr) if b_ctr is not None else None,
            "recent_ctr_pct": q2(r_ctr) if r_ctr is not None else None,
            "ctr_change_pct": q2(ctr_chg) if ctr_chg is not None else None,
            "baseline_frequency": q2(b["frequency"]) if b["frequency"] is not None else None,
            "recent_frequency": q2(r["frequency"]) if r["frequency"] is not None else None,
            "frequency_delta": q2(freq_delta) if freq_delta is not None else None,
            "baseline_cpa": q2(b_cpa) if b_cpa is not None else None,
            "recent_cpa": q2(r_cpa) if r_cpa is not None else None,
            "cpa_change_pct": q2(cpa_chg) if cpa_chg is not None else None,
        })

    order = {"fatigued": 0, "watch": 1, "healthy": 2, "insufficient-data": 3}
    rows.sort(key=lambda x: (order[x["status"]], -x["recent_spend"], x["id"]))
    return {
        "summary": {
            "counts": counts,
            "total_recent_spend": total_recent_spend,
            "fatigued_spend": fatigued_spend,
            "fatigued_spend_share_pct": (
                q2(Decimal(fatigued_spend) * Decimal(100) / Decimal(total_recent_spend))
                if total_recent_spend
                else None
            ),
        },
        "creatives": rows,
    }


if __name__ == "__main__":
    try:
        print(json.dumps(analyze(json.load(sys.stdin))))
    except (KeyError, ValueError, TypeError, ArithmeticError):
        sys.exit("Check creatives, baseline/recent metrics, and thresholds. No fatigue check computed.")
