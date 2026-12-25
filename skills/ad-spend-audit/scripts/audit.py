"""Compare one period of disjoint account totals against individual or pooled caps."""
import json
import sys


def audit(data):
    if not isinstance(data["period"], str) or not data["period"].strip():
        raise ValueError("check period")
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
        checks.append(dict(accounts=members, source=source, missing=missing, known=known,
                           status=status, over=None if status == "unknown" else max(0, delta)))
    return {"unverified_accounts": sorted((spend.keys() - covered) | unresolved), "checks": checks}


if __name__ == "__main__":
    try:
        print(json.dumps(audit(json.load(sys.stdin))))
    except (KeyError, ValueError, TypeError):
        sys.exit("Check period, account totals, membership, cap and source. No audit computed.")
