#!/usr/bin/env python3
"""Normalize saved AIsa results from Chinese platforms, cluster them with model-written theme patterns, and emit
an xlsx spec (Themes, Posts, Creators, Comments, Summary).

  cn_content.py posts  RUN.json [RUN.json ...] --since YYYY-MM-DD --until YYYY-MM-DD -o posts.json
  cn_content.py report posts.json themes.json -o spec.json [--title TEXT]
  python3 ../references/build_xlsx.py spec.json outputs/<topic>-cn-content_<date>.xlsx

RUN.json is either an `aisa_run` result saved by Setall ({"calls": [{"tool", "ok", "costUsd", "data"}]})
or `aisa call --json` output ({"results": [{"tool", "successful", "customer_cost_micros_usd", "data"}]}).
Dates are Beijing time (UTC+8). themes.json is [{"theme": "名字", "patterns": ["regex", ...]}, ...]; patterns are
case-insensitive and the first matching theme wins, so list specific themes before broad ones. Unmatched posts land
in "Other". Every count, total, rank and link printed or written comes from the saved results; nothing is estimated.
"""
import argparse, html, json, re, sys
from datetime import datetime, timedelta, timezone

CST = timezone(timedelta(hours=8))
PLATFORMS = ["Xiaohongshu", "WeChat", "Zhihu", "Weibo", "Bilibili"]
# What "engagement" adds up on each platform. Compare it only within one platform.
ENGAGEMENT = {
    "Xiaohongshu": "likes + saves + comments + shares",
    "WeChat": "not returned; ranked by reads as shown (e.g. 1.6万)",
    "Zhihu": "upvotes + saves + comments",
    "Weibo": "likes + comments + reposts",
    "Bilibili": "likes + saves + comments; plays shown separately",
}
TAG = re.compile(r"<[^>]+>")



def metric_text(r):
    """Every number printed carries its metric: reads (WeChat), or engagement plus plays/views when returned."""
    if r["platform"] == "WeChat":
        return f"reads {r['views']:,}" if r.get("views") else f"reads {r['rank']:,}"
    parts = [f"engagement {r['engagement']:,}"]
    if r.get("views"):
        parts.append(f"plays/views {r['views']:,}")
    return " · ".join(parts)


def ties(items, unit):
    """The leader by value, keeping every tie: 'A, B (tied, 15 posts)'."""
    if not items:
        return "none"
    best = max(value for _, value in items)
    names = [name for name, value in items if value == best]
    return f"{', '.join(names)} ({'tied, ' if len(names) > 1 else ''}{best:,} {unit})"

def num(value):
    """'1.6万' -> 16000, '10万+' -> 100000, '2,481' -> 2481."""
    text = str(value or "").replace(",", "").replace("+", "").strip()
    scale = 1
    if text.endswith("万"):
        text, scale = text[:-1], 10_000
    elif text.endswith("亿"):
        text, scale = text[:-1], 100_000_000
    try:
        return int(float(text) * scale)
    except ValueError:
        return 0


def day(ts):
    if not ts:
        return ""
    ts = float(ts)
    if ts > 1e12:  # milliseconds
        ts /= 1000
    return datetime.fromtimestamp(ts, CST).date().isoformat()


def clean(text):
    text = " ".join(html.unescape(TAG.sub("", text or "")).split())
    return "" if text == "-" else text


def row(platform, url, title, text, author, date, likes=0, comments=0, shares=0, saves=0, views=0, official="",
        source="", kind="post"):
    engagement = likes + comments + shares + saves
    return {"platform": platform, "kind": kind, "url": url, "title": clean(title), "text": clean(text)[:400],
            "author": author or "", "official": official, "date": date, "likes": likes, "comments": comments,
            "shares": shares, "saves": saves, "views": views, "engagement": engagement,
            # WeChat search returns no likes or comments, only reads, so WeChat ranks by reads.
            "rank": views if platform == "WeChat" else engagement, "source": source}


