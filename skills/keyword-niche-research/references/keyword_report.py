#!/usr/bin/env python3
"""Digest saved AIsa keyword/SERP results and build the keyword research workbook.

  python3 keyword_report.py digest <result.json>... [--top 25]
      Prints a compact digest (keywords, trends, SERPs, domain authority) without dumping raw data.
  python3 keyword_report.py domains <result.json>...
      Prints the JSON list of unique domains in the saved top-10 results (targets for the authority call).
  python3 keyword_report.py build <spec.json|-> <out.xlsx>
      spec = {"files": [...], "market": "...", "seeds": [...], "branded": [...], "picks": [...],
              "verdict": "...", "angles": [...], "beat": [...], "collection_date": "YYYY-MM-DD"?}

Input files are saved aisa_run outputs ({"calls":[{"tool","ok","costUsd","data"}],"spentMicros"}) or AIsa
CLI batch output ({"results":[{"tool","successful","customer_cost_micros_usd","data"}]}). Every number in
the workbook comes from these files; the spec only adds the short judgments (picks, verdict, angles, beat).
"""
import datetime, json, os, re, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

OVERVIEW = "post_dataforseo_labs_google_keyword_overview_live"
SUGGESTIONS = "post_dataforseo_labs_google_keyword_suggestions_live"
TRENDS = "post_dataforseo_keywords_trends_explore_live"
SERP = "post_dataforseo_serp_google_organic_live"
RANKS = "post_dataforseo_backlinks_bulk_ranks_live"


def load_calls(paths):
    calls, spend = [], 0.0
    for path in dict.fromkeys(paths):
        with open(path, encoding="utf-8") as f:
            doc = json.load(f)
        if isinstance(doc.get("calls"), list):  # aisa_run output saved by Setall
            for c in doc["calls"]:
                if c.get("ok"):
                    calls.append((c.get("tool"), c.get("data")))
            spend += (doc.get("spentMicros") or 0) / 1e6 if "spentMicros" in doc else sum(c.get("costUsd") or 0 for c in doc["calls"])
        elif isinstance(doc.get("results"), list):  # AIsa CLI batch output
            for r in doc["results"]:
                spend += (r.get("customer_cost_micros_usd") or 0) / 1e6
                if r.get("successful"):
                    calls.append((r.get("tool"), r.get("data")))
    return calls, round(spend, 6)


def task_results(data):
    for task in (data or {}).get("tasks") or []:
        if task.get("status_code") == 20000:
            for res in task.get("result") or []:
                yield res


def kw_row(item, kind):
    info = item.get("keyword_info") or {}
    props = item.get("keyword_properties") or {}
    trend = info.get("search_volume_trend") or {}
    pct = lambda v: None if v is None else v / 100
    return {
        "keyword": item.get("keyword"), "type": kind, "volume": info.get("search_volume"),
        "yoy": pct(trend.get("yearly")), "q": pct(trend.get("quarterly")), "kd": props.get("keyword_difficulty"),
        "cpc": info.get("cpc"), "competition": info.get("competition_level"),
        "intent": (item.get("search_intent_info") or {}).get("main_intent"),
    }


