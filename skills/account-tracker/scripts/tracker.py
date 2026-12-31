#!/usr/bin/env python3
"""Turn saved AIsa profile and post results for a watchlist of accounts into a digest, a workbook spec and a snapshot.

  tracker.py digest RUN.json [RUN.json ...] --since YYYY-MM-DD [--until YYYY-MM-DD] [--watchlist watchlist.json]
             [--previous snapshot.json] [--collected YYYY-MM-DD] [--title TEXT] --snapshot new-snapshot.json -o spec.json
  python3 ../references/build_xlsx.py spec.json outputs/<name>.xlsx

RUN.json is an `aisa_run` result saved by Setall ({"calls": [{"tool", "ok", "costUsd", "data"}]}) or
`aisa call --json` output ({"results": [{"tool", "successful", "customer_cost_micros_usd", "data"}]}).
watchlist.json (optional) is [{"platform": "Instagram", "handle": "lululemon", "brand": "lululemon"}, ...]; for
Xiaohongshu and Douyin give "id" (user id / sec_user_id). Entries that got no data are listed as Not checked.
--previous is the snapshot written by the last run; it is the only source of follower change.

Engagement = likes + comments + shares/reposts on every platform; views and saves are kept separately.
An account's baseline is the median engagement of all posts fetched for it (pinned posts excluded). An outlier is a
post inside the window with engagement >= 2x that median, judged only when the baseline has at least 5 posts.
Every number printed or written comes from the saved results; nothing is estimated.
"""
import argparse, json, re, statistics, sys
from datetime import datetime, timezone

PLATFORMS = ["Instagram", "TikTok", "YouTube", "Xiaohongshu", "Douyin"]
TOOLS = {"crawl4ai.instagram-user-profile", "crawl4ai.instagram-user-posts", "crawl4ai.tiktok-user-profile",
         "crawl4ai.tiktok-user-videos", "crawl4ai.youtube-channel-profile", "youtube.channels.videos",
         "get_tikhub_xiaohongshu_app_v2_get_user_info", "get_tikhub_xiaohongshu_app_v2_search_users",
         "get_tikhub_xiaohongshu_app_v2_get_user_posted_notes", "get_tikhub_douyin_app_v3_handler_user_profile",
         "post_tikhub_douyin_search_fetch_user_search_v2", "get_tikhub_douyin_app_v3_fetch_user_post_videos"}
MIN_BASELINE = 5
OUTLIER_X = 2.0


def num(value):
    try:
        return int(float(str(value).replace(",", "")))
    except (TypeError, ValueError):
        return 0


def cn_count(text):
    """Xiaohongshu search shows '粉丝 31.6万'; return (316000, True) as an approximate count."""
    m = re.search(r"([\d.]+)\s*(万|亿)?", text or "")
    if not m:
        return None, False
    return int(float(m.group(1)) * {"万": 10_000, "亿": 100_000_000}.get(m.group(2), 1)), bool(m.group(2))


def iso_day(value):
    if isinstance(value, (int, float)) or (isinstance(value, str) and value.isdigit()):
        ts = int(value)
        return datetime.fromtimestamp(ts / 1000 if ts > 10**11 else ts, timezone.utc).date().isoformat() if ts else ""
    try:
        return datetime.fromisoformat(str(value).replace("Z", "+00:00")).astimezone(timezone.utc).date().isoformat()
    except ValueError:
        return ""


def norm(handle):
    return str(handle or "").strip().lstrip("@").lower()


def rows_of(data):
    return (data or {}).get("rows") or []


def tikhub(data):
    inner = (data or {}).get("data") or {}
    return inner.get("data") if isinstance(inner.get("data"), dict) else inner


def post(platform, account, date, text, url, likes=0, comments=0, shares=0, views=None, saves=None, kind="", pinned=False):
    return {"platform": platform, "account": account, "date": date, "text": " ".join((text or "").split()), "url": url,
            "likes": likes, "comments": comments, "shares": shares, "views": views, "saves": saves, "kind": kind,
            "pinned": bool(pinned), "engagement": likes + comments + shares}


