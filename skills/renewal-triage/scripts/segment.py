"""Evaluate a date window and strict price increase independently of outreach."""
import json
import sys
from datetime import date


def segment(data):
    today = date.fromisoformat(data["as_of"])
    window, threshold = data["days"], data["increase_bps"]
    if any(type(n) is not int or n < 0 for n in (window, threshold)):
        raise ValueError("check policy")
    results = {}
    for row in data["rows"]:
        key = row["policy"]
        if not isinstance(key, str) or not key.strip() or key in results:
            raise ValueError("check policy identity")
        end, old, new = row["expires"], row["old"], row["new"]
        days = (date.fromisoformat(end) - today).days if end is not None else None
        if any(n is not None and (type(n) is not int or n < 0) for n in (old, new)):
            raise ValueError("check premiums")
        above = None if not old or new is None else (new - old) * 10000 > old * threshold
        within = None if days is None else 0 <= days <= window
        match = False if False in (within, above) else None if None in (within, above) else True
        results[key] = dict(days=days, above=above, match=match)
    return results


if __name__ == "__main__":
    try:
        print(json.dumps(segment(json.load(sys.stdin))))
    except (KeyError, ValueError, TypeError):
        sys.exit("Check dates, policy IDs, thresholds and comparable quotes. No segment computed.")