def extract(calls):
    keywords, trends, serps, ranks = {}, [], [], {}
    for tool, data in calls:
        for res in task_results(data):
            if tool == OVERVIEW:
                for it in res.get("items") or []:
                    keywords[it["keyword"].lower()] = kw_row(it, "Seed")
            elif tool == SUGGESTIONS:
                seed = res.get("seed_keyword_data")
                if seed:
                    seed.setdefault("keyword", res.get("seed_keyword"))
                    keywords[seed["keyword"].lower()] = kw_row(seed, "Seed")
                for it in res.get("items") or []:
                    keywords.setdefault(it["keyword"].lower(), kw_row(it, "Idea"))
            elif tool == TRENDS:
                for it in res.get("items") or []:
                    if it.get("averages") and it.get("keywords"):
                        trends.append(dict(zip(it["keywords"], it["averages"])))
            elif tool == SERP:
                features = [t for t in res.get("item_types") or [] if t != "organic"]
                rows = []
                for it in res.get("items") or []:
                    if it.get("type") != "organic":
                        continue
                    url, crumb = it.get("url") or "", it.get("breadcrumb") or ""
                    domain = it.get("domain") or ""
                    if "google.com/goto" in url or domain.endswith("google.com"):
                        m = re.match(r"https?://([^/\s›]+)", crumb)
                        domain, url = (m.group(1) if m else domain), (crumb or url)
                    rows.append({"position": it.get("rank_group"), "domain": re.sub(r"^www\.", "", domain.lower()),
                                 "site": it.get("website_name"), "title": it.get("title"), "url": url})
                serps.append({"keyword": res.get("keyword"), "features": features, "rows": rows})
            elif tool == RANKS:
                for it in res.get("items") or []:
                    ranks[re.sub(r"^www\.", "", str(it.get("target", "")).lower())] = it.get("rank")
    return list(keywords.values()), trends, serps, ranks


def rank_of(domain, ranks):
    while domain:
        if domain in ranks:
            return ranks[domain]
        domain = domain.partition(".")[2] if domain.count(".") > 1 else ""
    return None


def branded(keyword, terms):
    return any(re.search(rf"\b{re.escape(t.lower())}\b", keyword.lower()) for t in terms)


def digest(paths, top):
    calls, spend = load_calls(paths)
    kws, trends, serps, ranks = extract(calls)
    print(f"spend_usd={spend} keywords={len(kws)} serps={len(serps)} ranked_domains={len(ranks)}")
    fmt = lambda v: "-" if v is None else (f"{v:+.0%}" if isinstance(v, float) and abs(v) < 50 else v)
    print("keyword | type | volume | yoy | 3mo | kd | cpc | comp | intent")
    for k in sorted(kws, key=lambda r: (r["type"] != "Seed", -(r["volume"] or 0)))[:top]:
        print(f"{k['keyword']} | {k['type']} | {k['volume']} | {fmt(k['yoy'])} | {fmt(k['q'])} | {k['kd']} | {k['cpc']} | {k['competition']} | {k['intent']}")
    for t in trends:
        print("trends_12mo_avg:", ", ".join(f"{k}={v}" for k, v in t.items()))
    for s in serps:
        auth = [rank_of(r["domain"], ranks) for r in s["rows"]]
        known = [a for a in auth if a is not None]
        avg = f"{sum(known) / len(known):.0f}" if known else "-"
        print(f"SERP '{s['keyword']}' features={','.join(s['features'])} avg_authority={avg}")
        print("  " + "; ".join(f"{r['position']}:{r['domain']}({a if a is not None else '?'})" for r, a in zip(s["rows"], auth)))


