---
name: social-trend-radar
description: Find what is hot on X, Reddit, YouTube, TikTok, Xiaohongshu (小红书) or Douyin about a topic over a recent time window, or digest the latest posts from a watchlist of accounts, using built-in AIsa social data. Clusters high-engagement posts into 3–6 themes with counts and example links, says what to do about each, and can repeat as a daily or weekly digest. Use for "what's hot on X/Reddit about Y this week", "what are people saying about Y", "trending on TikTok / 小红书 / 抖音", "watch these accounts and send me a daily digest", social listening, or trend scouting.
allowed-tools: aisa_quote aisa_run aisa_get_schema aisa_search bash write_file read_file publish_doc send_file
---

# Social Trend Radar

Turn one topic (or a list of accounts) into a short, evidence-backed read of what people are actually posting and engaging with right now — no social-account OAuth required. Every count and link comes from returned posts.

Read `references/aisa-tools.md` for pinned AIsa tool names, argument shapes and platform caveats. `scripts/radar.py` normalizes results and builds the workbook spec; `references/build_xlsx.py` writes the `.xlsx`.

## Budget & Scope

- **Hard user caps**: A stated platform list, time window, account list, post count or USD cap is a ceiling.
- **Delivery.** By default, build the Excel workbook on disk regardless of item count. Publish a Setall Doc with `publish_doc()`, passing the workbook path in `attachments`. Do not also call `send_file()` in chat by default. Use `send_file()` only for “no doc”, “file only”, an explicit request for the file in chat, or if `publish_doc()` fails, is unavailable, or returns `requesterCannotOpenTeamDoc: true`. “Chat only” skips both. “No file” skips building and attaching data files but keeps the Doc unless excluded. For “no doc”, “file only” or “Excel only”, skip the Doc and send the workbook in chat unless excluded. On scheduled runs, check for new results before running `build_xlsx.py`.
- **Defaults when unspecified**: last `7` days; X + Reddit for English/global topics, Xiaohongshu + Douyin for Chinese-market topics; max `$0.30` AIsa spend (never above `$0.50` without asking). Watchlist mode: up to `20` accounts.
- **One batch per stage**: Put every discovery call into **one** `aisa_quote()` → `aisa_run()` batch (≤ 20 calls). Run at most one follow-up batch (Reddit comments on the top threads, or page 2 of the strongest query) only if budget remains. Never split into repeated small approvals.
- **Stop & deliver**: At the cap, stop collecting and deliver with what you have; name skipped platforms or queries as **Not checked**.

## Core Rules

1. **Skip `aisa_search()` for pinned tools.** Call `aisa_quote()` then `aisa_run()` directly with the shapes in `references/aisa-tools.md`. Use `aisa_get_schema()` or `aisa_search()` only after `invalid_arguments` or a missing tool.
2. **Evidence only.**
   - Describe posts only with returned fields (text, date, likes/score, comments, reposts, views, link). Never invent reach, sentiment percentages, follower counts or "viral" claims.
   - Engagement = likes (Reddit score) + comments + reposts/quotes/shares. Views and saves are shown separately. Compare engagement **within** a platform; never rank an X post against a Reddit post as if the scales matched.
   - Keep the stated window: drop posts outside it (the script does). YouTube dates are relative ("3d ago") and marked approximate.
   - Broad keyword search returns off-topic noise (ambiguous words like "cursor", meme subreddits). Leave it in **Other** rather than forcing it into a theme, and say how many posts landed there.
   - A call that fails or returns nothing is reported as such ("account returned no posts", "comments unavailable"), never filled in.
3. **Keep raw data out of context.** `aisa_run()` saves large results to a file and returns its path. Never `read_file()` or `cat` it. Run `scripts/radar.py` on the saved files and read only its compact digest.
4. **Themes are yours, counts are the script's.** You write theme names and regex patterns; `radar.py report` assigns posts, counts them and picks example links. Quote numbers only from its output. Any ranking word ("most engaged", "biggest", "top") must match the order in that output: list themes in the report's engagement order and call a theme the most engaged only if it is first there. The report ends with `most posts: … ; most engagement: …`: only those themes may be called "most discussed" / "most engaged", and this holds for every sentence of the reply, including the advice.
5. **Privacy.** Brand, product and community names are fine. In chat, refer to individual people by what they said, not by personal handle, unless the user asked about that account (watchlist mode).

## Workflow

### Step 1: Parse the request
- **Mode**: *Topic* (a subject, product, brand or keyword) or *Watchlist* (a list of handles; X is supported).
- **Topic terms**: 2–4 queries, including product names and plain phrases people use. Add disambiguating words or `-exclusions` for ambiguous names.
- **Platforms, window, language/market, budget.** Map the window to each tool's filter (X `since:`/`until:`, Reddit `timeframe`, TikTok `datePosted`, YouTube `sp`).
- **Communities**: for Reddit, name 3–5 subreddits where the topic lives; subreddit top-of-week feeds are far cleaner than site-wide search.

