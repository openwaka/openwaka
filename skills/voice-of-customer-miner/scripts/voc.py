#!/usr/bin/env python3
"""Normalize saved AIsa review and comment results, group them with model-written theme patterns, and emit an xlsx spec.

  voc.py items  RUN.json [RUN.json ...] [--name KEY=Label ...] [--since YYYY-MM-DD] -o items.json
  voc.py report items.json themes.json -o spec.json [--title TEXT]
  python3 ../references/build_xlsx.py spec.json outputs/<target>-voice-of-customer.xlsx

RUN.json is either an `aisa_run` result saved by Setall ({"calls": [{"tool", "ok", "costUsd", "data"}]})
or `aisa call --json` output ({"results": [{"tool", "successful", "customer_cost_micros_usd", "data"}]}).

--name maps what a review is about to a readable target: KEY is an id the results carry (Google Play / App Store
product_id, Amazon ASIN, Maps placeId, Reddit post id or r/<subreddit>, Xiaohongshu note_id) or "#N" for the N-th call across all
files (1-based; TikTok and YouTube comments carry no video id). Give two keys the same label to merge them,
e.g. --name com.duolingo=Duolingo --name 570060128=Duolingo.

themes.json is [{"theme": "Name", "type": "complaint|request|praise", "patterns": ["regex", ...],
"ratings": [1, 2, 3] (optional), "action": "what to fix or say" (optional), "rank": false (optional)}, ...]. Patterns are case-insensitive;
the first matching theme wins, so list specific themes before broad ones. "ratings" limits a theme to star-rated
reviews with those stars (comments and posts have no stars, so they never match it). Type "brand" holds the
company's own posts (e.g. a Reddit flair like "[Duolingo News]"); they are listed but never ranked. "rank": false keeps a theme
(e.g. short thumbs-up with no reason) out of the "most mentioned" line. Unmatched items land in "Other".
No reviewer names or handles are kept. Every count, average and quote comes from the saved results.
"""
import argparse, json, re, sys
from datetime import datetime, timezone

SOURCES = {
    "google-play.reviews": "Google Play",
    "apple-app-store.reviews": "App Store",
    "amazon.get-product-top-reviews": "Amazon",
    "crawl4ai.amazon-product-reviews": "Amazon",
    "serper.google-serp-reviews": "Google Maps",
    "get_reddit_post_comments": "Reddit",
    "get_reddit_subreddit": "Reddit",
    "get_reddit_search": "Reddit",
    "tiktok.videos.comments": "TikTok",
    "youtube.videos.comments": "YouTube",
    "get_tikhub_xiaohongshu_app_v2_get_note_comments": "Xiaohongshu",
}
TYPES = ("complaint", "request", "praise")


def fits(kind, rating):
    """A 4–5 star review is never a complaint and a 1–2 star review never praise, unless the theme names its stars."""
    if rating is None:
        return True
    return not ((kind == "complaint" and rating >= 4) or (kind == "praise" and rating <= 2))  # ranked; "brand" (the company's own posts) is listed but never ranked


def num(value):
    try:
        return int(float(str(value).replace(",", "")))
    except (TypeError, ValueError):
        return 0


def stars(value):
    n = num(value)
    return n if 1 <= n <= 5 else None


def iso(value):
    """Return YYYY-MM-DD from ISO strings, 'Dec 06, 2026', or epoch seconds."""
    if value in (None, ""):
        return ""
    if isinstance(value, (int, float)):
        return datetime.fromtimestamp(value, timezone.utc).date().isoformat()
    text = str(value)
    if re.match(r"\d{4}-\d{2}-\d{2}", text):
        return text[:10]
    try:
        return datetime.strptime(text, "%b %d, %Y").date().isoformat()
    except ValueError:
        return ""


def item(source, key, text, rating=None, date="", likes=0, version="", link="", tool="", uid=""):
    if isinstance(version, dict):  # Amazon variants come as {"Style": "..."}
        version = ", ".join(f"{k}: {v}" for k, v in version.items())
    return {"uid": str(uid or ""), "source": source, "key": str(key or ""), "text": " ".join((text or "").split()), "rating": rating,
            "date": date, "likes": likes, "version": version or "", "link": link or "", "tool": tool}


def join(title, body):
    return f"{title} — {body}" if title and body else (title or body or "")


