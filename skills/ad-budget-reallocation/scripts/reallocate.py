"""Compute a budget-neutral, shift-capped ad budget reallocation plan from campaign performance."""
import json
import sys
from decimal import Decimal, ROUND_HALF_UP


def q2(value):
    return str(Decimal(str(value)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


def round_int(value):
    return int(value.quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def allocate_proportional(items, total_amount, cap_key, weight_key):
    """Distribute exact integer total_amount across items respecting per-item caps."""
    remaining = total_amount
    alloc = {item["id"]: 0 for item in items}
    active = [item for item in items if item[cap_key] > 0]
    while remaining > 0 and active:
        total_w = sum(item[weight_key] for item in active)
        if total_w <= 0:
            break
        progressed = False
        next_active = []
        for item in active:
            room = item[cap_key] - alloc[item["id"]]
            if room <= 0:
                continue
            share = int((Decimal(remaining) * item[weight_key]) / total_w)
            take = min(room, share)
            if take > 0:
                alloc[item["id"]] += take
                remaining -= take
                progressed = True
            if alloc[item["id"]] < item[cap_key]:
                next_active.append(item)
        if not progressed:
            # Distribute leftover minor units 1-by-1 by highest weight, then id
            for item in sorted(next_active, key=lambda x: (-x[weight_key], x["id"])):
                if remaining <= 0:
                    break
                if alloc[item["id"]] < item[cap_key]:
                    alloc[item["id"]] += 1
                    remaining -= 1
            break
        active = next_active
    return alloc


def reallocate(data):
    goal = data.get("goal", "cpa")
    if goal not in ("cpa", "roas"):
        raise ValueError("check goal")
    max_shift_pct = data.get("max_shift_pct", 20)
    if type(max_shift_pct) is not int or max_shift_pct < 1 or max_shift_pct > 50:
        raise ValueError("check max_shift_pct")
    min_conv = data.get("min_conversions", 5)
    if type(min_conv) is not int or min_conv < 1:
        raise ValueError("check min_conversions")

    campaigns_in = data["campaigns"]
    if not isinstance(campaigns_in, list) or not campaigns_in:
        raise ValueError("check campaigns")
    seen = set()
    rows = []
    tot_spend = 0
    tot_conv = 0
    tot_rev = 0
    for c in campaigns_in:
        cid = c["id"]
        name = c.get("name", cid)
        if not isinstance(cid, str) or not cid.strip() or cid in seen:
            raise ValueError("check campaign id")
        if not isinstance(name, str) or not name.strip():
            raise ValueError("check campaign name")
        seen.add(cid)
        for k in ("current_budget", "spend", "conversions"):
            v = c[k]
            if type(v) is not int or v < 0:
                raise ValueError(f"check {k}")
        rev = c.get("revenue")
        if goal == "roas":
            if type(rev) is not int or rev < 0:
                raise ValueError("check revenue for roas goal")
            tot_rev += rev
        elif rev is not None and (type(rev) is not int or rev < 0):
            raise ValueError("check revenue")
        is_lost = c.get("impression_share_lost_budget_pct")
        if is_lost is not None:
            if type(is_lost) is bool or not isinstance(is_lost, (int, float)) or is_lost < 0 or is_lost > 100:
                raise ValueError("check impression_share_lost_budget_pct")
        learning = bool(c.get("learning_phase", False))
        tot_spend += c["spend"]
        tot_conv += c["conversions"]
        rows.append({
            "id": cid,
            "name": name,
            "platform": c.get("platform"),
            "current_budget": c["current_budget"],
            "spend": c["spend"],
            "conversions": c["conversions"],
            "revenue": rev,
            "is_lost": Decimal(str(is_lost)) if is_lost is not None else Decimal(0),
            "learning": learning,
        })

    target_in = data.get("target")
    if target_in is not None:
        if type(target_in) is bool or not isinstance(target_in, (int, float)) or target_in <= 0:
            raise ValueError("check target")
        target = Decimal(str(target_in))
        target_source = "provided"
    elif goal == "cpa" and tot_conv > 0:
        target = Decimal(tot_spend) / Decimal(tot_conv)
        target_source = "derived_blended"
    elif goal == "roas" and tot_spend > 0:
        target = Decimal(tot_rev) / Decimal(tot_spend)
        target_source = "derived_blended"
    else:
        target = None
        target_source = "unavailable"

    donors = []
    recipients = []
    classified = []
    for r in rows:
        cpa = (Decimal(r["spend"]) / Decimal(r["conversions"])) if r["conversions"] > 0 else None
        roas = (Decimal(r["revenue"]) / Decimal(r["spend"])) if (r["revenue"] is not None and r["spend"] > 0) else None
        cap = round_int(Decimal(r["current_budget"]) * Decimal(max_shift_pct) / Decimal(100))
        role = "keep"
        weight = Decimal(0)
        if r["learning"]:
            role = "hold-learning"
        elif target is None:
            role = "hold-insufficient-data"
        elif goal == "cpa":
            if r["conversions"] == 0 and Decimal(r["spend"]) >= target * Decimal(2) and cap > 0:
                role = "donor"
                weight = Decimal(r["spend"])
            elif r["conversions"] < min_conv:
                role = "hold-insufficient-data"
            elif cpa is not None and cpa > target * Decimal("1.15") and cap > 0:
                role = "donor"
                weight = (cpa - target) * Decimal(r["conversions"])
            elif cpa is not None and cpa <= target * Decimal("0.90") and cap > 0:
                role = "recipient"
                headroom_boost = Decimal(1) + (r["is_lost"] / Decimal(100))
                weight = (target - cpa) * Decimal(r["conversions"]) * headroom_boost
        else:
            if r["conversions"] < min_conv and (r["spend"] == 0 or (roas is not None and roas > 0)):
                role = "hold-insufficient-data"
            elif r["spend"] == 0:
                role = "hold-insufficient-data"
            elif roas is not None and roas < target * Decimal("0.85") and cap > 0:
                role = "donor"
                weight = (target - roas) * Decimal(r["spend"])
            elif roas is not None and roas >= target * Decimal("1.10") and cap > 0:
                role = "recipient"
                headroom_boost = Decimal(1) + (r["is_lost"] / Decimal(100))
                weight = (roas - target) * Decimal(r["spend"]) * headroom_boost

        entry = {
            **r,
            "cpa": q2(cpa) if cpa is not None else None,
            "roas": q2(roas) if roas is not None else None,
            "role": role,
            "cap": cap,
            "weight": weight,
        }
        classified.append(entry)
        if role == "donor":
            donors.append(entry)
        elif role == "recipient":
            recipients.append(entry)

    total_donor_cap = sum(d["cap"] for d in donors)
    total_recip_cap = sum(r["cap"] for r in recipients)
    shift = min(total_donor_cap, total_recip_cap)

    cuts = allocate_proportional(donors, shift, "cap", "weight") if shift > 0 else {}
    adds = allocate_proportional(recipients, shift, "cap", "weight") if shift > 0 else {}

    out_rows = []
    total_current = 0
    total_recommended = 0
    for item in classified:
        delta = adds.get(item["id"], 0) - cuts.get(item["id"], 0)
        rec = item["current_budget"] + delta
        total_current += item["current_budget"]
        total_recommended += rec
        delta_pct = (
            q2(Decimal(delta) * Decimal(100) / Decimal(item["current_budget"]))
            if item["current_budget"] > 0
            else "0.00"
        )
        out_rows.append({
            "id": item["id"],
            "name": item["name"],
            "platform": item["platform"],
            "role": item["role"],
            "current_budget": item["current_budget"],
            "recommended_budget": rec,
            "delta": delta,
            "delta_pct": delta_pct,
            "spend": item["spend"],
            "conversions": item["conversions"],
            "cpa": item["cpa"],
            "roas": item["roas"],
        })

    return {
        "summary": {
            "goal": goal,
            "target": q2(target) if target is not None else None,
            "target_source": target_source,
            "max_shift_pct": max_shift_pct,
            "total_current_budget": total_current,
            "total_recommended_budget": total_recommended,
            "reallocated_amount": shift,
            "budget_neutral": total_current == total_recommended,
        },
        "campaigns": out_rows,
    }


if __name__ == "__main__":
    try:
        print(json.dumps(reallocate(json.load(sys.stdin))))
    except (KeyError, ValueError, TypeError, ArithmeticError):
        sys.exit("Check goal, target, budgets, conversions, and shift cap. No plan computed.")