def build(spec, out_path):
    from build_xlsx import build_xlsx

    calls, spend = load_calls(spec["files"])
    kws, trends, serps, ranks = extract(calls)
    date = spec.get("collection_date") or datetime.date.today().isoformat()
    terms, picks = spec.get("branded") or [], {p.lower() for p in spec.get("picks") or []}
    q = lambda s: str(s).replace('"', '""')

    kws.sort(key=lambda r: (r["type"] != "Seed", -(r["volume"] or 0)))
    kw_headers = ["Pick", "Keyword", "Type", "Branded", "Monthly searches", "Change vs last year", "Change vs 3 months ago",
                  "Keyword difficulty (0-100)", "CPC (USD)", "Ads competition", "Intent", "Source", "Collected"]
    kw_rows = [["Yes" if k["keyword"].lower() in picks else "", k["keyword"], k["type"],
                "Yes" if branded(k["keyword"], terms) else "No", k["volume"], k["yoy"], k["q"], k["kd"], k["cpc"],
                k["competition"], k["intent"], "DataForSEO Labs via AIsa", date] for k in kws]

    serp_headers = ["Keyword", "Position", "Domain", "Site name", "Title", "Shown URL", "Domain authority (0-100)", "Source", "Collected"]
    serp_rows = [[s["keyword"], r["position"], r["domain"], r["site"], r["title"], r["url"], rank_of(r["domain"], ranks),
                  "Google live results via AIsa", date] for s in serps for r in s["rows"]]

    domains = {}
    for s in serps:
        for r in s["rows"]:
            domains[r["domain"]] = domains.get(r["domain"], 0) + 1
    comp_rows = [[d, rank_of(d, ranks), {"formula": f'=COUNTIF(SERP!C:C,"{q(d)}")'},
                  {"formula": f'=MINIFS(SERP!B:B,SERP!C:C,"{q(d)}")'}]
                 for d in sorted(domains, key=lambda d: (-domains[d], d))]

    n = len(kw_rows) + 1
    summary = [
        ["Market", spec.get("market", "")],
        ["Seed keywords", ", ".join(spec.get("seeds") or [k["keyword"] for k in kws if k["type"] == "Seed"])],
        ["Collected", date],
        ["Verdict", spec.get("verdict", "")],
        ["Best long-tail angles", "\n".join(spec.get("angles") or [])],
        ["Who to beat", "\n".join(spec.get("beat") or [])],
        ["Keywords analysed", {"formula": f"=COUNTA(Keywords!B2:B{n})"}],
        ["Non-branded keywords", {"formula": f'=COUNTIF(Keywords!D2:D{n},"No")'}],
        ["Non-branded monthly searches, summed (variants overlap)", {"formula": f'=SUMIF(Keywords!D2:D{n},"No",Keywords!E2:E{n})'}],
        ["Average keyword difficulty, non-branded", {"formula": f'=AVERAGEIF(Keywords!D2:D{n},"No",Keywords!H2:H{n})'}],
        ["Picked keywords", {"formula": f'=COUNTIF(Keywords!A2:A{n},"Yes")'}],
    ]
    for s in serps:
        kw = q(s["keyword"])
        summary += [
            [f"Top 10 for \"{s['keyword']}\": average domain authority", {"formula": f'=AVERAGEIF(SERP!A:A,"{kw}",SERP!G:G)'}],
            [f"Top 10 for \"{s['keyword']}\": sites under authority 40", {"formula": f'=COUNTIFS(SERP!A:A,"{kw}",SERP!G:G,"<40")'}],
            [f"Top 10 for \"{s['keyword']}\": other result blocks", ", ".join(s["features"]) or "none"],
        ]
    for t in trends:
        summary.append(["Search interest, past 12 months (relative average)", ", ".join(f"{k}: {v}" for k, v in t.items())])
    summary.append(["AIsa spend (USD)", spend])

    build_xlsx({"sheets": [
        {"name": "Summary", "headers": ["Item", "Value"], "rows": summary},
        {"name": "Keywords", "headers": kw_headers, "rows": kw_rows, "formats": {"E": "#,##0", "F": "0%", "G": "0%", "I": "$0.00"}},
        {"name": "SERP", "headers": serp_headers, "rows": serp_rows},
        {"name": "Competitors", "headers": ["Domain", "Domain authority (0-100)", "Top-10 appearances", "Best position"], "rows": comp_rows},
    ]}, out_path)
    print(f"wrote {out_path}: keywords={len(kw_rows)} serp_rows={len(serp_rows)} domains={len(comp_rows)} spend_usd={spend}")


if __name__ == "__main__":
    args = sys.argv[1:]
    if args[:1] == ["domains"]:
        _, _, serps, _ = extract(load_calls(args[1:])[0])
        print(json.dumps(list(dict.fromkeys(r["domain"] for s in serps for r in s["rows"] if r["domain"]))))
    elif args[:1] == ["digest"]:
        top = int(args[args.index("--top") + 1]) if "--top" in args else 25
        digest([a for i, a in enumerate(args[1:], 1) if a != "--top" and args[i - 1] != "--top"], top)
    elif args[:1] == ["build"] and len(args) == 3:
        with (sys.stdin if args[1] == "-" else open(args[1], encoding="utf-8")) as f:
            build(json.load(f), args[2])
    else:
        sys.exit(__doc__)