def from_call(tool, data):
    """Return (key, label, items) for one successful call."""
    if not isinstance(data, dict):
        return "", "", []
    src = SOURCES.get(tool, tool)
    if tool == "google-play.reviews":
        key = (data.get("search_parameters") or {}).get("product_id", "")
        return key, "", [item(src, key, r.get("snippet"), stars(r.get("rating")), iso(r.get("iso_date") or r.get("date")),
                              num(r.get("likes")), r.get("version"), "", tool, r.get("id")) for r in data.get("reviews") or []]
    if tool == "apple-app-store.reviews":
        key = (data.get("search_parameters") or {}).get("product_id", "")
        return key, "", [item(src, key, join(r.get("title"), r.get("text")), stars(r.get("rating")), iso(r.get("review_date")),
                              0, (r.get("reviewed_version") or "").replace("Version ", ""), "", tool, r.get("id"))
                         for r in data.get("reviews") or []]
    if tool == "amazon.get-product-top-reviews":
        inner = data.get("data") or {}
        key = inner.get("asin", "")
        rows = inner.get("reviews") or []
        label = (rows[0].get("product_title") or "")[:60] if rows else ""
        return key, label, [item(src, key, join(r.get("review_title"), r.get("review_comment")), stars(r.get("review_star_rating")),
                                 iso(r.get("review_date_iso")), num(r.get("helpful_votes")), r.get("reviewed_product_variant") or "",
                                 r.get("review_link"), tool, r.get("review_id")) for r in rows]
    if tool == "crawl4ai.amazon-product-reviews":
        rows = data.get("rows") or []
        key = rows[0].get("asin", "") if rows else ""
        return key, "", [item(src, key, join(r.get("title"), r.get("text")), stars(r.get("rating")), iso(r.get("date")),
                              num(r.get("helpful_votes")), r.get("variant") or "", "", tool) for r in rows]
    if tool == "serper.google-serp-reviews":
        p = data.get("searchParameters") or {}
        key = p.get("placeId") or p.get("fid") or p.get("cid") or ""
        return key, "", [item(src, key, r.get("snippet"), stars(r.get("rating")), iso(r.get("isoDate")), num(r.get("likes")),
                              "", r.get("link"), tool, r.get("id")) for r in data.get("reviews") or []]
    if tool == "get_reddit_post_comments":
        post = data.get("post") or {}
        rows = [c for c in data.get("comments") or [] if not c.get("stickied") and c.get("author") not in ("AutoModerator", "[deleted]")
                and c.get("body") not in ("[deleted]", "[removed]")]
        return post.get("id", ""), (post.get("title") or "")[:60], [
            item(src, post.get("id"), c.get("body"), None, iso(c.get("created_utc")), num(c.get("score") or c.get("ups")), "",
                 c.get("url"), tool, c.get("id")) for c in rows]
    if tool in ("get_reddit_subreddit", "get_reddit_search"):
        posts = data.get("posts") or []
        key = "r/" + posts[0].get("subreddit", "") if tool == "get_reddit_subreddit" and posts else ""
        return key, "", [item(src, key, ("[%s] " % p["link_flair_text"].split(":")[0].strip() if p.get("link_flair_text") else "")
                              + join(p.get("title"), (p.get("selftext") or "")[:600]), None, iso(p.get("created_utc")),
                              num(p.get("score")), "", "https://www.reddit.com" + p["permalink"] if p.get("permalink") else p.get("url"),
                              tool, p.get("id")) for p in posts]
    if tool in ("tiktok.videos.comments", "youtube.videos.comments"):
        rows = (data.get("data") or {}).get("comments") or []
        return "", "", [item(src, "", c.get("text"), None, iso(c.get("createdAt")), num(c.get("likes", c.get("likeCount"))), "", "", tool, c.get("id"))
                        for c in rows]
    if tool == "get_tikhub_xiaohongshu_app_v2_get_note_comments":
        rows = (((data.get("data") or {}).get("data") or {}).get("comments")) or []
        key = rows[0].get("note_id", "") if rows else ""
        return key, "", [item(src, key, c.get("content"), None, iso(c.get("time")), num(c.get("like_count")), "", "", tool, c.get("id")) for c in rows]
    return "", "", []


def criterion(text):
    """Quote text for a COUNTIF criterion: ~ * ? are wildcards there, and " doubles inside a string."""
    return re.sub(r"([~*?])", r"~\1", text).replace('"', '""')


def load_calls(path):
    with open(path, encoding="utf-8") as f:
        doc = json.load(f)
    for call in doc.get("calls") or doc.get("results") or []:
        ok = call.get("ok", call.get("successful"))
        cost = call.get("costUsd")
        if cost is None and call.get("customer_cost_micros_usd") is not None:
            cost = call["customer_cost_micros_usd"] / 1_000_000
        yield call.get("tool") or "", ok is True, cost or 0.0, call.get("data")


