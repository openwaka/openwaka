"""Check signature timing and reconcile one contract's posted ledger as of a cutoff."""
import json
import sys
from datetime import datetime


def instant(value):
    stamp = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if stamp.utcoffset() is None:
        raise ValueError("include the UTC offset")
    return stamp


def reconcile(data):
    if not isinstance(data["contract"], str) or not data["contract"].strip():
        raise ValueError("check contract")
    cutoff = instant(data["as_of"])
    signatures = {key: ("unknown" if value is None else
                        "future" if instant(value) > cutoff else "by-cutoff")
                  for key, value in data["signed"].items()}
    invoices, applied, excluded, seen = {}, {}, [], set()
    for entry in data["entries"]:
        key, amount = entry["id"], entry["amount"]
        if not isinstance(key, str) or not key.strip() or key in seen or entry["contract"] != data["contract"]:
            raise ValueError("duplicate or unrelated entry")
        seen.add(key)
        if type(amount) is not int or amount < 0:
            raise ValueError("check amount")
        if instant(entry["posted"]) > cutoff:
            excluded.append(key)
        elif entry["kind"] == "invoice":
            invoices[key] = amount
        elif entry["kind"] in ("receipt", "credit"):
            target = entry["invoice"]
            if not isinstance(target, str) or not target.strip():
                raise ValueError("unallocated entry")
            applied[target] = applied.get(target, 0) + amount
        else:
            raise ValueError("unrecognized entry")
    if applied.keys() - invoices.keys():
        raise ValueError("unmatched application")
    balances = {key: amount - applied.get(key, 0) for key, amount in invoices.items()}
    return dict(signatures=signatures, excluded=excluded, balances=balances,
                open_amount=sum(max(0, amount) for amount in balances.values()) if balances else None,
                excess=sum(max(0, -amount) for amount in balances.values()) if balances else None)


if __name__ == "__main__":
    try:
        print(json.dumps(reconcile(json.load(sys.stdin))))
    except (AttributeError, KeyError, ValueError, TypeError):
        sys.exit("Check offsets, contract, ledger IDs and allocations. No balance computed.")