def walk_key(obj, key, out):
    if isinstance(obj, dict):
        if key in obj:
            out.append(obj)
            return out
        for value in obj.values():
            walk_key(value, key, out)
    elif isinstance(obj, list):
        for value in obj:
            walk_key(value, key, out)
    return out


def inner(data):
    """tikhub wraps the payload in data.data (sometimes data.data.data)."""
    value = (data or {}).get("data") if isinstance(data, dict) else None
    return value if isinstance(value, dict) else {}


def from_call(tool, data):
    out = []
    if not isinstance(data, dict):
        return out
    if tool == "get_tikhub_xiaohongshu_app_v2_search_notes":
        for item in (inner(inner(data)).get("items") or []):
            n = item.get("note") or {}
            if not n.get("id"):
                continue
            u = n.get("user") or {}
            link = f"https://www.xiaohongshu.com/explore/{n['id']}" + (f"?xsec_token={n['xsec_token']}" if n.get("xsec_token") else "")
            r = row("Xiaohongshu", link, n.get("title"), n.get("desc"), u.get("nickname"), day(n.get("timestamp")),
                    num(n.get("liked_count")), num(n.get("comments_count")), num(n.get("shared_count")),
                    num(n.get("collected_count")), official="official" if u.get("red_official_verified") else "",
                    source=tool)
            r["id"] = n["id"]
            out.append(r)
    elif tool == "post_tikhub_wechat_search_v2_fetch_search":
        for a in inner(data).get("items") or []:
            if not a.get("doc_url"):
                continue
            src = a.get("source") or {}
            reads = next((num(t["title"].replace("阅读", "")) for t in src.get("tag") or [] if "阅读" in (t.get("title") or "")), 0)
            r = row("WeChat", a["doc_url"].replace("http://", "https://", 1), a.get("title"), a.get("desc"),
                    src.get("title"), day(a.get("timestamp") or a.get("date")), views=reads, official="public account",
                    source=tool)
            out.append(r)
    elif tool == "get_tikhub_zhihu_web_fetch_article_search_v3":
        for item in inner(data).get("data") or []:
            o = item.get("object") or {}
            kind, oid = o.get("type"), o.get("id")
            if kind not in ("answer", "article", "zvideo", "question") or not oid:
                continue
            q = o.get("question") or {}
            if kind == "answer" and q.get("id"):
                link = f"https://www.zhihu.com/question/{q['id']}/answer/{oid}"
            elif kind == "article":
                link = f"https://zhuanlan.zhihu.com/p/{oid}"
            elif kind == "question":
                link = f"https://www.zhihu.com/question/{oid}"
            else:
                link = f"https://www.zhihu.com/zvideo/{oid}"
            a = o.get("author") or {}
            r = row("Zhihu", link, o.get("title") or q.get("name"), o.get("excerpt") or o.get("description"),
                    a.get("name"), day(o.get("created_time")), num(o.get("voteup_count")), num(o.get("comment_count")),
                    saves=num(o.get("favorites_count")), official="organization" if a.get("user_type") == "organization" else "",
                    source=tool, kind="question" if kind == "question" else "post")
            out.append(r)
    elif tool == "get_tikhub_weibo_app_fetch_search_all":
        for m in walk_key(inner(data).get("items") or [], "mblogid", []):
            u = m.get("user") or {}
            if not u.get("id"):
                continue
            try:
                date = datetime.strptime(m.get("created_at", ""), "%a %b %d %H:%M:%S %z %Y").astimezone(CST).date().isoformat()
            except ValueError:
                date = ""
            vt = u.get("verified_type")
            official = "organization (blue V)" if isinstance(vt, int) and 1 <= vt <= 7 else ("verified (orange V)" if u.get("verified") else "")
            r = row("Weibo", f"https://weibo.com/{u['id']}/{m['mblogid']}", "", m.get("text"), u.get("screen_name"), date,
                    num(m.get("attitudes_count")), num(m.get("comments_count")), num(m.get("reposts_count")),
                    official=official, source=tool, kind="repost" if m.get("retweeted_status") else "post")
            out.append(r)
    elif tool == "get_tikhub_bilibili_web_fetch_general_search":
        for v in inner(inner(data)).get("result") or []:
            if v.get("type") != "video" or not v.get("bvid"):
                continue
            r = row("Bilibili", f"https://www.bilibili.com/video/{v['bvid']}", v.get("title"), v.get("description"),
                    v.get("author"), day(v.get("pubdate")), num(v.get("like")), num(v.get("review")),
                    saves=num(v.get("favorites")), views=num(v.get("play")), source=tool)
            r["id"] = v["bvid"]
            out.append(r)
    elif tool == "get_tikhub_xiaohongshu_app_v2_get_note_comments":
        d = inner(data)
        d = d.get("data", d) if isinstance(d.get("data"), dict) else d
        for c in d.get("comments") or []:
            if c.get("content"):
                out.append(comment("Xiaohongshu", c.get("note_id"), c.get("content"), num(c.get("like_count")),
                                   num(c.get("sub_comment_count")), day(c.get("time")), tool))
    elif tool == "get_tikhub_bilibili_web_fetch_video_comments":
        bvid = ((data.get("params") or {}).get("bv_id")) or ""
        for c in inner(inner(data)).get("replies") or []:
            text = (c.get("content") or {}).get("message")
            if text:
                out.append(comment("Bilibili", bvid, text, num(c.get("like")), num(c.get("rcount")), day(c.get("ctime")), tool))
    return out


