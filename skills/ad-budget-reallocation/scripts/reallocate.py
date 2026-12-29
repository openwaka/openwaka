"""Compute a budget-neutral, shift-capped ad budget reallocation plan from campaign performance.

Only moves money between budgets of the same budget_type ("daily" or "lifetime"), collapses campaigns
sharing a shared_budget_id so shared budgets are counted once, and holds campaigns whose known
impression_share_lost_budget_pct is 0.
"""
import json
import math
import sys
from collections import OrderedDict
from decimal import Decimal, ROUND_HALF_UP


def q2(value):
    return str(Decimal(str(value)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


def round_int(value):
    return int(value.quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def parse_conversions(v):
    if type(v) is bool or not isinstance(v, (int, float)) or not math.isfinite(v):
        raise ValueError("check conversions")
    dec = Decimal(str(v))
    if dec < 0:
        raise ValueError("check conversions")
    return dec


def fmt_number(dec):
    return int(dec) if dec == dec.to_integral_value() else float(dec)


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
    if type(min_conv) is bool or not isinstance(min_conv, (int, float)) or not math.isfinite(min_conv) or min_conv <= 0:
        raise ValueError("check min_conversions")
    min_conv_dec = Decimal(str(min_conv))

    campaigns_in = data["campaigns"]
    if not isinstance(campaigns_in, list) or not campaigns_in:
        raise ValueError("check campaigns")

    seen = set()
    budget_types = set()
    grouped = OrderedDict()
    tot_spend = 0
    tot_conv = Decimal(0)
    tot_rev = 0

    for c in campaigns_in:
        cid = c["id"]
        name = c.get("name", cid)
        if not isinstance(cid, str) or not cid.strip() or cid in seen:
            raise ValueError("check campaign id")
        if not isinstance(name, str) or not name.strip():
            raise ValueError("check campaign name")
        seen.add(cid)

        btype = c.get("budget_type", "daily")
        if btype not in ("daily", "lifetime"):
            raise ValueError("check budget_type")
        budget_types.add(btype)

        shared_id = c.get("shared_budget_id")
        if shared_id is not None and (not isinstance(shared_id, str) or not shared_id.strip()):
            raise ValueError("check shared_budget_id")
        shared_id = shared_id.strip() if shared_id else None

        for k in ("current_budget", "spend"):
            v = c[k]
            if type(v) is not int or v < 0:
                raise ValueError(f"check {k}")
        conv = parse_conversions(c["conversions"])

        rev = c.get("revenue")
        if goal == "roas":
            if type(rev) is not int or rev < 0:
                raise ValueError("check revenue for roas goal")
            tot_rev += rev
        elif rev is not None and (type(rev) is not int or rev < 0):
            raise ValueError("check revenue")

        is_lost = c.get("impression_share_lost_budget_pct")
        if is_lost is not None:
            if type(is_lost) is bool or not isinstance(is_lost, (int, float)) or not math.isfinite(is_lost) or is_lost < 0 or is_lost > 100:
                raise ValueError("check impression_share_lost_budget_pct")
            is_lost = Decimal(str(is_lost))

        learning = bool(c.get("learning_phase", False))
        tot_spend += c["spend"]
        tot_conv += conv

        unit_key = f"shared:{shared_id}" if shared_id else f"campaign:{cid}"
        if unit_key not in grouped:
            grouped[unit_key] = {
                "id": shared_id if shared_id else cid,
                "name": name if not shared_id else f"Shared budget {shared_id}",
                "platform": c.get("platform"),
                "budget_type": btype,
                "shared_budget_id": shared_id,
                "member_campaigns": [cid],
                "member_names": [name],
                "current_budget": c["current_budget"],
                "spend": c["spend"],
                "conversions": conv,
                "revenue": rev,
                "is_lost_values": [(is_lost, c["spend"])] if is_lost is not None else [],
                "learning": learning,
            }
        else:
            g = grouped[unit_key]
            if g["current_budget"] != c["current_budget"]:
                raise ValueError("conflicting current_budget for shared_budget_id")
            if g["budget_type"] != btype:
                raise ValueError("conflicting budget_type for shared_budget_id")
            g["member_campaigns"].append(cid)
            g["member_names"].append(name)
            g["spend"] += c["spend"]
            g["conversions"] += conv
            if g["revenue"] is not None and rev is not None:
                g["revenue"] += rev
            else:
                g["revenue"] = None
            if is_lost is not None:
                g["is_lost_values"].append((is_lost, c["spend"]))
            g["learning"] = g["learning"] or learning

    if len(budget_types) > 1:
        raise ValueError("do not mix daily and lifetime budgets; run each budget_type separately")
    budget_type = next(iter(budget_types))

    rows = []
    for g in grouped.values():
        if g["is_lost_values"]:
            # Spend-weighted average across members with known budget-lost IS, or max if all spend is 0
            w_sum = sum(sp for _, sp in g["is_lost_values"])
            if w_sum > 0:
                is_lost_agg = sum((val * Decimal(sp) for val, sp in g["is_lost_values"]), Decimal(0)) / Decimal(w_sum)
            else:
                is_lost_agg = max(val for val, _ in g["is_lost_values"])
        else:
            is_lost_agg = None
        g["is_lost"] = is_lost_agg
        rows.append(g)

    target_in = data.get("target")
    if target_in is not None:
        if type(target_in) is bool or not isinstance(target_in, (int, float)) or not math.isfinite(target_in) or target_in <= 0:
            raise ValueError("check target")
        target = Decimal(str(target_in))
        target_source = "provided"
    elif goal == "cpa" and tot_conv > 0:
        target = Decimal(tot_spend) / tot_conv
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
        cpa = (Decimal(r["spend"]) / r["conversions"]) if r["conversions"] > 0 else None
        roas = (Decimal(r["revenue"]) / Decimal(r["spend"])) if (r["revenue"] is not None and r["spend"] > 0) else None
        cap = round_int(Decimal(r["current_budget"]) * Decimal(max_shift_pct) / Decimal(100))
        role = "keep"
        weight = Decimal(0)
        headroom_unverified = False

        if r["learning"]:
            role = "hold-learning"
        elif target is None:
            role = "hold-insufficient-data"
        elif goal == "cpa":
            if r["conversions"] == 0 and Decimal(r["spend"]) >= target * Decimal(2) and cap > 0:
                role = "donor"
                weight = Decimal(r["spend"])
            elif r["conversions"] < min_conv_dec:
                role = "hold-insufficient-data"
            elif cpa is not None and cpa > target * Decimal("1.15") and cap > 0:
                role = "donor"
                weight = (cpa - target) * r["conversions"]
            elif cpa is not None and cpa <= target * Decimal("0.90") and cap > 0:
                if r["is_lost"] is not None and r["is_lost"] == 0:
                    role = "keep-not-budget-limited"
                else:
                    role = "recipient"
                    headroom_unverified = r["is_lost"] is None
                    headroom_boost = Decimal(1) + ((r["is_lost"] or Decimal(0)) / Decimal(100))
                    weight = (target - cpa) * r["conversions"] * headroom_boost
        else:
            if r["conversions"] < min_conv_dec and (r["spend"] == 0 or (roas is not None and roas > 0)):
                role = "hold-insufficient-data"
            elif r["spend"] == 0:
                role = "hold-insufficient-data"
            elif roas is not None and roas < target * Decimal("0.85") and cap > 0:
                role = "donor"
                weight = (target - roas) * Decimal(r["spend"])
            elif roas is not None and roas >= target * Decimal("1.10") and cap > 0:
                if r["is_lost"] is not None and r["is_lost"] == 0:
                    role = "keep-not-budget-limited"
                else:
                    role = "recipient"
                    headroom_unverified = r["is_lost"] is None
                    headroom_boost = Decimal(1) + ((r["is_lost"] or Decimal(0)) / Decimal(100))
                    weight = (roas - target) * Decimal(r["spend"]) * headroom_boost

        entry = {
            **r,
            "cpa": q2(cpa) if cpa is not None else None,
            "roas": q2(roas) if roas is not None else None,
            "role": role,
            "cap": cap,
            "weight": weight,
            "headroom_unverified": headroom_unverified,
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
        row_out = {
            "id": item["id"],
            "name": item["name"],
            "platform": item["platform"],
            "budget_type": item["budget_type"],
            "role": item["role"],
            "current_budget": item["current_budget"],
            "recommended_budget": rec,
            "delta": delta,
            "delta_pct": delta_pct,
            "spend": item["spend"],
            "conversions": fmt_number(item["conversions"]),
            "cpa": item["cpa"],
            "roas": item["roas"],
        }
        if item["shared_budget_id"]:
            row_out["shared_budget_id"] = item["shared_budget_id"]
            row_out["member_campaigns"] = item["member_campaigns"]
        if item["headroom_unverified"]:
            row_out["headroom_unverified"] = True
        out_rows.append(row_out)

    return {
        "summary": {
            "goal": goal,
            "budget_type": budget_type,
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
    except (KeyError, ValueError, TypeError, ArithmeticError) as exc:
        sys.exit(f"Check goal, budget_type, target, budgets, conversions, and shift cap ({exc}). No plan computed.")