### Step 2: Collect (one batch)
- **Topic mode**: X `twitter.search` (`section: "top"`, `min_faves:` floor, `-filter:replies`, `since:`/`until:`) for 1–3 queries; Reddit `get_reddit_subreddit` (`sort: "top"`, `timeframe: "week"`) per community, plus at most one site-wide `get_reddit_search` for discovery; add YouTube, TikTok, Xiaohongshu or Douyin hot search only when requested or relevant to the market.
- **Watchlist mode**: one `twitter.profiles.handle.tweets` per account (`handle`). Reposts are skipped and only posts inside the window (since the last digest) are kept.
- Then run, in one `bash` call, on every saved result file:
  ```bash
  mkdir -p outputs/radar && python3 <skill-dir>/scripts/radar.py posts <run1.json> [<run2.json> ...] --since YYYY-MM-DD --until YYYY-MM-DD --match "<topic-regex>" -o outputs/radar/posts.json
  ```
  In **Topic mode**, pass `--match "<topic-regex>"` (e.g. key topic terms and common slang/synonyms) whenever broad subreddit feeds are included so unrelated posts are cleanly excluded rather than flooding `Themes`/`Other` (omit `--match` in Watchlist mode). It prints calls, spend, failures, per-call counts, in-window posts by platform and the top posts (≤ 2 KB).

### Step 3: Dig into the top threads (optional, one batch)
If budget remains and the user wants the "why", pull comments for the 2–3 highest-engagement Reddit threads with `get_reddit_post_comments` and re-run `radar.py posts` over all files. Comments land in their own sheet.

### Step 4: Cluster into themes and deliver
Write `outputs/radar/themes.json` — 3–6 themes, most specific first, each `{"theme": "<plain-language name>", "patterns": ["<regex>", ...]}` matched case-insensitively against `community | text`. Then:
```bash
python3 <skill-dir>/scripts/radar.py report outputs/radar/posts.json outputs/radar/themes.json --title "<topic>, <window>" -o outputs/radar/spec.json \
 && python3 <skill-dir>/references/build_xlsx.py outputs/radar/spec.json outputs/<topic-slug>-trend-radar_<date>.xlsx
```
If **Other** holds most of the on-topic posts, adjust the patterns (or pass `--match` to filter off-topic subreddit posts) once and re-run; do not loop. The workbook has `Themes` (formula counts and engagement, platforms, 3 example links), `Posts`, `Comments` (if pulled) and `Summary` (window, calls, failed calls, spend, excluded off-topic count). If some posts remain in `Other`, mention that caveat briefly in chat.

By default, publish a Setall Doc in the user's language with `publish_doc()`. Summarize the window. Use only `radar.py report` for a table of themes, counts and example links in engagement order. Note coverage gaps and suggest specific posts or replies to try. Pass `outputs/<topic-slug>-trend-radar_<date>.xlsx` in `attachments` for download from the Doc or a shared link. Do not also call `send_file()` in chat by default. Use `send_file()` only for “no doc”, “file only”, an explicit request for the file in chat, or if `publish_doc()` fails, is unavailable, or returns `requesterCannotOpenTeamDoc: true`.

### Step 5: Offer the recurring digest
After delivering, offer once to repeat it (daily for watchlists, weekly for topics). On a yes, call `schedule_task()` with:
- **title**: short, e.g. "Daily X watchlist digest".
- **schedule**: `kind: "weekly"`, `time: "HH:MM"`, `weekdays: [1, 2, 3, 4, 5, 6, 7]` for daily or one day for weekly; offer a sensible time if none was given.
- **contextMode**: `"task"`, so each run starts clean with its own task memory and recent run outcomes.
- **aisaBudgetUsd**: state this run's actual AIsa spend and suggest a concrete per-run cap with a small buffer, then pass `aisaBudgetUsd` so scheduled runs are pre-approved within that cap.
- **instruction** (self-contained, ≤ 2000 characters): mode, exact queries/subreddits/handles, platforms, window = since the previous run (24 hours for daily, 7 days for weekly), spend cap per run, deliverables (chat digest, Setall Doc with the workbook attached) with any explicit opt-outs, and "if nothing new clears the engagement floor, say so in one line and skip the Doc and workbook".
Check `list_scheduled_tasks()` first to avoid duplicates. On WhatsApp, a scheduled result sent more than 24 hours after the member's last message may wait until they write again — say so when offering.

## Chat Reply Format

Keep the final summary **under 140 words** in the **user's language** (6–8 short lines, ~12–18 words per theme). Leave details in the Doc and workbook. Mention only delivered items.
- **Line 1**: Setall Doc link `[Title](url)` using the returned URL, a note that the downloadable `.xlsx` is attached in the Doc (filename if useful), window, platforms, posts reviewed, actual AIsa spend, and anything **Not checked** or failed.
- **3–6 theme bullets**: theme name — post count + the single strongest example (short quote or title + link).
- **"What to do with it"**: 2–3 concrete moves tied to themes (a reply angle, a content idea, a product or messaging fix, a thread worth joining).
- **Final line**: the offer to make it a daily/weekly digest (Step 5), unless one already exists.
