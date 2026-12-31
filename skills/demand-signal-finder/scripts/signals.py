#!/usr/bin/env python3
"""Turn saved AIsa Reddit / X results into demand signals, score them against a model-written lens, and emit an xlsx spec.

  signals.py collect RUN.json [RUN.json ...] --topic REGEX --since YYYY-MM-DD --until YYYY-MM-DD [--x-since YYYY-MM-DD] -o signals.json
  signals.py report signals.json lens.json -o spec.json [--title TEXT]
  python3 ../references/build_xlsx.py spec.json outputs/<topic>-demand-signals_<date>.xlsx

RUN.json is either an `aisa_run` result saved by Setall ({"calls": [{"tool", "ok", "costUsd", "data"}]})
or `aisa call --json` output ({"results": [{"tool", "successful", "customer_cost_micros_usd", "data"}]}).

collect keeps on-topic threads, posts and comments, tags each with one signal type (fixed phrase rules below)
and any price it quotes, and prints a compact digest. Comments inherit their thread's window and topic.

lens.json is written by the model after reading the digest:
  {"pains": [{"name": "Price", "patterns": ["regex", ...]}], "features": [...], "alternatives": [...]}
Patterns are case-insensitive; one row can match several themes. report counts mentions, picks example links,
computes the demand verdict with a fixed rule, and prints every number the chat reply may quote.
"""
import argparse, json, re, sys
from datetime import date, datetime, timedelta, timezone

# Signal types, first match wins. Launch = someone selling a fix (supply), never counted as demand.
TYPES = [
    ("Launch", re.compile(r"\b(i|we)\s+(just\s+)?(built|made|created|launched|shipped|released|vibe[- ]?coded)\b|"
                          r"\b(made|built|created|vibe[- ]?coded)\s+(an?|my own|our own)\b|\bwe'?re building\b|\bintroducing\b|\bshow (hn|reddit)\b|\bcheck out my\b|"
                          r"\bi can (also )?(help you )?build\b|\bhappy to (show|help you build)\b|\bdm me\b", re.I)),
    ("Switching", re.compile(r"\bswitch(ed|ing)?\s+(from|away)|\bditch(ed|ing)?\b|\bmov(ed|ing)\s+(away\s+)?from\b|"
                             r"\bcancel(l?ed|l?ing)?\s+(my\s+|our\s+)?(subscription|plan|account)|\bleaving\b|"
                             r"\bgave up on\b|\breplac(e|ed|ing)\s+(my|our)\b", re.I)),
    ("Asking", re.compile(r"\blooking for (an?|some|the|recommendations?|alternatives?|options?|suggestions?|software|something)\b|\balternatives?\s+(to|for)\b|\bany alternatives?\b|\brecommend|\bsuggestions?\b|"
                          r"\bany(one)?\s+(use|using|know|tried|recommend)|\bwhat('?s| is| do you)\b.{0,50}\b(use|best|tool|app)|"
                          r"\bwhich\b.{0,40}\b(tool|app|software|platform)|\bbest\b.{0,50}\?|\bvs\.?\b", re.I)),
    ("Complaint", re.compile(r"\b(expensive|overpriced|pricey|price hike|too much|rip-?off|hate|annoying|frustrat\w*|"
                             r"bugg?y?|broken|down\b|worst|terrible|awful|bloated|clunky|ugly|useless|"
                             r"customer service|support is|no-?shows?|spam|scam)", re.I)),
]
DEMAND = ("Asking", "Switching", "Complaint")
AMOUNT = r"[$€£]?\s?\d[\d,]*(?:\.\d+)?\s?[kKmM]?\b"
# A price keeps its range and unit ("$8–10k", "$8 to $10k"), so a range is never cut to its first number.
PRICE = re.compile(r"(?:[$€£]\s?\d[\d,]*(?:\.\d+)?\s?[kKmM]?\b(?:\s?(?:-|–|—|to)\s?" + AMOUNT + r")?|\b\d[\d,]*(?:\.\d+)?\s?[kKmM]?\s?(?:usd|dollars|bucks|euros?))"
                   r"(?:\s?(?:/|per|a|an)\s?(?:mo(?:nth)?|yr|year|user|seat|month|booking))?", re.I)


