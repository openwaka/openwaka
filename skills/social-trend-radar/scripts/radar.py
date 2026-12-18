#!/usr/bin/env python3
"""Normalize saved AIsa social results, cluster them with model-written theme patterns, and emit an xlsx spec.

  radar.py posts  RUN.json [RUN.json ...] --since YYYY-MM-DD --until YYYY-MM-DD [--collected YYYY-MM-DD] [--match REGEX] -o posts.json
  radar.py report posts.json themes.json -o spec.json [--title TEXT] [--match REGEX]
  python3 ../references/build_xlsx.py spec.json outputs/social-trend-radar.xlsx

RUN.json is either an `aisa_run` result saved by Waka ({"calls": [{"tool", "ok", "costUsd", "data"}]})
or `aisa call --json` output ({"results": [{"tool", "successful", "customer_cost_micros_usd", "data"}]}).
themes.json is [{"theme": "Name", "patterns": ["regex", ...]}, ...]; patterns are case-insensitive and the
first matching theme wins, so list specific themes before broad ones. Unmatched posts land in "Other".
Every count, total and link printed or written comes from the saved results; nothing is estimated.
"""
import argparse, json, re, sys
from datetime import datetime, timedelta, timezone

UNITS = {"min": "minutes", "minute": "minutes", "h": "hours", "hour": "hours", "d": "days", "day": "days",
         "w": "weeks", "week": "weeks", "mo": "months", "month": "months", "y": "years", "year": "years"}


def num(value):
    try:
        return int(float(str(value).replace(",", "")))
    except (TypeError, ValueError):
        return 0


def day(ts):
    return datetime.fromtimestamp(ts, timezone.utc).date().isoformat() if ts else ""


def relative_day(text, collected):
    """YouTube returns '3d ago' / '2 weeks ago'; turn it into an approximate date."""
    m = re.match(r"(?:streamed\s+)?(\d+)\s*([a-z]+?)s?\s+ago", (text or "").lower())
    if not m or m.group(2) not in UNITS:
        return ""
    n, unit = int(m.group(1)), UNITS[m.group(2)]
    if unit == "months":
        n, unit = n * 30, "days"
    if unit == "years":
        n, unit = n * 365, "days"
    return (collected - timedelta(**{unit: n})).date().isoformat()


def row(platform, kind, url, text, author, date, likes=0, comments=0, shares=0, views=0, saves=0, source="", approx=False):
    return {"platform": platform, "kind": kind, "url": url, "text": " ".join((text or "").split()), "author": author or "",
            "date": date, "date_approx": approx, "likes": likes, "comments": comments, "shares": shares,
            "views": views, "saves": saves, "engagement": likes + comments + shares, "source": source}


def tweets(data):
    inner = data.get("data") if isinstance(data.get("data"), dict) else data
    return inner.get("tweets") or []


def from_call(tool, data, collected):
    out = []
    if not isinstance(data, dict):
        return out
    if tool in ("get_twitter_tweet_advanced_search", "get_twitter_user_last_tweets"):
        for t in tweets(data):
            text = t.get("text") or ""
            kind = "repost" if text.startswith("RT @") or t.get("retweeted_tweet") else "post"
            try:
                date = datetime.strptime(t.get("createdAt", ""), "%a %b %d %H:%M:%S %z %Y").date().isoformat()
            except ValueError:
                date = ""
            out.append(row("X", kind, t.get("url") or t.get("twitterUrl") or "", text, (t.get("author") or {}).get("userName"),
                           date, num(t.get("likeCount")), num(t.get("replyCount")),
                           num(t.get("retweetCount")) + num(t.get("quoteCount")), num(t.get("viewCount")),
                           num(t.get("bookmarkCount")), tool))
    elif tool in ("get_reddit_search", "get_reddit_subreddit"):
        for p in data.get("posts") or []:
            link = "https://www.reddit.com" + p["permalink"] if p.get("permalink") else p.get("url", "")
            text = (p.get("title") or "") + (" — " + p["selftext"][:280] if p.get("selftext") else "")
            out.append(row("Reddit", "post", link, text, "r/" + (p.get("subreddit") or ""), day(p.get("created_utc")),
                           num(p.get("score")), num(p.get("num_comments")), source=tool))
    elif tool == "get_reddit_post_comments":
        parent = (data.get("post") or {}).get("title") or ""
        for c in data.get("comments") or []:
            if c.get("stickied") or c.get("author") in ("AutoModerator", "[deleted]"):
                continue
            r = row("Reddit", "comment", c.get("url") or "", c.get("body"), "", day(c.get("created_utc")),
                    num(c.get("score") or c.get("ups")), source=tool)
            r["parent"] = parent
            out.append(r)
    elif tool == "get_youtube_search":
        for v in data.get("videos") or []:
            date = relative_day(v.get("published_time"), collected)
            out.append(row("YouTube", "post", v.get("link") or "", v.get("title"), (v.get("channel") or {}).get("title"),
                           date, views=num(v.get("views")), source=tool, approx=True))
    elif tool == "tiktok.search":
        for v in (data.get("data") or {}).get("videos") or []:
            s = v.get("stats") or {}
            out.append(row("TikTok", "post", v.get("url") or "", v.get("caption"), "", (v.get("createdAt") or "")[:10],
                           num(s.get("likes")), num(s.get("comments")), num(s.get("shares")), num(s.get("views")),
                           num(s.get("saves")), tool))
    elif tool == "get_tikhub_xiaohongshu_app_v2_search_notes":
        items = ((data.get("data") or {}).get("data") or {}).get("items") or []
        for item in items:
            n = item.get("note") or {}
            if not n.get("id"):
                continue
            link = f"https://www.xiaohongshu.com/explore/{n['id']}" + (f"?xsec_token={n['xsec_token']}" if n.get("xsec_token") else "")
            out.append(row("Xiaohongshu", "post", link, (n.get("title") or "") + " — " + (n.get("desc") or ""), "",
                           day(n.get("timestamp")), num(n.get("liked_count")), num(n.get("comments_count")),
                           num(n.get("shared_count")), saves=num(n.get("collected_count")), source=tool))
    elif tool == "get_tikhub_douyin_app_v3_fetch_hot_search_list":
        for w in ((data.get("data") or {}).get("data") or {}).get("word_list") or []:
            r = row("Douyin", "trend", "", w.get("word"), "", collected.date().isoformat(), source=tool)
            r["engagement"] = num(w.get("hot_value"))
            out.append(r)
    return out