def parse(tool, data):
    """Return (profiles, posts, candidates) for one successful call, or None for a tool this script does not read."""
    profiles, posts, cands = [], [], []
    if tool not in TOOLS:
        return None
    if tool == "crawl4ai.instagram-user-profile":
        for r in rows_of(data):
            profiles.append({"platform": "Instagram", "key": norm(r.get("username")), "name": r.get("full_name") or "",
                             "followers": num(r.get("followers")), "verified": r.get("is_verified"),
                             "url": r.get("profile_url") or f"https://www.instagram.com/{r.get('username')}/"})
    elif tool == "crawl4ai.instagram-user-posts":
        for r in rows_of(data):
            posts.append(post("Instagram", norm(r.get("owner")), iso_day(r.get("taken_at")), r.get("caption"), r.get("url"),
                              num(r.get("likes")), num(r.get("comments")), kind=r.get("kind") or ""))
    elif tool == "crawl4ai.tiktok-user-profile":
        for r in rows_of(data):
            profiles.append({"platform": "TikTok", "key": norm(r.get("username")), "name": r.get("nickname") or "",
                             "followers": num(r.get("followers")), "verified": r.get("verified"), "url": r.get("url") or ""})
    elif tool == "crawl4ai.tiktok-user-videos":
        for r in rows_of(data):
            s = r.get("stats") or {}
            posts.append(post("TikTok", norm((r.get("author") or {}).get("username")), iso_day(r.get("created_at")),
                              r.get("description"), r.get("url"), num(s.get("likes")), num(s.get("comments")),
                              num(s.get("shares")), num(s.get("plays")), num(s.get("saves")), "video", r.get("pinned")))
    elif tool == "crawl4ai.youtube-channel-profile":
        for r in rows_of(data):
            profiles.append({"platform": "YouTube", "key": norm(r.get("handle")), "name": r.get("title") or "",
                             "followers": num(r.get("subscribers")), "verified": None, "url": r.get("url") or "",
                             "approx": bool(re.search(r"\d[KMB]\b", r.get("subscribers_text") or ""))})
    elif tool == "youtube.channels.videos":
        for v in ((data or {}).get("data") or {}).get("videos") or []:
            # Videos carry the channel title, not the handle; digest() maps the title to a profile handle.
            posts.append(post("YouTube", "title:" + (v.get("channelTitle") or "").lower(), iso_day(v.get("publishedAt")),
                              v.get("title"), v.get("url"), num(v.get("likeCount")), num(v.get("commentCount")),
                              views=num(v.get("viewCount")), kind="video"))
    elif tool == "get_tikhub_xiaohongshu_app_v2_get_user_info":
        u = tikhub(data)
        if u.get("userid"):
            profiles.append({"platform": "Xiaohongshu", "key": u["userid"], "name": u.get("nickname") or "",
                             "followers": num(u.get("fans")), "verified": u.get("red_official_verified"),
                             "url": f"https://www.xiaohongshu.com/user/profile/{u['userid']}"})
    elif tool == "get_tikhub_xiaohongshu_app_v2_search_users":
        for u in tikhub(data).get("users") or []:
            fans, approx = cn_count(u.get("sub_title"))
            cands.append({"platform": "Xiaohongshu", "key": u.get("id"), "name": u.get("name") or "", "followers": fans,
                          "approx": approx, "verified": u.get("red_official_verified"),
                          "url": f"https://www.xiaohongshu.com/user/profile/{u.get('id')}"})
    elif tool == "get_tikhub_xiaohongshu_app_v2_get_user_posted_notes":
        for n in tikhub(data).get("notes") or []:
            posts.append(post("Xiaohongshu", (n.get("user") or {}).get("userid") or "", iso_day(n.get("create_time")),
                              (n.get("display_title") or n.get("title") or "") + " — " + (n.get("desc") or ""),
                              f"https://www.xiaohongshu.com/explore/{n.get('id')}", num(n.get("likes")),
                              num(n.get("comments_count")), num(n.get("share_count")), None,
                              num(n.get("collected_count")), n.get("type") or "", n.get("sticky")))
    elif tool == "get_tikhub_douyin_app_v3_handler_user_profile":
        u = tikhub(data).get("user") or {}
        if u.get("sec_uid"):
            profiles.append({"platform": "Douyin", "key": u["sec_uid"], "name": u.get("nickname") or "",
                             "followers": num(u.get("follower_count")),
                             "verified": bool(u.get("enterprise_verify_reason") or u.get("custom_verify")),
                             "url": f"https://www.douyin.com/user/{u['sec_uid']}"})
    elif tool == "post_tikhub_douyin_search_fetch_user_search_v2":
        for u in tikhub(data).get("user_list") or []:
            cands.append({"platform": "Douyin", "key": u.get("user_id"), "name": u.get("nick_name") or "",
                          "followers": num(u.get("fans_cnt")), "approx": False, "verified": None,
                          "url": f"https://www.douyin.com/user/{u.get('user_id')}"})
    elif tool == "get_tikhub_douyin_app_v3_fetch_user_post_videos":
        for a in tikhub(data).get("aweme_list") or []:
            s = a.get("statistics") or {}
            posts.append(post("Douyin", (a.get("author") or {}).get("sec_uid") or "", iso_day(a.get("create_time")),
                              a.get("desc"), f"https://www.douyin.com/video/{a.get('aweme_id')}", num(s.get("digg_count")),
                              num(s.get("comment_count")), num(s.get("share_count")), None, num(s.get("collect_count")),
                              "video", a.get("is_top")))
    return profiles, posts, cands