def num(value):
    try:
        return int(float(str(value).replace(",", "")))
    except (TypeError, ValueError):
        return 0


def day(ts):
    return datetime.fromtimestamp(ts, timezone.utc).date().isoformat() if ts else ""


LISTICLE = re.compile(r"(?:^|\s)(?:\d{1,2}[.)]|→|•)\s")


def signal_type(text, topic=None, is_question_title=False):
    """First matching type wins. With `topic`, a phrase counts only within 100 characters of a topic word, so a
    long post that mentions the product in passing is not read as demand for it."""
    if topic is not None and len(LISTICLE.findall(text)) >= 3:
        return "Mention"  # roundups and "10 tools that replace X" lists name products; nobody is asking
    near = [m.start() for m in topic.finditer(text)] if topic is not None else None
    for name, rx in TYPES:
        for m in rx.finditer(text):
            if near is None or any(abs(m.start() - t) <= 100 for t in near):
                return name
    return "Asking" if is_question_title else "Mention"


def row(platform, kind, url, text, community, date_, score=0, comments=0, source="", thread="", thread_url=""):
    text = " ".join((text or "").split())
    return {"platform": platform, "kind": kind, "url": url, "text": text, "community": community or "", "date": date_,
            "score": score, "comments": comments, "source": source, "thread": thread, "thread_url": thread_url,
            "prices": list(dict.fromkeys(m.group(0).strip() for m in PRICE.finditer(text)))[:3]}


def flatten_comments(items, depth=0):
    for c in items or []:
        yield c
        replies = (c.get("replies") or {}).get("items") if isinstance(c.get("replies"), dict) else None
        if replies and depth < 4:
            yield from flatten_comments(replies, depth + 1)


def from_call(tool, data):
    out = []
    if not isinstance(data, dict):
        return out
    if tool == "twitter.search":
        for t in (data.get("data") or {}).get("tweets") or []:
            if t.get("isRetweet"):
                continue
            m = t.get("metrics") or {}
            out.append(row("X", "post", t.get("url") or "", t.get("text") or "", "X", (t.get("createdAt") or "")[:10],
                           num(m.get("likes")) + num(m.get("retweets")) + num(m.get("quotes")), num(m.get("replies")), tool))
    elif tool in ("get_reddit_search", "get_reddit_subreddit"):
        for p in data.get("posts") or []:
            link = "https://www.reddit.com" + p["permalink"] if p.get("permalink") else p.get("url", "")
            title = p.get("title") or ""
            text = title + (" — " + p["selftext"][:400] if p.get("selftext") else "")
            r = row("Reddit", "thread", link, text, "r/" + (p.get("subreddit") or ""), day(p.get("created_utc")),
                    num(p.get("score")), num(p.get("num_comments")), tool)
            r["title"] = title
            out.append(r)
    elif tool == "get_reddit_post_comments":
        post = data.get("post") or {}
        thread = post.get("title") or ""
        thread_url = post.get("url") or ""
        for c in flatten_comments(data.get("comments")):
            if c.get("stickied") or c.get("distinguished") == "moderator" or c.get("author") in ("AutoModerator", "[deleted]"):
                continue
            if not (c.get("body") or "").strip() or c.get("body") in ("[deleted]", "[removed]"):
                continue
            r = row("Reddit", "comment", c.get("url") or "", c.get("body"), "r/" + (post.get("subreddit") or ""),
                    day(c.get("created_utc")), num(c.get("score") or c.get("ups")), 0, tool, thread, thread_url)
            out.append(r)
    else:
        print(f"WARNING: this script cannot read {tool} results; count them yourself")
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


def thread_key(url):
    m = re.search(r"/comments/([a-z0-9]+)", url or "")
    return m.group(1) if m else url


