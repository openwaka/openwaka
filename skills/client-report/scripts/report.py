"""Check one reporting slice. All amounts use the same currency's minor unit."""
import json
import sys
from decimal import Decimal, ROUND_HALF_UP


def summary(spend, revenue):
    ratio = Decimal(revenue) / spend if spend else None
    return {"spend": spend, "revenue": revenue,
            "roas": str(ratio.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)) if ratio is not None else None}


def report(data):
    if any(not isinstance(data[k], str) or not data[k].strip() for k in ("client", "period")):
        raise ValueError("check identity")
    expected = data["channels"]
    if not isinstance(expected, list) or not expected or len(set(expected)) != len(expected):
        raise ValueError("supply distinct expected channels")
    if any(not isinstance(c, str) or not c.strip() for c in expected):
        raise ValueError("supply distinct expected channels")
    rows = {}
    for row in data["rows"]:
        channel = row["channel"]
        if row["client"] != data["client"] or row["period"] != data["period"]:
            raise ValueError("client or period mismatch")
        if channel in rows or channel not in expected:
            raise ValueError("duplicate or unexpected channel")
        if any(type(row[key]) is not int or row[key] < 0 for key in ("spend", "revenue")):
            raise ValueError("check spend and revenue")
        rows[channel] = summary(row["spend"], row["revenue"])
    missing = [channel for channel in expected if channel not in rows]
    total = None if missing else summary(sum(r["spend"] for r in rows.values()),
                                         sum(r["revenue"] for r in rows.values()))
    return {"channels": rows, "missing": missing, "total": total}


if __name__ == "__main__":
    try:
        print(json.dumps(report(json.load(sys.stdin))))
    except (KeyError, ValueError, TypeError, ArithmeticError):
        sys.exit("Check client, period and distinct channel totals. No report computed.")