def comment(platform, parent_id, text, likes, replies, date, tool):
    return {"platform": platform, "kind": "comment", "parent_id": parent_id or "", "text": clean(text)[:400],
            "likes": likes, "replies": replies, "date": date, "source": tool}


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
    rows, seen, spend, calls, failed, per_call = [], set(), 0.0, 0, [], []
    for path in args.runs:
        for tool, ok, cost, data in load_calls(path):
            calls += 1
            spend += cost
            if not ok:
                failed.append(tool)
                continue
            got = from_call(tool, data)
            per_call.append(f"{tool.replace('get_tikhub_', '').replace('post_tikhub_', '')}: {len(got)}")
            for r in got:
                key = (r["kind"], r.get("url") or r.get("parent_id"), r["text"])
                if key in seen:
                    continue
                seen.add(key)
                r["in_window"] = r["kind"] == "post" and bool(r["date"]) and args.since <= r["date"] <= args.until
                rows.append(r)
    meta = {"since": args.since, "until": args.until, "collected": datetime.now(CST).date().isoformat(),
            "calls": calls, "failed_calls": failed, "spend_usd": round(spend, 6)}
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump({"meta": meta, "rows": rows}, f, ensure_ascii=False)
    posts = [r for r in rows if r["in_window"]]
    print(f"calls={calls} failed={failed or 0} spend=${spend:.4f} in-window posts={len(posts)} "
          f"comments={sum(1 for r in rows if r['kind'] == 'comment')}")
    print("returned per call: " + "; ".join(per_call))
    print(f"outside window or undated: {sum(1 for r in rows if r['kind'] in ('post', 'question') and not r['in_window'])}; "
          f"reposts skipped: {sum(1 for r in rows if r['kind'] == 'repost')}")
    for p in PLATFORMS:
        group = sorted((r for r in posts if r["platform"] == p), key=lambda r: -r["rank"])
        if not group:
            continue
        metric = "reads" if p == "WeChat" else "engagement"
        print(f"[{p}] {len(group)} posts, ranked by {metric}:")
        for r in group[: args.top]:
            ident = f" id={r['id']}" if r.get("id") else ""
            print(f"  {metric_text(r)} | {r['date']} {r['author'][:12]:<12} {(r['title'] or r['text'])[:44]}{ident}")