def cmd_collect(args):
    topic = re.compile(args.topic, re.I)
    x_since = args.x_since or args.since
    rows, seen, spend, calls, failed, per_call, empty_comments = [], set(), 0.0, 0, [], [], []
    for path in args.runs:
        for tool, ok, cost, data in load_calls(path):
            calls += 1
            spend += cost
            if not ok:
                failed.append(tool)
                continue
            got = from_call(tool, data)
            per_call.append(f"{tool.replace('get_', '')}: {len(got)}")
            if tool == "get_reddit_post_comments" and not got:
                empty_comments.append(((data or {}).get("post") or {}).get("url") or "?")
            for r in got:
                # Same link, or the same X text reposted with a new short link, counts once.
                keys = {r["url"] or r["text"], " ".join(re.sub(r"https?://\S+", "", r["text"]).split()).lower()[:160]}
                if keys & seen:
                    continue
                seen |= keys
                rows.append(r)
    threads = {thread_key(r["url"]): r for r in rows if r["kind"] == "thread"}
    for r in rows:
        if r["kind"] == "comment":
            parent = threads.get(thread_key(r["thread_url"]))
            r["in_window"] = True
            r["on_topic"] = bool(topic.search(r["thread"] + " " + r["text"])) or bool(parent and parent["on_topic"])
            # A reply sits inside an on-topic thread (no proximity check) and answers the ask rather than making one.
            r["type"] = signal_type(r["text"])
            if r["type"] == "Asking":
                r["type"] = "Mention"
        else:
            lo = x_since if r["platform"] == "X" else args.since
            r["in_window"] = bool(r["date"]) and lo <= r["date"] <= args.until
            r["on_topic"] = bool(topic.search(r["text"]))
            if r["kind"] == "thread":
                # The title says what the thread is; the body only decides when the title is neutral.
                r["type"] = signal_type(r.pop("title"))
                if r["type"] == "Mention":
                    r["type"] = signal_type(r["text"], topic, r["text"].split(" — ")[0].rstrip().endswith("?"))
            else:
                # Long X posts are articles and funnel playbooks; someone asking for a tool writes a short post.
                r["type"] = "Mention" if len(r["text"]) > 1000 else signal_type(r["text"], topic)
    kept = [r for r in rows if r["in_window"] and r["on_topic"]]
    meta = {"topic": args.topic, "since": args.since, "x_since": x_since, "until": args.until,
            "collected": args.collected or date.today().isoformat(), "calls": calls, "failed_calls": failed,
            "empty_comment_pulls": empty_comments, "spend_usd": round(spend, 6),
            "dropped_off_topic": sum(1 for r in rows if r["in_window"] and not r["on_topic"]),
            "dropped_out_of_window": sum(1 for r in rows if not r["in_window"])}
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump({"meta": meta, "rows": kept}, f, ensure_ascii=False)
    print(f"calls={calls} failed={failed or 0} spend=${spend:.4f} | kept {len(kept)} on-topic rows; "
          f"dropped off-topic {meta['dropped_off_topic']}, out of window {meta['dropped_out_of_window']}")
    print("returned per call: " + "; ".join(per_call))
    if empty_comments:
        print("comment pulls that returned nothing: " + ", ".join(empty_comments))
    counts = {}
    for r in kept:
        counts[(r["kind"], r["type"])] = counts.get((r["kind"], r["type"]), 0) + 1
    print("kept by kind/type: " + ", ".join(f"{k}/{t} {n}" for (k, t), n in sorted(counts.items())))
    heads = sorted((r for r in kept if r["kind"] != "comment" and r["type"] in DEMAND), key=lambda r: -(r["comments"] + r["score"]))
    print("top demand threads/posts (comments+score):")
    for r in heads[: args.top]:
        print(f"  {r['type'][:6]:<6} {r['comments']:>4}c {r['date']} {r['community'][:22]:<22} {r['text'][:80]} | {r['url']}")
    print("sample comments (by score):")
    for r in sorted((r for r in kept if r["kind"] == "comment"), key=lambda r: -r["score"])[: args.top]:
        print(f"  {r['score']:>4} {r['type'][:6]:<6} {r['text'][:120]}")


def verdict(asks, communities, recent):
    if asks >= 10 and communities >= 5 and recent >= 2:
        return "Strong"
    if asks >= 4 and communities >= 2:
        return "Moderate"
    return "Weak"


