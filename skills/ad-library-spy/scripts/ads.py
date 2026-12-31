#!/usr/bin/env python3
"""Normalize saved AIsa ad-library results into a compact digest and build_xlsx.py spec.

  ads.py parse RUN.json [RUN.json ...] [--brand NAME] [--collected YYYY-MM-DD] [--limit N] -o spec.json
  python3 ../references/build_xlsx.py spec.json outputs/ad-library-teardown.xlsx

RUN.json is either an `aisa_run` result saved by Setall ({"calls": [{"tool", "ok", "costUsd", "data"}]})
or `aisa call --json` output ({"results": [{"tool", "successful", "customer_cost_micros_usd", "data"}]}).
Every count, date, copy snippet and URL comes verbatim from the saved results; nothing is estimated.
"""
import argparse, collections, json, re, sys
from datetime import datetime, timezone
from urllib.parse import urlparse


def clean(value, limit=None):
    text = " ".join(str(value or "").split())
    if limit and len(text) > limit:
        return text[: limit - 1].rstrip() + "…"
    return text


def iso_date(value):
    if value is None or value == "":
        return ""
    if isinstance(value, (int, float)):
        if value > 1e12:
            value /= 1000
        return datetime.fromtimestamp(value, timezone.utc).date().isoformat()
    text = str(value).strip()
    m = re.match(r"(\d{4}-\d{2}-\d{2})", text)
    return m.group(1) if m else text[:10]


def format_platforms(value, fallback):
    if isinstance(value, list) and value:
        names = [str(v).replace("_", " ").title() for v in value if v]
        return ", ".join(dict.fromkeys(names))
    if isinstance(value, str) and value.strip():
        return value.strip()
    return fallback


def pick_card_field(cards, key):
    if not isinstance(cards, list):
        return ""
    for card in cards:
        if isinstance(card, dict):
            val = card.get(key)
            if isinstance(val, dict):
                val = val.get("text")
            if val and not str(val).strip().startswith("{{"):
                return clean(val)
    return ""


def ad_row(brand, platform, status, start_date, fmt, headline, copy, cta, landing_url, creative, source, collected):
    return {
        "brand": clean(brand),
        "platform": clean(platform),
        "status": clean(status),
        "start_date": clean(start_date),
        "format": clean(fmt) or "Unknown",
        "headline": clean(headline),
        "primary_copy": clean(copy),
        "cta": clean(cta),
        "landing_url": clean(landing_url),
        "creative": clean(creative),
        "source_tool": clean(source),
        "collection_date": collected,
    }


def extract_meta_adyntel(data, tool, collected, default_brand):
    rows = []
    raw_results = data.get("results") or []
    flat = [a for r in raw_results for a in (r if isinstance(r, list) else [r]) if isinstance(a, dict)]
    for a in flat:
        snap = a.get("snapshot") if isinstance(a.get("snapshot"), dict) else {}
        cards = snap.get("cards") if isinstance(snap.get("cards"), list) else []
        brand = snap.get("page_name") or a.get("page_name") or default_brand or "Unknown"
        platform = format_platforms(a.get("publisher_platform") or data.get("platform"), "Meta")
        active = a.get("is_active")
        status = "Active" if active is True else ("Inactive" if active is False else clean(data.get("active_status") or "Unknown").title())
        start = iso_date(a.get("start_date_formatted") or a.get("start_date") or snap.get("creation_time"))
        end = iso_date(a.get("end_date_formatted") or a.get("end_date"))
        run_window = f"{start} .. {end}" if start and end and end != start else start
        fmt = snap.get("display_format") or ("VIDEO" if snap.get("videos") else "IMAGE" if snap.get("images") else "Unknown")
        headline = clean(snap.get("title"))
        if not headline or headline.startswith("{{"):
            headline = pick_card_field(cards, "title") or headline
        body_raw = snap.get("body")
        body = clean(body_raw.get("text") if isinstance(body_raw, dict) else body_raw)
        if not body or body.startswith("{{"):
            body = pick_card_field(cards, "body") or body
        cta = clean(snap.get("cta_text")) or pick_card_field(cards, "cta_text")
        landing = clean(snap.get("link_url")) or pick_card_field(cards, "link_url")
        ad_id = a.get("ad_archive_id") or a.get("id") or a.get("ad_id") or ""
        creative = f"https://www.facebook.com/ads/library/?id={ad_id}" if ad_id else clean(snap.get("page_profile_uri"))
        rows.append(ad_row(brand, platform, status, run_window, fmt, headline, body, cta, landing, creative, tool, collected))
    reported = data.get("number_of_ads")
    return rows, reported if isinstance(reported, int) else None