def load_calls(path):
    with open(path, encoding="utf-8") as f:
        doc = json.load(f)
    for call in doc.get("calls") or doc.get("results") or []:
        ok = call.get("ok", call.get("successful"))
        cost = call.get("costUsd")
        if cost is None and call.get("customer_cost_micros_usd") is not None:
            cost = call["customer_cost_micros_usd"] / 1_000_000
        yield call.get("tool") or "", ok is True, cost or 0.0, call.get("data")


def cmd_posts(args):
    collected = datetime.strptime(args.collected, "%Y-%m-%d").replace(tzinfo=timezone.utc) if args.collected \
        else datetime.now(timezone.utc)
    topic_re = re.compile(args.match, re.I) if args.match else None
    rows, seen, spend, calls, failed, per_call, off_topic = [], set(), 0.0, 0, [], [], 0
    for path in args.runs:
        for tool, ok, cost, data in load_calls(path):
            calls += 1
            spend += cost
            if not ok:
                failed.append(tool)
                continue
            got = from_call(tool, data, collected)
            per_call.append(f"{tool}: {len(got)}")
            for r in got:
                key = r["url"] or (r["platform"], r["text"])
                if key in seen:
                    continue
                seen.add(key)
                r["in_window"] = r["kind"] == "trend" or (bool(r["date"]) and args.since <= r["date"] <= args.until)
                if topic_re and r["kind"] in ("post", "trend") and r["in_window"]:
                    if not topic_re.search(f"{r['author']} | {r['text']}"):
                        off_topic += 1
                        continue
                rows.append(r)
    meta = {"since": args.since, "until": args.until, "collected": collected.date().isoformat(),
            "calls": calls, "failed_calls": failed, "spend_usd": round(spend, 6),
            "off_topic_excluded": off_topic, "match_regex": args.match or ""}
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump({"meta": meta, "rows": rows}, f, ensure_ascii=False)
    posts = [r for r in rows if r["kind"] == "post" and r["in_window"]]
    print(f"calls={calls} failed={failed or 0} spend=${spend:.4f} rows={len(rows)} in-window posts={len(posts)}"
          + (f" off-topic excluded={off_topic}" if topic_re else ""))
    print("returned per call: " + "; ".join(per_call))
    by = {}
    for r in posts:
        by[r["platform"]] = by.get(r["platform"], 0) + 1
    print("in-window posts by platform: " + ", ".join(f"{k} {v}" for k, v in sorted(by.items())))
    print(f"out of window: {sum(1 for r in rows if not r['in_window'])}; reposts skipped: {sum(1 for r in rows if r['kind'] == 'repost')}")
    for r in sorted(posts, key=lambda r: -r["engagement"])[: args.top]:
        print(f"{r['platform'][:2]} {r['engagement']:>6} {r['date']} {r['author'][:18]:<18} {r['text'][:90]}")


