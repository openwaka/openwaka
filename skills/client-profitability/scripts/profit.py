"""Job contribution on a single recognition basis, using actuals only."""
import json
import sys
from decimal import Decimal, ROUND_HALF_UP


def profit(data):
    if any(not isinstance(data[k], str) or not data[k].strip() for k in ("client", "job", "period")):
        raise ValueError("missing identity")
    seen, excluded = set(), []
    revenue = costs = 0
    for row in data["rows"]:
        if any(row[k] != data[k] for k in ("client", "job", "period")):
            raise ValueError("out of scope")
        key = row["id"]
        if not isinstance(key, str) or not key.strip() or key in seen:
            raise ValueError("duplicate line")
        seen.add(key)
        kind = row["kind"]
        if kind == "estimate":
            excluded.append(key)
            continue
        if kind == "labor":
            minutes, rate = row["minutes"], row["hourly_cost"]
            if any(type(n) is not int or n < 0 for n in (minutes, rate)):
                raise ValueError("check time or rate")
            costs += (minutes * rate + 30) // 60
        elif kind in ("revenue", "cost"):
            amount = row["amount"]
            if type(amount) is not int or amount < 0:
                raise ValueError("check amount")
            if kind == "revenue":
                revenue += amount
            else:
                costs += amount
        else:
            raise ValueError("check line kind")
    result = dict(revenue=revenue, cost=costs, excluded=excluded, profit=None, margin_pct=None)
    kinds = {row["kind"] for row in data["rows"]}
    if data["complete"] is True and "revenue" in kinds and kinds.intersection({"labor", "cost"}):
        net = revenue - costs
        result["profit"] = net
        if revenue:
            result["margin_pct"] = str((Decimal(net * 100) / revenue).quantize(
                Decimal("0.01"), rounding=ROUND_HALF_UP))
    return result


if __name__ == "__main__":
    try:
        print(json.dumps(profit(json.load(sys.stdin))))
    except (KeyError, ValueError, TypeError, ArithmeticError):
        sys.exit("Check client, job, period, costs and unique line IDs. No result computed.")