def cmd_items(args):
    names = dict(n.split("=", 1) for n in args.name or [])
    rows, seen, spend, calls, failed, empty, per_call = [], set(), 0.0, 0, [], [], []
    for path in args.runs:
        for tool, ok, cost, data in load_calls(path):
            calls += 1
            spend += cost
            if not ok:
                failed.append(f"#{calls} {tool}")
                continue
            key, label, got = from_call(tool, data)
            target = names.get(f"#{calls}") or names.get(key) or label or key or f"{SOURCES.get(tool, tool)} #{calls}"
            per_call.append(f"#{calls} {SOURCES.get(tool, tool)} {key or '-'} -> {target}: {len(got)}")
            if not got and tool in SOURCES:
                empty.append(f"#{calls} {SOURCES[tool]} {key or target}")
            for r in got:
                r["target"] = target
                dedup = (r["source"], r["uid"]) if r["uid"] else (r["source"], r["target"], r["text"])
                if not r["text"] or dedup in seen:
                    continue
                seen.add(dedup)
                r["in_window"] = not args.since or not r["date"] or r["date"] >= args.since
                rows.append(r)
    kept = [r for r in rows if r["in_window"]]
    meta = {"since": args.since or "", "collected": datetime.now(timezone.utc).date().isoformat(), "calls": calls,
            "failed_calls": failed, "empty_calls": empty, "spend_usd": round(spend, 6)}
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump({"meta": meta, "rows": kept}, f, ensure_ascii=False)
    print(f"calls={calls} failed={len(failed)} empty={len(empty)} spend=${spend:.4f} items={len(kept)}"
          + (f" (dropped {len(rows) - len(kept)} before {args.since})" if args.since else ""))
    print("per call: " + "; ".join(per_call))
    if failed or empty:
        print("failed: " + (", ".join(failed) or "none") + " | returned nothing: " + (", ".join(empty) or "none"))
    by = {}
    for r in kept:
        by[(r["target"], r["source"])] = by.get((r["target"], r["source"]), [])
        by[(r["target"], r["source"])].append(r)
    for (target, source), group in sorted(by.items()):
        rated = [r["rating"] for r in group if r["rating"]]
        dates = sorted(r["date"] for r in group if r["date"])
        dist = " ".join(f"{s}*:{rated.count(s)}" for s in range(1, 6)) if rated else "no stars"
        avg = f" avg {sum(rated) / len(rated):.2f}" if rated else ""
        span = f" {dates[0]}..{dates[-1]}" if dates else ""
        print(f"{target} | {source}: {len(group)} items{span} | {dist}{avg}")