def extract_meta_crawl4ai(data, tool, collected, default_brand):
    rows = []
    items = data.get("ads") or data.get("results") or (data.get("data") or {}).get("ads") or []
    if not isinstance(items, list):
        return rows, None
    for a in items:
        if not isinstance(a, dict):
            continue
        brand = a.get("page_name") or a.get("advertiser") or a.get("brand") or default_brand or "Unknown"
        platform = format_platforms(a.get("platforms") or a.get("publisher_platform"), "Meta")
        status = "Active" if a.get("is_active", True) else "Inactive"
        start = iso_date(a.get("start_date") or a.get("started_running_on") or a.get("start_date_formatted"))
        fmt = a.get("media_type") or a.get("display_format") or a.get("format") or "Unknown"
        headline = a.get("headline") or a.get("title") or ""
        body = a.get("body") or a.get("ad_copy") or a.get("text") or ""
        if isinstance(body, dict):
            body = body.get("text") or ""
        cta = a.get("cta") or a.get("cta_text") or ""
        landing = a.get("landing_url") or a.get("link_url") or a.get("url") or ""
        ad_id = a.get("ad_archive_id") or a.get("library_id") or a.get("id") or ""
        creative = a.get("ad_url") or (f"https://www.facebook.com/ads/library/?id={ad_id}" if ad_id else "")
        rows.append(ad_row(brand, platform, status, start, fmt, headline, body, cta, landing, creative, tool, collected))
    total = data.get("total_count") or data.get("number_of_ads")
    return rows, total if isinstance(total, int) else None


def extract_tiktok(data, tool, collected, default_brand):
    rows = []
    inner = data.get("data") if isinstance(data.get("data"), dict) else data
    items = inner.get("ads") or inner.get("results") or inner.get("list") or []
    if not isinstance(items, list):
        return rows, None
    for a in items:
        if not isinstance(a, dict):
            continue
        brand = a.get("advertiser_name") or a.get("brand_name") or default_brand or "Unknown"
        start = iso_date(a.get("first_shown_date") or a.get("start_date") or a.get("create_time"))
        end = iso_date(a.get("last_shown_date") or a.get("end_date"))
        run_window = f"{start} .. {end}" if start and end and end != start else start
        fmt = a.get("ad_format") or ("VIDEO" if a.get("video_url") or a.get("videos") else "IMAGE")
        headline = a.get("title") or a.get("headline") or ""
        body = a.get("ad_text") or a.get("caption") or a.get("text") or ""
        cta = a.get("cta") or a.get("call_to_action") or ""
        landing = a.get("landing_page") or a.get("landing_url") or ""
        ad_id = a.get("id") or a.get("ad_id") or ""
        creative = a.get("ad_url") or (f"https://library.tiktok.com/ads/detail/?ad_id={ad_id}" if ad_id else "")
        rows.append(ad_row(brand, "TikTok", "Active", run_window, fmt, headline, body, cta, landing, creative, tool, collected))
    total = inner.get("total") or inner.get("total_count")
    return rows, total if isinstance(total, int) else None


def extract_google(data, tool, collected, default_brand):
    rows = []
    items = data.get("ad_creatives") or data.get("ads") or data.get("results") or []
    if not isinstance(items, list):
        return rows, None
    for a in items:
        if not isinstance(a, dict):
            continue
        brand = a.get("advertiser") or a.get("advertiser_name") or default_brand or "Unknown"
        start = iso_date(a.get("first_shown") or a.get("start_date"))
        end = iso_date(a.get("last_shown") or a.get("end_date"))
        run_window = f"{start} .. {end}" if start and end and end != start else start
        fmt = a.get("format") or "Unknown"
        headline = a.get("title") or a.get("headline") or ""
        body = a.get("snippet") or a.get("text") or ""
        landing = a.get("target_domain") or a.get("landing_url") or ""
        creative = a.get("details_link") or a.get("image") or a.get("ad_creative_id") or ""
        rows.append(ad_row(brand, "Google Ads", "Active", run_window, fmt, headline, body, "", landing, creative, tool, collected))
    return rows, None