def load_calls(path):
    with open(path, encoding="utf-8") as f:
        doc = json.load(f)
    for call in doc.get("calls") or doc.get("results") or []:
        ok = call.get("ok", call.get("successful"))
        cost = call.get("costUsd")
        if cost is None and call.get("customer_cost_micros_usd") is not None:
            cost = call["customer_cost_micros_usd"] / 1_000_000
        yield call.get("tool") or "", ok is True, cost or 0.0, call.get("data")


def hint(data):
    """crawl4ai results name the account in meta warnings; used only to label empty calls."""
    warnings = (((data or {}).get("data") or {}).get("meta") or {}).get("warnings") or []
    return "; ".join(warnings)[:120]


def fmt(n):
    return "—" if n is None else f"{n:,}"


def cmd_digest(args):
    collected = args.collected or datetime.now(timezone.utc).date().isoformat()
    until = args.until or collected
    profiles, posts, cands, notes = {}, [], {}, []
    calls = spend = 0
    failed = []
    for path in args.runs:
        for tool, ok, cost, data in load_calls(path):
            calls += 1
            spend += cost
            if not ok:
                failed.append(tool)
                continue
            parsed = parse(tool, data)
            if parsed is None:
                notes.append(f"{tool}: not a pinned tool, ignored")
                continue
            p, q, c = parsed
            for prof in p:
                profiles[(prof["platform"], prof["key"])] = prof
            for cand in c:
                cands.setdefault((cand["platform"], cand["key"]), cand)
            posts.extend(q)
            if not p and not q and not c:
                notes.append(f"{tool}: returned nothing {hint(data)}".strip())
    titles = {("YouTube", "title:" + pr["name"].lower()): pr["key"] for pr in profiles.values() if pr["platform"] == "YouTube"}
    seen, unique = set(), []
    for r in posts:
        if r["platform"] == "YouTube":
            r["account"] = titles.get(("YouTube", r["account"]), r["account"].removeprefix("title:"))
        if r["url"] in seen:
            continue
        seen.add(r["url"])
        r["in_window"] = bool(r["date"]) and args.since <= r["date"] <= until
        unique.append(r)
    posts = unique
    # Accounts with posts but no profile call get followers from a search result (first run), else none.
    for r in posts:
        k = (r["platform"], r["account"])
        if k not in profiles:
            c = cands.get(k)
            profiles[k] = dict(c) if c else {"platform": r["platform"], "key": r["account"], "name": "", "followers": None,
                                             "verified": None, "url": ""}
    watch, skipped = [], []
    if args.watchlist:
        with open(args.watchlist, encoding="utf-8") as f:
            watch = json.load(f)
        # Entries marked {"skip": "<reason>"} (e.g. a same-name account that is not the official one) stay out of
        # every baseline, count and sheet, and are listed under Not checked with their reason.
        skipped = [w for w in watch if w.get("skip")]
        watch = [w for w in watch if not w.get("skip")]
        # Only report watchlist accounts; profiles from wrong handles tried along the way are dropped.
        wanted = {(w.get("platform"), norm(w.get("id") or w.get("handle"))) for w in watch}
        profiles = {k: v for k, v in profiles.items() if (k[0], norm(k[1])) in wanted}
        posts = [r for r in posts if (r["platform"], norm(r["account"])) in wanted]
    previous = {}
    if args.previous:
        with open(args.previous, encoding="utf-8") as f:
            previous = json.load(f).get("accounts") or {}
    accounts = []
    for (platform, key), prof in sorted(profiles.items(), key=lambda kv: (PLATFORMS.index(kv[0][0]), kv[0][1])):
        mine = [r for r in posts if r["platform"] == platform and r["account"] == key]
        base = [r["engagement"] for r in mine if not r["pinned"]]
        median = statistics.median(base) if len(base) >= MIN_BASELINE else None
        window = [r for r in mine if r["in_window"]]
        # Xiaohongshu and Douyin are keyed by opaque ids; show the account name instead.
        label = key if platform in ("Instagram", "TikTok", "YouTube") else (prof.get("name") or key)
        for r in mine:
            r["label"] = label
            r["multiple"] = round(r["engagement"] / median, 1) if median else None
            r["outlier"] = bool(r["in_window"] and median and r["engagement"] >= OUTLIER_X * median)
        prev = previous.get(f"{platform}:{key}") or {}
        followers, before = prof.get("followers"), prev.get("followers")
        change = followers - before if followers is not None and before is not None else None
        status = []
        if not mine:
            status.append("No posts returned")
        if median is None and mine:
            status.append(f"Baseline under {MIN_BASELINE} posts: no outlier check")
        if prof.get("approx"):
            status.append("Followers rounded by the platform (change is approximate)")
        if followers is None:
            status.append("Followers not returned")
        top = max(window, key=lambda r: r["engagement"], default=None)
        accounts.append({"platform": platform, "key": key, "label": label, "name": prof.get("name") or "", "url": prof.get("url") or "",
                         "followers": followers, "approx": bool(prof.get("approx")), "previous": before, "previous_date": prev.get("collected"),
                         "change": change, "change_pct": round(100 * change / before, 2) if change is not None and before else None,
                         "fetched": len(mine), "in_window": len(window), "median": median,
                         "rate": round(100 * median / followers, 3) if median is not None and followers else None,
                         "outliers": sum(r["outlier"] for r in mine), "top": top, "status": "; ".join(status),
                         "newest": max((r["date"] for r in mine if r["date"]), default="")})
    missing = [f"{w.get('platform')} {w.get('handle') or w.get('id')}" for w in watch
               if not any(a["platform"] == w.get("platform") and norm(a["key"]) == norm(w.get("id") or w.get("handle"))
                          and (a["fetched"] or a["followers"] is not None) for a in accounts)]
    missing += [f"{w.get('platform')} {w.get('handle') or w.get('id')} (skipped: {w['skip']})" for w in skipped]

    # Digest: the only numbers and rankings the chat reply may use.
    in_window = [r for r in posts if r["in_window"]]
    print(f"window {args.since}..{until} | collected {collected} | calls {calls} | failed {', '.join(failed) or 'none'} | spend ${spend:.4f}")
    print(f"accounts {len(accounts)} | posts fetched {len(posts)} | in window {len(in_window)} | outliers {sum(a['outliers'] for a in accounts)}")
    if missing:
        print("NOT CHECKED (no data): " + "; ".join(missing))
    for n in notes:
        print("note: " + n)
    for a in accounts:
        delta = f" ({a['change']:+,} since {a['previous_date']})" if a["change"] is not None else ""
        top = f" | top {a['top']['engagement']:,} {a['top']['url']}" if a["top"] else ""
        print(f"{a['platform'][:2]} {a['label'][:24]:<24} followers {'~' if a['approx'] else ''}{fmt(a['followers'])}{delta} | posts {a['in_window']}/{a['fetched']} "
              f"| median {fmt(a['median'] if a['median'] is None else int(a['median']))} | outliers {a['outliers']}{top}"
              + (f" | {a['status']}" if a["status"] else ""))
    outliers = sorted((r for r in posts if r["outlier"]), key=lambda r: -r["multiple"])
    print(f"OUTLIERS (>= {OUTLIER_X:g}x account median, by multiple):")
    for r in outliers[: args.top]:
        print(f"  {r['platform'][:2]} {r['label'][:18]:<18} {r['date']} {r['engagement']:>8,} {r['multiple']:>5}x {r['text'][:60]} | {r['url']}")

    def leaders(label, items, value, show):
        items = [a for a in items if value(a) is not None]
        if items:
            best = max(value(a) for a in items)
            print(f"{label}: " + ", ".join(f"{a['platform']} {a['label'][:24]} ({show(a)})" for a in items if value(a) == best))
    leaders("most posts in window", [a for a in accounts if a["in_window"]], lambda a: a["in_window"], lambda a: a["in_window"])
    leaders("most outliers", [a for a in accounts if a["outliers"]], lambda a: a["outliers"], lambda a: a["outliers"])
    leaders("biggest follower gain (%)", accounts, lambda a: a["change_pct"], lambda a: f"{a['change_pct']:+}%")
    if not any(a["change"] is not None for a in accounts):
        print("follower change: none (first run, or no previous snapshot); this run is the baseline")
    for platform in PLATFORMS:
        if sum(a["platform"] == platform and a["rate"] is not None for a in accounts) < 2:
            continue
        leaders(f"highest median engagement / followers on {platform}", [a for a in accounts if a["platform"] == platform],
                lambda a: a["rate"], lambda a: f"{a['rate']}%")

    # Workbook spec.
    n = len(posts) + 1
    post_rows = [[r["platform"], r["label"], r["date"], "Yes" if r["in_window"] else "No", r["kind"], r["text"][:500],
                  r["likes"], r["comments"], r["shares"], r["saves"], r["views"], r["engagement"], r["multiple"],
                  "Yes" if r["outlier"] else "No", "Yes" if r["pinned"] else "", r["url"]]
                 for r in sorted(posts, key=lambda r: (PLATFORMS.index(r["platform"]), r["label"], r["date"]))]
    acc_rows = []
    for i, a in enumerate(accounts, start=2):
        crit_p, crit_a = f'"{a["platform"]}"', '"' + a["label"].replace('"', '""') + '"'
        acc_rows.append([a["platform"], a["label"], a["name"], a["url"], a["followers"], a["previous"],
                         {"formula": f'=IF(AND(ISNUMBER(E{i}),ISNUMBER(F{i})),E{i}-F{i},"")'},
                         {"formula": f'=IF(AND(ISNUMBER(G{i}),F{i}>0),G{i}/F{i},"")'}, a["fetched"],
                         {"formula": f'=COUNTIFS(Posts!A2:A{n},{crit_p},Posts!B2:B{n},{crit_a},Posts!D2:D{n},"Yes")'},
                         a["median"], a["rate"] / 100 if a["rate"] is not None else None,
                         {"formula": f'=COUNTIFS(Posts!A2:A{n},{crit_p},Posts!B2:B{n},{crit_a},Posts!N2:N{n},"Yes")'},
                         a["top"]["url"] if a["top"] else "", a["status"], collected])
    out_rows = [[r["platform"], r["label"], r["date"], r["text"][:300], r["engagement"], r["multiple"], r["views"], r["url"]]
                for r in outliers]
    m = len(accounts) + 1
    summary = [["Title", args.title or "Account tracker"], ["Window", f"{args.since} to {until}"], ["Collected", collected],
               ["Accounts", {"formula": f"=COUNTA(Accounts!B2:B{m})"}],
               ["Posts in window", {"formula": f'=COUNTIF(Posts!D2:D{n},"Yes")'}],
               ["Outliers", {"formula": f'=COUNTIF(Posts!N2:N{n},"Yes")'}],
               ["Not checked", "; ".join(missing) or "none"], ["AIsa calls", calls],
               ["Failed calls", ", ".join(failed) or "none"], ["AIsa spend (USD)", round(spend, 6)],
               ["Engagement", "likes + comments + shares; views and saves shown separately"],
               ["Outlier", f"post in the window with engagement >= {OUTLIER_X:g}x the account's median over all fetched posts "
                           f"(pinned excluded; needs {MIN_BASELINE}+ posts)"],
               ["Follower change", "against the previous run's snapshot only"]]
    sheets = [
        {"name": "Accounts", "headers": ["Platform", "Account", "Name", "Profile", "Followers", "Previous Followers", "Change",
                                         "Change %", "Posts Fetched", "Posts in Window", "Median Engagement",
                                         "Median Engagement / Followers", "Outliers", "Top Post in Window", "Notes", "Collected"],
         "rows": acc_rows, "formats": {"E": "#,##0", "F": "#,##0", "G": "+#,##0;-#,##0;0", "H": "0.00%", "K": "#,##0",
                                       "L": "0.000%"}},
        {"name": "Posts", "headers": ["Platform", "Account", "Date", "In Window", "Type", "Text", "Likes", "Comments", "Shares",
                                      "Saves", "Views", "Engagement", "x Account Median", "Outlier", "Pinned", "Link"],
         "rows": post_rows, "formats": {c: "#,##0" for c in "GHIJKL"}},
        {"name": "Outliers", "headers": ["Platform", "Account", "Date", "Text", "Engagement", "x Account Median", "Views", "Link"],
         "rows": out_rows, "formats": {"E": "#,##0", "G": "#,##0"}},
        {"name": "Summary", "headers": ["Field", "Value"], "rows": summary},
    ]
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump({"sheets": sheets}, f, ensure_ascii=False)
    snap = dict(previous)
    for a in accounts:
        if a["followers"] is not None:
            snap[f"{a['platform']}:{a['key']}"] = {"followers": a["followers"], "collected": collected, "newest_post": a["newest"]}
    with open(args.snapshot, "w", encoding="utf-8") as f:
        json.dump({"collected": collected, "accounts": snap}, f, ensure_ascii=False, indent=1)
    print(f"spec -> {args.out} (accounts {len(accounts)}, posts {len(posts)}, outliers {len(outliers)}); snapshot -> {args.snapshot}")


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    d = sub.add_parser("digest")
    d.add_argument("runs", nargs="+")
    d.add_argument("--since", required=True)
    d.add_argument("--until")
    d.add_argument("--collected")
    d.add_argument("--watchlist")
    d.add_argument("--previous")
    d.add_argument("--title")
    d.add_argument("--top", type=int, default=12)
    d.add_argument("--snapshot", required=True)
    d.add_argument("-o", "--out", required=True)
    args = p.parse_args()
    cmd_digest(args)


if __name__ == "__main__":
    sys.exit(main())
