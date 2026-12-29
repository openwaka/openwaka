"""Compare one period of disjoint account totals against individual or pooled caps (plus optional linear pacing)."""
import json
import sys
from decimal import Decimal, ROUND_HALF_UP


def quantize_2(value):
    return str(value.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


def parse_elapsed(raw):
    if raw is None:
        return None
    if type(raw) is bool or not isinstance(raw, (int, float)):
        raise ValueError("check elapsed_ratio")
    ratio = Decimal(str(raw))
    if ratio <= 0 or ratio > 1:
        raise ValueError("check elapsed_ratio")
    return ratio


def audit(data):
    if not isinstance(data["period"], str) or not data["period"].strip():
        raise ValueError("check period")
    top_elapsed = parse_elapsed(data.get("elapsed_ratio"))
    spend = {}
    for row in data["rows"]:
        account = row["account"]
        if not isinstance(account, str) or not account.strip() or account in spend or row["period"] != data["period"]:
            raise ValueError("duplicate account or mismatched period")
        if type(row["spend"]) is not int or row["spend"] < 0:
            raise ValueError("check spend")
        spend[account] = row["spend"]
    covered, unresolved, checks = set(), set(), []
    for rule in data["rules"]:
        members, cap, source = rule["accounts"], rule["cap"], rule["source"]
        if not isinstance(members, list) or not members or len(set(members)) != len(members):
            raise ValueError("check membership")
        if any(not isinstance(a, str) or not a.strip() for a in members):
            raise ValueError("check membership")
        if source not in ("verified", "handoff", "conflict", "missing"):
            raise ValueError("check source")
        if source in ("verified", "handoff") and (type(cap) is not int or cap < 0):
            raise ValueError("check cap")
        elapsed = parse_elapsed(rule.get("elapsed_ratio")) if "elapsed_ratio" in rule else top_elapsed
        missing = sorted(set(members) - spend.keys())
        known = sum(spend[a] for a in members if a in spend)
        delta = known - cap if source in ("verified", "handoff") else None
        if delta is None:
            status = "unknown"
        elif delta > 0:
            status = "over" if not missing else "at-least-over"
        else:
            status = "unknown" if missing else "at-cap" if delta == 0 else "below"
        if source == "verified" and not missing:
            covered.update(members)
        else:
            unresolved.update(members)
        entry = dict(
            accounts=members,
            source=source,
            missing=missing,
            known=known,
            status=status,
            over=None if status == "unknown" else max(0, delta),
        )
        if elapsed is not None:
            if source in ("verified", "handoff") and not missing and cap > 0:
                expected = int((Decimal(cap) * elapsed).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
                projected = int((Decimal(known) / elapsed).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
                pace_ratio = quantize_2(Decimal(known) / (Decimal(cap) * elapsed))
                entry["pacing"] = {
                    "elapsed_ratio": str(elapsed),
                    "expected_spend": expected,
                    "projected_spend": projected,
                    "pace_ratio": pace_ratio,
                }
            else:
                entry["pacing"] = None
        checks.append(entry)
    return {"unverified_accounts": sorted((spend.keys() - covered) | unresolved), "checks": checks}


if __name__ == "__main__":
    try:
        print(json.dumps(audit(json.load(sys.stdin))))
    except (KeyError, ValueError, TypeError, ArithmeticError):
        sys.exit("Check period, account totals, membership, cap and source. No audit computed.")