def cmd_report(args):
    with open(args.posts, encoding="utf-8") as f:
        doc = json.load(f)
    with open(args.themes, encoding="utf-8") as f:
        themes = [{"theme": t["theme"], "re": re.compile("|".join(t["patterns"]), re.I)} for t in json.load(f)]
    meta, rows = doc["meta"], doc["rows"]
    posts = [r for r in rows if r["kind"] in ("post", "trend") and r["in_window"]]
    off_topic = int(meta.get("off_topic_excluded") or 0)
    if args.match:
        topic_re = re.compile(args.match, re.I)
        kept = [r for r in posts if topic_re.search(f"{r['author']} | {r['text']}")]
        off_topic += len(posts) - len(kept)
        posts = kept
    for r in posts:
        r["theme"] = next((t["theme"] for t in themes if t["re"].search(f"{r['author']} | {r['text']}")), "Other")
    names = [t["theme"] for t in themes] + ["Other"]
    posts.sort(key=lambda r: (names.index(r["theme"]), -r["engagement"]))
    n = len(posts) + 1
    post_headers = ["Theme", "Platform", "Date", "Text", "Author / Community", "Likes / Score", "Comments", "Shares",
                    "Views", "Saves", "Engagement", "Link", "Source Tool"]
    post_rows = [[r["theme"], r["platform"], r["date"] + (" (approx.)" if r["date_approx"] else ""), r["text"][:500],
                  r["author"], r["likes"], r["comments"], r["shares"], r["views"] or None, r["saves"] or None,
                  r["engagement"], r["url"], r["source"]] for r in posts]
    theme_rows = []
    print(f"window {meta['since']}..{meta['until']} | {len(posts)} posts | spend ${meta['spend_usd']:.4f}")
    for name in names:
        group = [r for r in posts if r["theme"] == name]
        if not group:
            continue
        top = sorted(group, key=lambda r: -r["engagement"])[:3]
        plats = sorted({r["platform"] for r in group})
        crit = re.sub(r"([~*?])", r"~\1", name).replace('"', '""')  # COUNTIF/SUMIF treat ~ * ? as wildcards
        theme_rows.append([name, {"formula": f'=COUNTIF(Posts!A2:A{n},"{crit}")'},
                           {"formula": f'=SUMIF(Posts!A2:A{n},"{crit}",Posts!K2:K{n})'}, ", ".join(plats)]
                          + [r["url"] for r in top] + [""] * (3 - len(top)))
        print(f"- {name}: {len(group)} posts, engagement {sum(r['engagement'] for r in group)}, {', '.join(plats)}")
        for r in top:
            print(f"    {r['engagement']:>6} {r['text'][:80]} | {r['url']}")
    ranked = [(name, [r for r in posts if r["theme"] == name]) for name in dict.fromkeys(r["theme"] for r in posts) if name != "Other"]
    ranked = [(name, group) for name, group in ranked if group]
    if ranked:
        by_posts = max(ranked, key=lambda item: len(item[1]))[0]
        by_engagement = max(ranked, key=lambda item: sum(r["engagement"] for r in item[1]))[0]
        # The only themes the reply may call "most discussed" / "most engaged".
        print(f"most posts: {by_posts}; most engagement: {by_engagement}")
    comments = sorted((r for r in rows if r["kind"] == "comment"), key=lambda r: -r["likes"])
    sheets = [
        {"name": "Themes", "headers": ["Theme", "Posts", "Engagement", "Platforms", "Example 1", "Example 2", "Example 3"],
         "rows": theme_rows},
        {"name": "Posts", "headers": post_headers, "rows": post_rows,
         "formats": {c: "#,##0" for c in "FGHIJK"}},
    ]
    if comments:
        sheets.append({"name": "Comments", "headers": ["Thread", "Comment", "Score", "Date", "Link"],
                       "rows": [[r.get("parent", ""), r["text"][:500], r["likes"], r["date"], r["url"]] for r in comments]})
    plats = sorted({r["platform"] for r in posts})
    summary = [["Title", args.title or "Social trend radar"], ["Window", f"{meta['since']} to {meta['until']}"],
               ["Collected", meta["collected"]],
               ["Posts in window", {"formula": f"=COUNTA(Posts!A2:A{n})"} if posts else 0],
               ["Total engagement", {"formula": f"=SUM(Posts!K2:K{n})"} if posts else 0]]
    if off_topic:
        summary.append(["Off-topic posts excluded", off_topic])
    summary += [[f"{p} posts", {"formula": f'=COUNTIF(Posts!B2:B{n},"{p}")'}] for p in plats]
    summary += [["AIsa calls", meta["calls"]], ["Failed calls", ", ".join(meta["failed_calls"]) or "none"],
                ["AIsa spend (USD)", meta["spend_usd"]],
                ["Engagement", "likes or Reddit score + comments + reposts/quotes/shares; views and saves not included"]]
    sheets.append({"name": "Summary", "headers": ["Field", "Value"], "rows": summary})
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump({"sheets": sheets}, f, ensure_ascii=False)
    print(f"spec -> {args.out} (themes {len(theme_rows)}, posts {len(post_rows)}, comments {len(comments)})")


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    a = sub.add_parser("posts")
    a.add_argument("runs", nargs="+")
    a.add_argument("--since", required=True)
    a.add_argument("--until", required=True)
    a.add_argument("--collected")
    a.add_argument("--match", help="Optional case-insensitive regex to keep only on-topic posts (Topic mode)")
    a.add_argument("--top", type=int, default=15)
    a.add_argument("-o", "--out", required=True)
    b = sub.add_parser("report")
    b.add_argument("posts")
    b.add_argument("themes")
    b.add_argument("--title")
    b.add_argument("--match", help="Optional case-insensitive regex to filter out off-topic posts before clustering")
    b.add_argument("-o", "--out", required=True)
    args = p.parse_args()
    (cmd_posts if args.cmd == "posts" else cmd_report)(args)


if __name__ == "__main__":
    sys.exit(main())
