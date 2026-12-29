"""Aggregate ad creative performance by format, angle, and CTA to back a next-batch creative brief."""
import json
import math
import sys
from collections import defaultdict
from decimal import Decimal, ROUND_HALF_UP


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


def bucket_metrics(items, total_spend, include_rev):
    spend = sum(x["spend"] for x in items)
    imp = sum(x["impressions"] for x in items)
    clicks = sum(x["clicks"] for x in items)
    conv = sum((x["conversions"] for x in items), Decimal(0))
    rev = sum(x["revenue"] for x in items) if include_rev else None
    ctr = (Decimal(clicks) * Decimal(100) / Decimal(imp)) if imp else None
    cvr = (conv * Decimal(100) / Decimal(clicks)) if clicks else None
    cpa = (Decimal(spend) / conv) if conv > 0 else None
    roas = (Decimal(rev) / Decimal(spend)) if (rev is not None and spend) else None
    share = (Decimal(spend) * Decimal(100) / Decimal(total_spend)) if total_spend else None
    return {
        "creative_count": len(items),
        "spend": spend,
        "spend_share_pct": q2(share) if share is not None else None,
        "impressions": imp,
        "clicks": clicks,
        "conversions": fmt_number(conv),
        **({"revenue": rev} if rev is not None else {}),
        "ctr_pct": q2(ctr) if ctr is not None else None,
        "cvr_pct": q2(cvr) if cvr is not None else None,
        "cpa": q2(cpa) if cpa is not None else None,
        "roas": q2(roas) if roas is not None else None,
    }


def sort_key(goal):
    def _key(entry):
        if goal == "roas":
            val = Decimal(entry["roas"]) if entry["roas"] is not None else Decimal("-1")
            return (entry["roas"] is None, -val, -entry["spend"])
        val = Decimal(entry["cpa"]) if entry["cpa"] is not None else Decimal("999999999")
        return (entry["cpa"] is None, val, -entry["spend"])
    return _key


def summarize(data):
    goal = data.get("goal", "cpa")
    if goal not in ("cpa", "roas"):
        raise ValueError("check goal")
    min_spend = data.get("min_spend", 0)
    if type(min_spend) is not int or min_spend < 0:
        raise ValueError("check min_spend")
    creatives_in = data["creatives"]
    if not isinstance(creatives_in, list) or not creatives_in:
        raise ValueError("check creatives")

    seen = set()
    rows = []
    all_rev = True
    for item in creatives_in:
        cid = item["id"]
        name = item.get("name", cid)
        fmt = item.get("format") or "unknown"
        angle = item.get("angle") or "unknown"
        cta = item.get("cta") or "unknown"
        status = item.get("status") or "active"
        if not isinstance(cid, str) or not cid.strip() or cid in seen:
            raise ValueError("check creative id")
        if any(not isinstance(v, str) or not v.strip() for v in (name, fmt, angle, cta, status)):
            raise ValueError("check text fields")
        seen.add(cid)
        rec = {
            "id": cid,
            "name": name,
            "format": fmt.strip().lower(),
            "angle": angle.strip().lower(),
            "cta": cta.strip(),
            "status": status.strip().lower(),
        }
        for k in ("spend", "impressions", "clicks"):
            v = item[k]
            if type(v) is not int or v < 0:
                raise ValueError(f"check {k}")
            rec[k] = v
        rec["conversions"] = parse_conversions(item["conversions"])
        rev = item.get("revenue")
        if goal == "roas":
            if type(rev) is not int or rev < 0:
                raise ValueError("check revenue for roas goal")
            rec["revenue"] = rev
        elif rev is not None:
            if type(rev) is not int or rev < 0:
                raise ValueError("check revenue")
            rec["revenue"] = rev
        else:
            all_rev = False
        rows.append(rec)

    total_spend = sum(r["spend"] for r in rows)
    account = bucket_metrics(rows, total_spend, all_rev)

    def group_by(field):
        buckets = defaultdict(list)
        for r in rows:
            buckets[r[field]].append(r)
        out = [{"name": k, **bucket_metrics(v, total_spend, all_rev)} for k, v in buckets.items()]
        out.sort(key=sort_key(goal))
        return out

    eligible = []
    fatigued = []
    for r in rows:
        m = bucket_metrics([r], total_spend, all_rev)
        m.pop("creative_count")
        entry = {"id": r["id"], "name": r["name"], "format": r["format"], "angle": r["angle"], "cta": r["cta"], "status": r["status"], **m}
        if r["spend"] >= min_spend:
            eligible.append(entry)
        if r["status"] == "fatigued":
            fatigued.append(entry)
    eligible.sort(key=sort_key(goal))
    fatigued.sort(key=lambda x: (-x["spend"], x["id"]))

    return {
        "goal": goal,
        "account": account,
        "by_format": group_by("format"),
        "by_angle": group_by("angle"),
        "by_cta": group_by("cta"),
        "top_creatives": eligible[:5],
        "fatigued_slots": fatigued,
    }


if __name__ == "__main__":
    try:
        print(json.dumps(summarize(json.load(sys.stdin))))
    except (KeyError, ValueError, TypeError, ArithmeticError):
        sys.exit("Check creatives, goal, and metrics. No brief stats computed.")
