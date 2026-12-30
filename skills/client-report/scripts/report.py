"""Check one reporting slice (and optional prior period). All amounts use the same currency's minor unit."""
import json
import math
import sys
from decimal import Decimal, ROUND_HALF_UP


def quantize_2(value):
    return str(value.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


def parse_conversions(value):
    if value is None:
        return None
    if type(value) is bool or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError("check conversions")
    dec = Decimal(str(value))
    if dec < 0:
        raise ValueError("check conversions")
    return dec


def fmt_number(dec):
    return int(dec) if dec == dec.to_integral_value() else float(dec)


def summary(spend, revenue, conversions=None):
    roas = (Decimal(revenue) / Decimal(spend)) if (revenue is not None and spend) else None
    out = {
        "spend": spend,
        "revenue": revenue,
        "roas": quantize_2(roas) if roas is not None else None,
        "_roas": roas,
    }
    if conversions is not None:
        cpa = (Decimal(spend) / conversions) if conversions > 0 else None
        out["conversions"] = fmt_number(conversions)
        out["_conversions"] = conversions
        out["cpa"] = quantize_2(cpa) if cpa is not None else None
        out["_cpa"] = cpa
    return out


def strip_private(row):
    if row is None:
        return None
    return {k: v for k, v in row.items() if not k.startswith("_")}


def pct_change(current, prior):
    if prior is None or prior == 0 or current is None:
        return None
    return quantize_2(((Decimal(current) - Decimal(prior)) * Decimal(100)) / Decimal(prior))


def parse_slice(rows_in, client, period, expected):
    rows = {}
    has_conversions = False
    for row in rows_in:
        channel = row["channel"]
        if row["client"] != client or (period is not None and row["period"] != period):
            raise ValueError("client or period mismatch")
        if channel in rows or channel not in expected:
            raise ValueError("duplicate or unexpected channel")
        spend = row["spend"]
        if type(spend) is not int or spend < 0:
            raise ValueError("check spend")
        revenue = row.get("revenue")
        if revenue is not None and (type(revenue) is not int or revenue < 0):
            raise ValueError("check revenue")
        conv = parse_conversions(row.get("conversions"))
        if conv is not None:
            has_conversions = True
        rows[channel] = summary(spend, revenue, conv)
    return rows, has_conversions


def compare(cur, prev):
    if cur is None or prev is None:
        return None
    out = {
        "spend_delta": cur["spend"] - prev["spend"],
        "spend_delta_pct": pct_change(cur["spend"], prev["spend"]),
        "revenue_delta": (
            cur["revenue"] - prev["revenue"]
            if cur["revenue"] is not None and prev["revenue"] is not None
            else None
        ),
        "revenue_delta_pct": (
            pct_change(cur["revenue"], prev["revenue"])
            if cur["revenue"] is not None and prev["revenue"] is not None
            else None
        ),
        "roas_delta": (
            quantize_2(cur["_roas"] - prev["_roas"])
            if cur["_roas"] is not None and prev["_roas"] is not None
            else None
        ),
    }
    if "_conversions" in cur and "_conversions" in prev:
        out["conversions_delta"] = fmt_number(cur["_conversions"] - prev["_conversions"])
        out["conversions_delta_pct"] = pct_change(cur["_conversions"], prev["_conversions"])
        out["cpa_delta_pct"] = (
            pct_change(cur["_cpa"], prev["_cpa"])
            if cur.get("_cpa") is not None and prev.get("_cpa") is not None
            else None
        )
    return out


def compute_total(rows, missing, has_conv):
    if missing:
        return None
    all_have_rev = all(r["revenue"] is not None for r in rows.values())
    all_have_conv = has_conv and all("_conversions" in r for r in rows.values())
    return summary(
        sum(r["spend"] for r in rows.values()),
        sum(r["revenue"] for r in rows.values()) if all_have_rev else None,
        sum((r["_conversions"] for r in rows.values()), Decimal(0)) if all_have_conv else None,
    )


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
    total = compute_total(rows, missing, has_conv)
    result = {
        "channels": {k: strip_private(v) for k, v in rows.items()},
        "missing": missing,
        "total": strip_private(total),
    }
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
        prior_total = compute_total(prior_rows, prior_missing, prior_has_conv)
        result["prior"] = {
            "channels": {k: strip_private(v) for k, v in prior_rows.items()},
            "missing": prior_missing,
            "total": strip_private(prior_total),
        }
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