def cmd_report(args):
    with open(args.posts, encoding="utf-8") as f:
        doc = json.load(f)
    with open(args.themes, encoding="utf-8") as f:
        themes = [{"theme": t["theme"], "re": re.compile("|".join(t["patterns"]), re.I)} for t in json.load(f)]
    meta, rows = doc["meta"], doc["rows"]
    posts = [r for r in rows if r["in_window"]]
    for r in posts:
        r["theme"] = next((t["theme"] for t in themes if t["re"].search(f"{r['title']} | {r['text']}")), "Other")
    names = [t["theme"] for t in themes] + ["Other"]
    plats = [p for p in PLATFORMS if any(r["platform"] == p for r in posts)]
    posts.sort(key=lambda r: (names.index(r["theme"]), PLATFORMS.index(r["platform"]), -r["rank"]))
    n = len(posts) + 1
    post_headers = ["Theme", "Platform", "Date", "Title", "Text", "Author / Account", "Account Type", "Likes / Upvotes",
                    "Comments", "Shares / Reposts", "Saves", "Reads / Plays", "Engagement", "Link", "Source Tool"]
    post_rows = [[r["theme"], r["platform"], r["date"], r["title"], r["text"], r["author"], r["official"],
                  r["likes"], r["comments"], r["shares"], r["saves"], r["views"] or None,
                  r["engagement"] if r["platform"] != "WeChat" else None, r["url"], r["source"]] for r in posts]

    print(f"window {meta['since']}..{meta['until']} | {len(posts)} posts | spend ${meta['spend_usd']:.4f}")
    print("posts by platform: " + ", ".join(f"{p} {sum(1 for r in posts if r['platform'] == p)}" for p in plats))
    theme_rows = []
    for name in names:
        group = [r for r in posts if r["theme"] == name]
        if not group:
            continue
        crit = re.sub(r"([~*?])", r"~\1", name).replace('"', '""')  # COUNTIF treats ~ * ? as wildcards
        counts = [{"formula": f'=COUNTIFS(Posts!A2:A{n},"{crit}",Posts!B2:B{n},"{p}")'} for p in plats]
        # Strongest example per platform (by that platform's own ranking), up to 3 platforms.
        examples = []
        for p in sorted(plats, key=lambda p: -sum(1 for r in group if r["platform"] == p)):
            best = max((r for r in group if r["platform"] == p), key=lambda r: r["rank"], default=None)
            if best:
                examples.append(best)
        theme_rows.append([name, {"formula": f'=COUNTIF(Posts!A2:A{n},"{crit}")'}] + counts
                          + [r["url"] for r in examples[:3]] + [""] * (3 - len(examples[:3])))
        split = ", ".join(f"{p} {c}" for p in plats if (c := sum(1 for r in group if r["platform"] == p)))
        print(f"- {name}: {len(group)} posts ({split})")
        for r in examples[:3]:
            print(f"    {r['platform'][:4]} {metric_text(r)} | {(r['title'] or r['text'])[:50]} | {r['url'][:80]}")
    ranked = [(name, [r for r in posts if r["theme"] == name]) for name in names if name != "Other"]
    ranked = [(name, group) for name, group in ranked if group]
    if ranked:
        # The only theme the reply may call "most discussed"; engagement leaders are per platform, never across them.
        print(f"most posts: {ties([(name, len(group)) for name, group in ranked], 'posts')}")
        for p in plats:
            on_p = [(name, sum(r["rank"] for r in group if r["platform"] == p)) for name, group in ranked]
            on_p = [item for item in on_p if item[1] > 0]
            if on_p:
                label = "reads" if p == "WeChat" else "engagement"
                print(f"most {label} on {p}: {ties(on_p, label)}")

    creators = {}
    for r in posts:
        if not r["author"]:
            continue
        c = creators.setdefault((r["platform"], r["author"]), {"posts": 0, "rank": 0, "engagement": 0, "views": 0,
                                                                "official": r["official"], "best": r})
        c["posts"] += 1
        c["rank"] += r["rank"]
        c["engagement"] += r["engagement"]
        c["views"] += r["views"]
        if r["rank"] > c["best"]["rank"]:
            c["best"] = r
    creator_rows = []
    print("top creators per platform (by the platform's own ranking):")
    for p in plats:
        group = sorted(((k[1], v) for k, v in creators.items() if k[0] == p), key=lambda item: (-item[1]["rank"], -item[1]["posts"]))
        for i, (author, c) in enumerate(group, 1):
            creator_rows.append([p, i, author, c["official"], c["posts"], c["engagement"] if p != "WeChat" else None,
                                 c["views"] or None, (c["best"]["title"] or c["best"]["text"])[:120], c["best"]["url"]])
        top = "; ".join(f"{a} ({v['posts']} posts{', ' + v['official'] if v['official'] else ''})" for a, v in group[:3])
        print(f"  [{p}] {len(group)} accounts: {top}")
        if group and max(v["posts"] for _, v in group) > 1:
            print(f"  [{p}] most posts by one account: {ties([(a, v['posts']) for a, v in group], 'posts')}")
        else:
            print(f"  [{p}] no account posted more than once")

    titles = {r.get("id"): r["title"] or r["text"][:60] for r in rows if r.get("id")}
    comments = sorted((r for r in rows if r["kind"] == "comment"), key=lambda r: -r["likes"])
    sheets = [
        {"name": "Themes", "headers": ["Theme", "Posts"] + [f"{p} posts" for p in plats] + ["Example 1", "Example 2", "Example 3"],
         "rows": theme_rows},
        {"name": "Posts", "headers": post_headers, "rows": post_rows, "formats": {c: "#,##0" for c in "HIJKLM"}},
        {"name": "Creators", "headers": ["Platform", "Rank on Platform", "Account", "Account Type", "Posts in Window",
                                         "Engagement", "Reads / Plays", "Strongest Post", "Link"],
         "rows": creator_rows, "formats": {c: "#,##0" for c in "EFG"}},
    ]
    if comments:
        sheets.append({"name": "Comments", "headers": ["Platform", "On Post", "Comment", "Likes", "Replies", "Date"],
                       "rows": [[r["platform"], titles.get(r["parent_id"], r["parent_id"]), r["text"], r["likes"],
                                 r["replies"], r["date"]] for r in comments]})
    summary = [["Title", args.title or "Chinese platform content research"], ["Window (Beijing time)", f"{meta['since']} to {meta['until']}"],
               ["Collected", meta["collected"]], ["Posts in window", {"formula": f"=COUNTA(Posts!A2:A{n})"}]]
    summary += [[f"{p} posts", {"formula": f'=COUNTIF(Posts!B2:B{n},"{p}")'}] for p in plats]
    summary += [["Comments pulled", len(comments)], ["AIsa calls", meta["calls"]],
                ["Failed calls", ", ".join(meta["failed_calls"]) or "none"], ["AIsa spend (USD)", meta["spend_usd"]]]
    summary += [[f"Engagement on {p}", ENGAGEMENT[p]] for p in plats]
    sheets.append({"name": "Summary", "headers": ["Field", "Value"], "rows": summary})
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump({"sheets": sheets}, f, ensure_ascii=False)
    print(f"spec -> {args.out} (themes {len(theme_rows)}, posts {len(post_rows)}, creators {len(creator_rows)}, comments {len(comments)})")


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    a = sub.add_parser("posts")
    a.add_argument("runs", nargs="+")
    a.add_argument("--since", required=True)
    a.add_argument("--until", required=True)
    a.add_argument("--top", type=int, default=5)
    a.add_argument("-o", "--out", required=True)
    b = sub.add_parser("report")
    b.add_argument("posts")
    b.add_argument("themes")
    b.add_argument("--title")
    b.add_argument("-o", "--out", required=True)
    args = p.parse_args()
    (cmd_posts if args.cmd == "posts" else cmd_report)(args)


if __name__ == "__main__":
    sys.exit(main())
