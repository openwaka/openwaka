---
name: voice-of-customer-miner
description: Mine public reviews and comments about a product, app, brand, place or post using built-in AIsa data (App Store, Google Play, Amazon, Google Maps reviews, Reddit, TikTok, YouTube and Xiaohongshu comments), group them into complaint, request and praise themes with counts and example quotes, say what to fix and what to say, and deliver a Setall Doc and Excel workbook. Can repeat weekly for new reviews. Use for "what are people complaining about in X's reviews", "what do customers ask for", "mine the reviews of these 3 competitors", "read the comments under this video / post", "what do people say about this restaurant", voice of customer, review mining, or 评论分析 / 口碑挖掘.
allowed-tools: aisa_quote aisa_run aisa_get_schema aisa_search bash write_file read_file publish_doc send_file
---

# Voice of Customer Miner

Turn one product, app, place or post (or 2–3 competitors) into a short, evidence-backed read of what customers complain about, ask for and praise — no account OAuth required. Every count, average and quote comes from returned reviews and comments.

Read `references/aisa-tools.md` for pinned AIsa tool names, argument shapes and caveats. `scripts/voc.py` normalizes results, assigns themes and builds the workbook spec; `references/build_xlsx.py` writes the `.xlsx`.

## Budget & Scope

- **Hard user caps**: A stated source list, target list, review count, time window or USD cap is a ceiling.
- **Delivery.** By default, build the Excel workbook on disk regardless of item count. Publish a Setall Doc with `publish_doc()`, passing the workbook path in `attachments`. Do not also call `send_file()` in chat by default. Use `send_file()` only for “no doc”, “file only”, an explicit request for the file in chat, or if `publish_doc()` fails, is unavailable, or returns `requesterCannotOpenTeamDoc: true`. “Chat only” skips both. “No file” skips building and attaching data files but keeps the Doc unless excluded. For “no doc”, “file only” or “Excel only”, skip the Doc and send the workbook in chat unless excluded. On scheduled runs, check for new results before running `build_xlsx.py`.
- **Defaults when unspecified**: up to `3` targets; per target, the newest ~200 Google Play and 100 App Store reviews for an app, 10–30 Amazon reviews for a product, 20–40 Google Maps reviews for a place, and the community's top threads of the month plus comments on the 3 busiest for Reddit. Max `$0.20` AIsa spend per turn (never above `$0.50` without asking).
- **One batch per stage**: Look up ids (app, ASIN, place) in **one** `aisa_quote()` → `aisa_run()` batch only when the user did not give them; put every collection call into **one** batch (≤ 20 calls); run at most one follow-up batch (comments on the busiest threads, or one more page) if budget remains. Never split into repeated small approvals.
- **Stop & deliver**: At the cap, stop collecting and deliver with what you have; name skipped sources as **Not checked**.

## Core Rules

1. **Skip `aisa_search()` for pinned tools.** Call `aisa_quote()` then `aisa_run()` directly with the shapes in `references/aisa-tools.md`. Each `calls` entry has only `tool` and `arguments` — never add `call_id` or other keys. Use `aisa_get_schema()` or `aisa_search()` only after `invalid_arguments` or a missing tool.
2. **Exact target.** Collect for the exact product, app, place or post the user named. If a lookup returns several candidates (similar app names, branches of a chain, product variants), pick the one that matches the name exactly and say which one you used, or ask. Never swap in a better-known item.
3. **Evidence only.**
   - Numbers, counts, shares, averages and rankings in the reply come from `voc.py` output, never from your own counting or estimating. Superlatives ("most", "biggest", "top") only for what the script ranks first: the report ends with `most mentioned complaint: …; most mentioned request: …; most mentioned praise: …`.
   - Conclusions cover only what was collected: "in the newest 100 App Store reviews", not "customers overall". State each source's date span from the `items` output; newest-first samples of busy apps can cover only a day or two.
   - Star ratings exist only for store, Amazon and Maps reviews. Never invent sentiment scores, NPS or percentages of "all customers".
   - A call that fails or returns nothing is reported as such ("comments unavailable for one thread"), never filled in.
4. **Keep raw data out of context.** `aisa_run()` saves large results to a file and returns its path. Never `read_file()` or `cat` it. Run `scripts/voc.py` on the saved files and read only its digest. To find themes, print a bounded sample of short texts with Python (e.g. all 1–3 star reviews and the top 40 comments by likes, ≤ 140 chars each).
5. **Privacy.** `voc.py` drops reviewer names and handles. In chat, paraphrase or quote briefly without naming people; brand, product, app and community names are fine.

## Workflow