def extract_upspring(data, tool, collected, default_brand):
    item = data.get("ad") if isinstance(data.get("ad"), dict) else data
    if not isinstance(item, dict) or not (item.get("id") or item.get("ad_id") or item.get("headline") or item.get("body")):
        return [], None
    brand = item.get("advertiser_name") or item.get("brand") or default_brand or "Unknown"
    platform = format_platforms(item.get("platforms") or item.get("platform"), "Meta")
    start = iso_date(item.get("start_date") or item.get("created_at"))
    fmt = item.get("format") or item.get("media_type") or "Unknown"
    return [ad_row(brand, platform, "Active", start, fmt, item.get("headline") or item.get("title") or "",
                   item.get("body") or item.get("copy") or "", item.get("cta") or "",
                   item.get("landing_url") or "", item.get("url") or item.get("id") or "", tool, collected)], None


def from_call(tool, data, collected, default_brand):
    if not isinstance(data, dict):
        return [], None
    if tool == "adyntel.meta-ads-library-advertiser":
        return extract_meta_adyntel(data, tool, collected, default_brand)
    if tool == "crawl4ai.meta-ads-library-search":
        return extract_meta_crawl4ai(data, tool, collected, default_brand)
    if tool == "tiktok.ad-library.ads.search":
        return extract_tiktok(data, tool, collected, default_brand)
    if tool == "serpapi.google-ads-transparency":
        return extract_google(data, tool, collected, default_brand)
    if tool == "upspring.ads.detail":
        return extract_upspring(data, tool, collected, default_brand)
    return [], None


def load_calls(path):
    with open(path, encoding="utf-8") as f:
        doc = json.load(f)
    for call in doc.get("calls") or doc.get("results") or []:
        ok = call.get("ok", call.get("successful"))
        cost = call.get("costUsd")
        if cost is None and call.get("customer_cost_micros_usd") is not None:
            cost = call["customer_cost_micros_usd"] / 1_000_000
        yield call.get("tool") or "", ok is True, cost or 0.0, call.get("data")


def url_path(url):
    if not url:
        return ""
    p = urlparse(url)
    return (p.netloc + p.path).rstrip("/") if p.netloc else url