def cmd_report(args):
    with open(args.items, encoding="utf-8") as f:
        doc = json.load(f)
    with open(args.themes, encoding="utf-8") as f:
        themes = json.load(f)
    for t in themes:
        if t.get("type") not in TYPES + ("brand",):
            sys.exit(f"theme {t.get('theme')!r}: type must be one of {', '.join(TYPES)}, brand")
        t["re"] = re.compile("|".join(t["patterns"]), re.I)
    meta, rows = doc["meta"], doc["rows"]
    for r in rows:
        hit = next((t for t in themes if (r["rating"] in t["ratings"] if t.get("ratings") else fits(t["type"], r["rating"]))
                    and t["re"].search(r["text"])), None)
        r["theme"], r["type"] = (hit["theme"], hit["type"]) if hit else ("Other", "")
    names = [t["theme"] for t in themes] + ["Other"]
    rows.sort(key=lambda r: (names.index(r["theme"]), -r["likes"], r["rating"] or 0))
    n = len(rows) + 1
    targets = sorted({r["target"] for r in rows})
    headers = ["Theme", "Type", "Source", "Target", "Rating", "Date", "Text", "Likes / Helpful", "Version", "Link"]
    item_rows = [[r["theme"], r["type"], r["source"], r["target"], r["rating"], r["date"], r["text"][:1000], r["likes"],
                  r["version"], r["link"]] for r in rows]
    print(f"{len(rows)} items | targets: {', '.join(targets)} | spend ${meta['spend_usd']:.4f}")
    theme_rows, counts = [], {}
    for t in themes + [{"theme": "Other", "type": "", "action": ""}]:
        name = t["theme"]
        group = [r for r in rows if r["theme"] == name]
        if not group:
            print(f"- {name}: 0 items")
            continue
        if t.get("rank", True):
            counts[name] = (t["type"], len(group))
        rated = [r["rating"] for r in group if r["rating"]]
        examples = sorted(group, key=lambda r: (-r["likes"], -min(len(r["text"]), 300)))[:3]
        row_no = len(theme_rows) + 2
        crit = criterion(name)
        line = [name, t["type"], {"formula": f'=COUNTIF(Items!A2:A{n},"{crit}")'},
                {"formula": f"=C{row_no}/COUNTA(Items!A2:A{n})"},
                {"formula": f'=IFERROR(AVERAGEIF(Items!A2:A{n},"{crit}",Items!E2:E{n}),"")'},
                ", ".join(sorted({r["source"] for r in group})), t.get("action", "")]
        if len(targets) > 1:
            line += [{"formula": f'=COUNTIFS(Items!A2:A{n},"{crit}",Items!D2:D{n},"{criterion(x)}")'} for x in targets]
        theme_rows.append(line + [r["text"][:200] for r in examples] + [""] * (3 - len(examples)))
        avg = f", avg {sum(rated) / len(rated):.2f} stars" if rated else ""
        share = 100 * len(group) / len(rows)
        per_target = " (" + ", ".join(f"{x} {sum(1 for r in group if r['target'] == x)}" for x in targets) + ")" if len(targets) > 1 else ""
        print(f"- [{t['type'] or 'unmatched'}] {name}: {len(group)} items, {share:.0f}%{avg}{per_target}")
        for r in examples[:2]:
            print(f"    {r['source'][:7]} {('%s*' % r['rating']) if r['rating'] else '  '} {r['likes']:>5} {r['text'][:110]}")
    # The only themes the reply may call the most mentioned complaint / request / praise.
    tops = []
    for kind in TYPES:
        ranked = [(name, c) for name, (k, c) in counts.items() if k == kind]
        if ranked:
            name, c = max(ranked, key=lambda x: x[1])
            tops.append(f"most mentioned {kind}: {name} ({c})")
    print("; ".join(tops) or "no themes matched")
    theme_headers = ["Theme", "Type", "Mentions", "Share of items", "Avg rating", "Sources", "What to do"] + \
        (targets if len(targets) > 1 else []) + ["Example 1", "Example 2", "Example 3"]
    rated_all = [r for r in rows if r["rating"]]
    summary = [["Title", args.title or "Voice of customer"], ["Targets", ", ".join(targets)],
               ["Since", meta["since"] or "newest available"], ["Collected", meta["collected"]],
               ["Items", {"formula": f"=COUNTA(Items!A2:A{n})"}],
               ["Avg rating (rated items)", {"formula": f'=IFERROR(AVERAGE(Items!E2:E{n}),"")'}]]
    summary += [[f"{s}-star reviews", {"formula": f"=COUNTIF(Items!E2:E{n},{s})"}] for s in range(1, 6)] if rated_all else []
    summary += [[f"{s} items", {"formula": f'=COUNTIF(Items!C2:C{n},"{s}")'}] for s in sorted({r["source"] for r in rows})]
    summary += [["AIsa calls", meta["calls"]], ["Failed calls", ", ".join(meta["failed_calls"]) or "none"],
                ["Calls that returned nothing", ", ".join(meta["empty_calls"]) or "none"],
                ["AIsa spend (USD)", meta["spend_usd"]],
                ["Method", "Each item is counted once, under the first theme whose patterns match; Other = no theme matched. "
                           "Reviewer names and handles are not collected."]]
    spec = {"sheets": [
        {"name": "Themes", "headers": theme_headers, "rows": theme_rows, "formats": {"D": "0%", "E": "0.00"}},
        {"name": "Items", "headers": headers, "rows": item_rows, "formats": {"H": "#,##0"}},
        {"name": "Summary", "headers": ["Field", "Value"], "rows": summary},
    ]}
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(spec, f, ensure_ascii=False)
    print(f"spec -> {args.out} (themes {len(theme_rows)}, items {len(item_rows)})")


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    a = sub.add_parser("items")
    a.add_argument("runs", nargs="+")
    a.add_argument("--name", action="append", help="KEY=Label; KEY is a product/place/post id or #N (call position)")
    a.add_argument("--since", help="drop dated items before YYYY-MM-DD (digest mode)")
    a.add_argument("-o", "--out", required=True)
    b = sub.add_parser("report")
    b.add_argument("items")
    b.add_argument("themes")
    b.add_argument("--title")
    b.add_argument("-o", "--out", required=True)
    args = p.parse_args()
    (cmd_items if args.cmd == "items" else cmd_report)(args)


if __name__ == "__main__":
    sys.exit(main())