RULE = ("Strong = 10+ asking/switching threads or posts across 5+ communities (each subreddit once, X as one) "
        "with 2+ in the last 30 days; "
        "Moderate = 4+ across 2+ communities; otherwise Weak. Launch posts and comments are not counted.")


def cmd_report(args):
    with open(args.signals, encoding="utf-8") as f:
        doc = json.load(f)
    with open(args.lens, encoding="utf-8") as f:
        lens = json.load(f)
    meta, rows = doc["meta"], doc["rows"]
    groups = [("Pain", "pains"), ("Feature", "features"), ("Alternative", "alternatives")]
    compiled = {g: [(t["name"], re.compile("|".join(t["patterns"]), re.I)) for t in lens.get(key) or []] for g, key in groups}
    for r in rows:
        # Alternatives are named anywhere; pains, features and prices count only in asking, switching or complaining rows
        # and in replies, never in a launch post or a seller's pitch, so a feature list never passes for demand.
        buyer = r["type"] in DEMAND or (r["kind"] == "comment" and r["type"] != "Launch")
        for g, _ in groups:
            hay = r["text"] if (g == "Alternative" or buyer) else ""
            r[g] = [name for name, rx in compiled[g] if hay and rx.search(hay)]
        if not buyer:
            r["prices"] = []
    until = date.fromisoformat(meta["until"])
    heads = [r for r in rows if r["kind"] != "comment" and r["type"] in ("Asking", "Switching")]
    asks = len(heads)
    comms = sorted({r["community"] for r in heads})
    recent = sum(1 for r in heads if r["date"] and date.fromisoformat(r["date"]) > until - timedelta(days=30))
    complaints = sum(1 for r in rows if r["type"] == "Complaint")
    launches = sum(1 for r in rows if r["type"] == "Launch" and r["kind"] != "comment")
    v = verdict(asks, len(comms), recent)
    prices = [r for r in rows if r["prices"]]
    print(f"window Reddit {meta['since']}..{meta['until']}, X {meta['x_since']}..{meta['until']} | rows {len(rows)} "
          f"(threads {sum(r['kind'] == 'thread' for r in rows)}, X posts {sum(r['kind'] == 'post' for r in rows)}, "
          f"comments {sum(r['kind'] == 'comment' for r in rows)}) | spend ${meta['spend_usd']:.4f} over {meta['calls']} calls")
    print(f"VERDICT: {v} demand — asking/switching {asks} across {len(comms)} communities, {recent} in last 30 days; "
          f"complaint rows {complaints}; launch threads/posts {launches}; rows quoting a price {len(prices)}")
    if args.named:
        named = re.compile(args.named, re.I)
        hits = sum(1 for r in heads if named.search(r["text"]))
        # Line 1 of the reply must carry this split, so "N asking" is never read as N people leaving the named tool.
        print(f"NAMED: {hits} of {asks} asking/switching rows name {args.named_label or args.named} in their own text")
    theme_rows, leaders = [], {}
    for g, _ in groups:
        stats = []
        for name, _rx in compiled[g]:
            hits = [r for r in rows if name in r[g]]
            if not hits:
                continue
            threads = {thread_key(r["thread_url"] or r["url"]) for r in hits}
            top = sorted(hits, key=lambda r: -(r["score"] + r["comments"]))[:3]
            stats.append((name, hits, threads, top))
        stats.sort(key=lambda s: (-len(s[1]), -len(s[2])))
        if stats:
            leaders[g] = stats[0][0] if len(stats) == 1 or len(stats[0][1]) > len(stats[1][1]) else None
        print(f"{g}s (mentions / threads):")
        for name, hits, threads, top in stats:
            plats = sorted({r["platform"] for r in hits})
            print(f"  - {name}: {len(hits)} / {len(threads)} ({', '.join(plats)}) e.g. {top[0]['text'][:70]} | {top[0]['url']}")
            theme_rows.append([g, name, len(hits), len(threads), ", ".join(plats)] + [r["url"] for r in top] + [""] * (3 - len(top)))
    # The only themes the reply may call the most mentioned (a tie names none).
    print("most mentioned: " + "; ".join(f"{g.lower()} {leaders.get(g) or 'tie / none'}" for g, _ in groups))
    if prices:
        print("price mentions:")
        for r in sorted(prices, key=lambda r: -r["score"])[:8]:
            print(f"  {', '.join(r['prices'])} — {r['text'][:80]} | {r['url']}")
    order = {"Asking": 0, "Switching": 1, "Complaint": 2, "Launch": 3, "Mention": 4}
    rows.sort(key=lambda r: (order[r["type"]], r["kind"] == "comment", -(r["score"] + r["comments"])))
    n = len(rows) + 1
    headers = ["Signal", "Platform", "Kind", "Community", "Date", "Text", "Score / Likes", "Comments", "Pains", "Features",
               "Alternatives Named", "Price Mentioned", "Link", "Thread", "Source Tool"]
    sig_rows = [[r["type"], r["platform"], r["kind"], r["community"], r["date"], r["text"][:500], r["score"], r["comments"],
                 "; ".join(r["Pain"]), "; ".join(r["Feature"]), "; ".join(r["Alternative"]), "; ".join(r["prices"]), r["url"],
                 r["thread"], r["source"]] for r in rows]
    summary = [["Title", args.title or "Demand signals"], ["Verdict", f"{v} demand"], ["Verdict rule", RULE],
               ["Reddit window", f"{meta['since']} to {meta['until']}"], ["X window", f"{meta['x_since']} to {meta['until']}"],
               ["Collected", meta["collected"]], ["Asking / switching threads and posts", asks],
               ["Communities asking", ", ".join(comms)], ["Asking / switching in last 30 days", recent],
               ["Rows kept", {"formula": f"=COUNTA(Signals!A2:A{n})"}]]
    summary += [[f"{t} rows", {"formula": f'=COUNTIF(Signals!A2:A{n},"{t}")'}] for t in order]
    summary += [["Rows quoting a price", {"formula": f'=COUNTIF(Signals!L2:L{n},"?*")'}],
                ["Dropped as off-topic", meta["dropped_off_topic"]], ["Dropped outside window", meta["dropped_out_of_window"]],
                ["AIsa calls", meta["calls"]], ["Failed calls", ", ".join(meta["failed_calls"]) or "none"],
                ["Comment pulls with no comments", ", ".join(meta["empty_comment_pulls"]) or "none"],
                ["AIsa spend (USD)", meta["spend_usd"]]]
    spec = {"sheets": [
        {"name": "Summary", "headers": ["Field", "Value"], "rows": summary},
        {"name": "Themes", "headers": ["Group", "Theme", "Mentions", "Threads", "Platforms", "Example 1", "Example 2", "Example 3"],
         "rows": theme_rows},
        {"name": "Signals", "headers": headers, "rows": sig_rows, "formats": {"G": "#,##0", "H": "#,##0"}},
    ]}
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(spec, f, ensure_ascii=False)
    print(f"spec -> {args.out} (themes {len(theme_rows)}, signals {len(sig_rows)})")


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    a = sub.add_parser("collect")
    a.add_argument("runs", nargs="+")
    a.add_argument("--topic", required=True, help="regex a row must match to count as on-topic")
    a.add_argument("--since", required=True)
    a.add_argument("--until", required=True)
    a.add_argument("--x-since", help="X window start when it is shorter than the Reddit window")
    a.add_argument("--collected")
    a.add_argument("--top", type=int, default=10)
    a.add_argument("-o", "--out", required=True)
    b = sub.add_parser("report")
    b.add_argument("signals")
    b.add_argument("lens")
    b.add_argument("--title")
    b.add_argument("--named", help="regex for the tool or brand the user named (e.g. 'calendly')")
    b.add_argument("--named-label", help="how to print it (e.g. Calendly)")
    b.add_argument("-o", "--out", required=True)
    args = p.parse_args()
    (cmd_collect if args.cmd == "collect" else cmd_report)(args)


if __name__ == "__main__":
    sys.exit(main())