def cmd_parse(args):
    collected = args.collected or datetime.now(timezone.utc).date().isoformat()
    all_rows, seen, spend, calls, failed, reported_by_brand, per_call = [], set(), 0.0, 0, [], {}, []
    for path in args.runs:
        for tool, ok, cost, data in load_calls(path):
            calls += 1
            spend += cost
            if not ok:
                failed.append(tool)
                continue
            got, reported = from_call(tool, data, collected, args.brand)
            per_call.append(f"{tool}: {len(got)}" + (f" (total reported {reported})" if reported is not None else ""))
            if reported is not None and got:
                b = got[0]["brand"]
                reported_by_brand[b] = max(reported_by_brand.get(b, 0), reported)
            for r in got:
                key = r["creative"] or (r["brand"].lower(), r["headline"].lower(), r["primary_copy"][:80].lower(), r["landing_url"].lower())
                if key in seen:
                    continue
                seen.add(key)
                all_rows.append(r)

    if args.limit and args.limit > 0:
        capped, counts = [], collections.Counter()
        for r in all_rows:
            if counts[r["brand"]] < args.limit:
                capped.append(r)
                counts[r["brand"]] += 1
        all_rows = capped

    all_rows.sort(key=lambda r: (r["brand"].lower(), r["start_date"] or "9999-99-99", r["format"]))
    headers = ["Brand", "Platform", "Status", "Start Date / Run Window", "Format", "Headline / Hook",
               "Primary Copy", "CTA", "Landing Page URL", "Creative Link / ID", "Source Tool", "Collection Date"]
    ad_rows = [[r["brand"], r["platform"], r["status"], r["start_date"], r["format"], r["headline"],
                r["primary_copy"], r["cta"], r["landing_url"], r["creative"], r["source_tool"], r["collection_date"]]
               for r in all_rows]

    n = len(ad_rows) + 1
    brands = list(dict.fromkeys(r["brand"] for r in all_rows))
    summary_rows = []
    for b in brands:
        group = [r for r in all_rows if r["brand"] == b]
        crit = re.sub(r"([~*?])", r"~\1", b).replace('"', '""')
        plats = ", ".join(sorted({p.strip() for r in group for p in r["platform"].split(",") if p.strip()}))
        fmts = collections.Counter(r["format"].upper() for r in group)
        fmt_str = ", ".join(f"{k}: {v}" for k, v in fmts.most_common())
        dates = sorted(d[:10] for r in group for d in [r["start_date"]] if re.match(r"\d{4}-\d{2}-\d{2}", d))
        window = f"{dates[0]} .. {dates[-1]}" if dates else "n/a"
        reported = reported_by_brand.get(b)
        summary_rows.append([
            b,
            {"formula": f'=COUNTIF(Ads!A2:A{n},"{crit}")'},
            reported if reported is not None else "",
            plats,
            fmt_str,
            {"formula": f'=COUNTIFS(Ads!A2:A{n},"{crit}",Ads!E2:E{n},"VIDEO")'},
            {"formula": f'=COUNTIFS(Ads!A2:A{n},"{crit}",Ads!E2:E{n},"IMAGE")'},
            window,
        ])
    summary_rows.append([
        "Total / Research Metadata",
        {"formula": f"=COUNTA(Ads!A2:A{n})"} if ad_rows else 0,
        "",
        f"Calls: {calls} (failed: {', '.join(failed) or 'none'})",
        f"AIsa spend: ${spend:.4f}",
        {"formula": f'=COUNTIF(Ads!E2:E{n},"VIDEO")'} if ad_rows else 0,
        {"formula": f'=COUNTIF(Ads!E2:E{n},"IMAGE")'} if ad_rows else 0,
        f"Collected {collected}",
    ])

    spec = {
        "sheets": [
            {"name": "Ads", "headers": headers, "rows": ad_rows},
            {
                "name": "Brand Summary",
                "headers": ["Brand", "Ads Captured", "Total Active Reported", "Platforms", "Format Breakdown",
                            "Video Ads", "Image Ads", "Earliest .. Latest Start"],
                "rows": summary_rows,
                "formats": {"B": "#,##0", "C": "#,##0", "F": "#,##0", "G": "#,##0"},
            },
        ]
    }
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(spec, f, ensure_ascii=False)

    print(f"calls={calls} failed={failed or 0} spend=${spend:.4f} ads={len(all_rows)} brands={len(brands)} spec={args.out}")
    print("per call: " + "; ".join(per_call))
    for b in brands:
        group = [r for r in all_rows if r["brand"] == b]
        fmts = collections.Counter(r["format"] for r in group).most_common()
        ctas = collections.Counter(r["cta"] for r in group if r["cta"]).most_common(3)
        lps = collections.Counter(url_path(r["landing_url"]) for r in group if r["landing_url"]).most_common(5)
        dates = sorted(r["start_date"][:10] for r in group if re.match(r"\d{4}-\d{2}-\d{2}", r["start_date"]))
        rep = f" (reported total {reported_by_brand[b]})" if b in reported_by_brand else ""
        print(f"brand={b}: {len(group)} ads{rep} | formats={dict(fmts)} | ctas={dict(ctas)} | dates={dates[0] if dates else 'n/a'}..{dates[-1] if dates else 'n/a'}")
        if lps:
            print("  top landing pages: " + "; ".join(f"{u} ({c})" for u, c in lps))
        for r in group[:8]:
            print(f"  - [{r['start_date'][:10]} | {r['format']} | {r['cta']}] {clean(r['headline'], 55)} | {clean(r['primary_copy'], 110)} | {url_path(r['landing_url'])}")


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    a = sub.add_parser("parse")
    a.add_argument("runs", nargs="+")
    a.add_argument("--brand", help="Fallback brand name if a record omits advertiser/page name")
    a.add_argument("--collected", help="Collection date YYYY-MM-DD (default: today UTC)")
    a.add_argument("--limit", type=int, default=0, help="Optional max ads per brand (0 = keep all returned)")
    a.add_argument("-o", "--out", required=True, help="Output spec.json path for references/build_xlsx.py")
    args = p.parse_args()
    cmd_parse(args)


if __name__ == "__main__":
    sys.exit(main())