### Step 1: Parse the request
- **Targets**: what to mine (an app, an Amazon product, a place, a brand's posts, or post URLs) and, for comparisons, the 2–3 competitors.
- **Sources**: app → App Store + Google Play (+ its subreddit if one exists); physical product → Amazon (+ Reddit); place → Google Maps; a post or video URL → that platform's comments; Chinese-market product → Xiaohongshu note comments. Use what the user names first.
- **Ids**: use ids or URLs the user gave. Otherwise look them up in one batch: `google-play.search-apps`, `apple-app-store.search-apps`, `serper.google-serp-maps`; for Amazon ask for the product link or ASIN rather than guessing.
- **Window** (digest mode: since the last run) and **budget**.

### Step 2: Collect (one batch)
Store and Amazon reviews newest first; Reddit `get_reddit_subreddit` (`sort: "top"`, `timeframe: "month"`) for the product's community. Then run on every saved result file:
```bash
mkdir -p outputs/voc && python3 <skill-dir>/scripts/voc.py items <run1.json> [<run2.json> ...] \
  --name <app.package>=<Name> --name <appstore-id>=<Name> --name r/<subreddit>=<Name> [--since YYYY-MM-DD] -o outputs/voc/items.json
```
`--name KEY=Label` maps each id to the target's name (same label merges sources; use `#N` for the N-th call when a result carries no id, as with TikTok and YouTube comments). It prints calls, spend, failed and empty calls, and per target and source: item count, date span, star distribution and average.

### Step 3: Comments on the busiest threads (optional, one batch)
If budget remains, pull `get_reddit_post_comments` for the 2–4 threads with the most comments (or TikTok / YouTube / Xiaohongshu comments for posts the user named), then re-run `voc.py items` over all files.

### Step 4: Group into themes and deliver
Print a bounded sample (Core Rule 4), then write `outputs/voc/themes.json` — 6–15 themes, requests first, then complaints, then praise, most specific first. Each theme is `{"theme": "<plain words>", "type": "complaint" | "request" | "praise", "patterns": ["<regex>", ...], "ratings": [4, 5] (optional), "action": "<what to fix or say>", "rank": false (optional)}`.
- Patterns match case-insensitively; the first matching theme wins. Add patterns in the reviews' languages when they are mixed.
- Give praise themes `"ratings": [4, 5]`, so unrated comments and low-star reviews never count as praise.
- Put the company's own posts (e.g. a Reddit flair like `[Duolingo News]`, the brand's announcement) in a theme with `"type": "brand"`; they are listed, never ranked.
- Give a catch-all for short reviews with no reason (`"patterns": ["^.{1,40}$"]`) `"rank": false` and type `"praise"` with `"ratings": [4, 5]` for the happy ones; short 1–3 star reviews with no reason stay in "Other". Never type a no-reason catch-all as a complaint. The script also refuses to put 4–5 star reviews in complaint themes or 1–2 star reviews in praise themes unless the theme names its `ratings`.
```bash
python3 <skill-dir>/scripts/voc.py report outputs/voc/items.json outputs/voc/themes.json --title "<target>: what customers say" -o outputs/voc/spec.json \
 && python3 <skill-dir>/references/build_xlsx.py outputs/voc/spec.json outputs/<target-slug>-voice-of-customer_<date>.xlsx
```
If **Other** holds more than about a quarter of items, adjust patterns once and re-run; do not loop. The workbook has `Themes` (type, formula counts and share, average stars, sources, what to do, a column per target when comparing, 3 examples), `Items` (every review and comment with theme, source, stars, date, text, likes, link) and `Summary` (targets, star counts, items per source, calls, failed or empty calls, spend).

By default, publish a Setall Doc in the user's language with `publish_doc()`. Summarize the sample. Use only `voc.py report` for a table of complaints, requests and praise with counts and anonymous examples. Note coverage gaps and recommend what to fix or say next. Pass `outputs/<target-slug>-voice-of-customer_<date>.xlsx` in `attachments` for download from the Doc or a shared link. Do not also call `send_file()` in chat by default. Use `send_file()` only for “no doc”, “file only”, an explicit request for the file in chat, or if `publish_doc()` fails, is unavailable, or returns `requesterCannotOpenTeamDoc: true`.

### Step 5: Offer the weekly digest
After delivering, offer once to repeat it weekly for new reviews. On a yes, call `schedule_task()` with:
- **title**: short, e.g. "Weekly Duolingo review digest".
- **schedule**: `kind: "weekly"`, `time: "HH:MM"`, one weekday; offer a sensible time if none was given.
- **contextMode**: `"task"`, so each run starts clean with its own task memory and recent run outcomes.
- **aisaBudgetUsd**: state this run's actual AIsa spend and suggest a concrete per-run cap with a small buffer, then pass `aisaBudgetUsd` so scheduled runs are pre-approved within that cap.
- **instruction** (self-contained, ≤ 2000 characters): targets with their exact ids and labels, sources, newest-first collection, `--since` = the previous run's date (7 days back on the first run), the theme list to reuse, spend cap per run, deliverables (chat digest of new complaints and requests, Setall Doc with the workbook attached) with any explicit opt-outs, and "if no new reviews arrived, say so in one line and skip the Doc and workbook".
Check `list_scheduled_tasks()` first to avoid duplicates. On WhatsApp, a scheduled result sent more than 24 hours after the member's last message may wait until they write again — say so when offering.

## Chat Reply Format

Short and phone-readable, in the **user's language**. Leave details in the Doc and workbook. Mention only delivered items.
- **Line 1**: Setall Doc link `[Title](url)` using the returned URL, a note that the downloadable `.xlsx` is attached in the Doc (filename if useful), targets, sources with item counts and date spans, actual AIsa spend, and anything **Not checked** or failed.
- **Top complaints, then requests, then praise**: 3–6 bullets in the report's order — theme, item count (and average stars when rated), one short paraphrased example.
- **What to fix / what to say**: 2–3 concrete moves tied to themes.
- **Final line**: the weekly-digest offer (Step 5), unless one already exists.
