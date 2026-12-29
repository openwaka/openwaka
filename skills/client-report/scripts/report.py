"""Check one reporting slice (and optional prior period). All amounts use the same currency's minor unit."""
import json
import sys
from decimal import Decimal, ROUND_HALF_UP


def quantize_2(value):
    return str(value.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


def summary(spend, revenue, conversions=None):
    roas = Decimal(revenue) / spend if spend else None
    out = {
        "spend": spend,
        "revenue": revenue,
        "roas": quantize_2(roas) if roas is not None else None,
    }
    if conversions is not None:
        cpa = Decimal(spend) / conversions if conversions else None
        out["conversions"] = conversions
        out["cpa"] = quantize_2(cpa) if cpa is not None else None
    return out


def pct_change(current, prior):
    if prior is None or prior == 0 or current is None:
        return None
    return quantize_2((Decimal(current - prior) * Decimal(100)) / Decimal(prior))


def parse_slice(rows_in, client, period, expected):
    rows = {}
    has_conversions = False
    for row in rows_in:
        channel = row["channel"]
        if row["client"] != client or (period is not None and row["period"] != period):
            raise ValueError("client or period mismatch")
        if channel in rows or channel not in expected:
            raise ValueError("duplicate or unexpected channel")
        if any(type(row[key]) is not int or row[key] < 0 for key in ("spend", "revenue")):
            raise ValueError("check spend and revenue")
        conv = row.get("conversions")
        if conv is not None:
            if type(conv) is not int or conv < 0:
                raise ValueError("check conversions")
            has_conversions = True
        rows[channel] = summary(row["spend"], row["revenue"], conv)
    return rows, has_conversions


def compare(cur, prev):
    if cur is None or prev is None:
        return None
    out = {
        "spend_delta": cur["spend"] - prev["spend"],
        "spend_delta_pct": pct_change(cur["spend"], prev["spend"]),
        "revenue_delta": cur["revenue"] - prev["revenue"],
        "revenue_delta_pct": pct_change(cur["revenue"], prev["revenue"]),
        "roas_delta": (
            quantize_2(Decimal(cur["roas"]) - Decimal(prev["roas"]))
            if cur["roas"] is not None and prev["roas"] is not None
            else None
        ),
    }
    if "conversions" in cur and "conversions" in prev:
        out["conversions_delta"] = cur["conversions"] - prev["conversions"]
        out["conversions_delta_pct"] = pct_change(cur["conversions"], prev["conversions"])
        out["cpa_delta_pct"] = (
            pct_change(Decimal(cur["cpa"]), Decimal(prev["cpa"]))
            if cur.get("cpa") is not None and prev.get("cpa") is not None
            else None
        )
    return out


def report(data):
    if any(not isinstance(data[k], str) or not data[k].strip() for k in ("client", "period")):
        raise ValueError("check identity")
    expected = data["channels"]
    if not isinstance(expected, list) or not expected or len(set(expected)) != len(expected):
        raise ValueError("supply distinct expected channels")
    if any(not isinstance(c, str) or not c.strip() for c in expected):
        raise ValueError("supply distinct expected channels")
    rows, has_conv = parse_slice(data["rows"], data["client"], data["period"], expected)
    missing = [channel for channel in expected if channel not in rows]
    total = None
    if not missing:
        all_have_conv = has_conv and all("conversions" in r for r in rows.values())
        total = summary(
            sum(r["spend"] for r in rows.values()),
            sum(r["revenue"] for r in rows.values()),
            sum(r["conversions"] for r in rows.values()) if all_have_conv else None,
        )
    result = {"channels": rows, "missing": missing, "total": total}
    if "prior_rows" in data and data["prior_rows"] is not None:
        prior_raw = data["prior_rows"]
        if not isinstance(prior_raw, list):
            raise ValueError("check prior_rows")
        prior_periods = {row.get("period") for row in prior_raw}
        if len(prior_periods) > 1 or any(not isinstance(p, str) or not p.strip() for p in prior_periods):
            raise ValueError("check prior period")
        prior_period = next(iter(prior_periods)) if prior_periods else None
        prior_rows, prior_has_conv = parse_slice(prior_raw, data["client"], prior_period, expected)
        prior_missing = [channel for channel in expected if channel not in prior_rows]
        prior_total = None
        if not prior_missing:
            all_prior_conv = prior_has_conv and all("conversions" in r for r in prior_rows.values())
            prior_total = summary(
                sum(r["spend"] for r in prior_rows.values()),
                sum(r["revenue"] for r in prior_rows.values()),
                sum(r["conversions"] for r in prior_rows.values()) if all_prior_conv else None,
            )
        result["prior"] = {"channels": prior_rows, "missing": prior_missing, "total": prior_total}
        result["delta"] = {
            "channels": {
                ch: compare(rows.get(ch), prior_rows.get(ch))
                for ch in expected
                if ch in rows and ch in prior_rows
            },
            "total": compare(total, prior_total),
        }
    return result


if __name__ == "__main__":
    try:
        print(json.dumps(report(json.load(sys.stdin))))
    except (KeyError, ValueError, TypeError, ArithmeticError):
        sys.exit("Check client, period and distinct channel totals. No report computed.")
