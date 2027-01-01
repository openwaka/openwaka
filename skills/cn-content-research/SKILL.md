---
name: cn-content-research
description: Research how people talk about a topic on Chinese platforms — Xiaohongshu (小红书), WeChat official-account articles (微信公众号), Zhihu (知乎), Weibo (微博) and Bilibili (B站) — by searching each platform for the topic in a recent window, ranking the top posts, reading comments on the strongest ones, and grouping everything into themes with per-platform counts and the accounts behind them, using built-in AIsa data. Can repeat as a weekly topic pulse. Use for "小红书、公众号、知乎、微博、B 站上大家怎么聊 X", "给我看 X 的热门内容、评论和博主", "中文平台内容调研", "X 在国内社媒上的讨论", "which creators / official accounts write about X in China", or Chinese-market content and topic research. For platform-wide hot lists or X/Reddit/TikTok, use social-trend-radar instead.
allowed-tools: aisa_quote aisa_run aisa_get_schema aisa_search bash write_file read_file publish_doc send_file
---

# Chinese Platform Content Research

Turn one topic into an evidence-backed read of what Chinese platforms are publishing about it right now: the themes, the strongest posts, what commenters say, and which accounts drive it — no platform login required. Every count, rank and link comes from returned posts.

Read `references/aisa-tools.md` for pinned tool names, argument shapes and platform caveats. `scripts/cn_content.py` normalizes results and builds the workbook spec; `references/build_xlsx.py` writes the `.xlsx`.

This skill searches each platform for the topic. It is not a hot-list reader: for "what's trending on Douyin / everywhere today" or X, Reddit and TikTok, use `social-trend-radar`.

## Budget & Scope

- **Hard user caps**: A stated platform list, time window, post count or USD cap is a ceiling.
- **Delivery.** By default, build the Excel workbook on disk regardless of item count. Publish a Setall Doc with `publish_doc()`, passing the workbook path in `attachments`. Do not also call `send_file()` in chat by default. Use `send_file()` only for “no doc”, “file only”, an explicit request for the file in chat, or if `publish_doc()` fails, is unavailable, or returns `requesterCannotOpenTeamDoc: true`. “Chat only” skips both. “No file” skips building and attaching data files but keeps the Doc unless excluded. For “no doc”, “file only” or “Excel only”, skip the Doc and send the workbook in chat unless excluded. On scheduled runs, check for new results before running `build_xlsx.py`.
- **Defaults when unspecified**: last `7` days (Beijing time); Xiaohongshu + WeChat + Zhihu + Weibo + Bilibili; comments on the top `2` Xiaohongshu notes and top `2` Bilibili videos; max `$0.20` AIsa spend. Never above `$0.50` without asking. The real 5-platform run cost `$0.023` for search and `$0.022` for comments.
- **Douyin (抖音)**: keyword search has no working pinned tool. Say Douyin was **Not checked**, and offer `social-trend-radar` for Douyin's hot-search list.
- **One batch per stage**: Stage 1 puts every search into **one** `aisa_quote()` → `aisa_run()` batch. Stage 2 (comments, or page 2 of the strongest platform) is at most one more batch, only if budget remains. Never split into repeated small approvals, and stay within `$0.20` per turn unless the user approves more.
- **Stop & deliver**: At the cap, stop collecting and deliver with what you have; name skipped platforms as **Not checked**.

## Core Rules

1. **Skip `aisa_search()` for pinned tools.** Call `aisa_quote()` then `aisa_run()` directly with the shapes in `references/aisa-tools.md`. Each call entry is exactly `{"tool", "arguments"}` — never add `call_id` or other keys. Use `aisa_get_schema()` or `aisa_search()` only after `invalid_arguments` or a missing tool.
2. **Search the exact entity.** Every search uses the keyword, brand or product the user named, written as the user wrote it (Chinese if they gave Chinese). Add a synonym only alongside it, never instead of it. Conclusions cover only what was searched; never extrapolate to "the whole internet" or to platforms not checked.
3. **Evidence only.**
   - Describe posts only with returned fields (title, text, date, likes, saves, comments, shares, reads, plays, link). Never invent reach, follower counts, sentiment percentages or "viral" claims.
   - Each platform has its own engagement (see the Summary sheet). WeChat returns only reads, so WeChat ranks by reads. Compare numbers **within** a platform; never rank a Xiaohongshu note against a Bilibili video.
   - Posts outside the window are dropped (the script does). Zhihu questions carry no date and stay out of the counts.
   - Keyword search returns off-topic noise (Weibo especially). Leave it in **Other** and say how many posts landed there.
   - A call that fails or returns nothing is reported as such, never filled in.
4. **The script counts and ranks; you name and explain.** You write theme names and regex patterns; `cn_content.py report` assigns posts, counts them per platform, picks example links and ranks accounts. Quote numbers, rankings and superlatives only from its output: "most discussed" only for the theme on its `most posts:` line, "most engaged / most read on <platform>" only for the theme on that platform's line, "top creator" only for the account it ranks first on that platform. Never count or rank by hand.
5. **Keep raw data out of context.** `aisa_run()` saves large results to a file and returns its path. Never `read_file()` or `cat` it. Run `scripts/cn_content.py` on the saved files and read only its compact digest.
6. **Privacy.** Brand, media, government and official accounts (WeChat official accounts, blue-V Weibo, verified Xiaohongshu brands) may be named in chat. Refer to individual creators by what they posted, not by personal handle, unless the user asks for the creator list — it is in the workbook's `Creators` sheet.

- **Every number keeps its metric.** Quote plays/views, engagement and reads exactly as the script labels them ("478,121 plays, 27,261 engagement"); never swap one for the other. When the script prints a tie ("A, B (tied, 15 posts)"), name every tied item; never call one of them "the most".

## Workflow

### Step 1: Parse the request
- **Topic keyword(s)**: the exact term the user gave (≤ 2 keywords, one call per keyword per platform).
- **Platforms, window, budget.** Map the window to each tool: Xiaohongshu `time_filter` (`一天内` / `一周内` / `半年内`), WeChat `publish_time` (`day` / `week` / `half_year`), Zhihu `time_interval`, Bilibili `pubtime_begin_s` / `pubtime_end_s` (compute with Python for Beijing time), Weibo has none (filtered locally).

### Step 2: Search (one batch)
Quote and run one call per platform per keyword, then in one `bash` call:
```bash
mkdir -p outputs/cn-content && python3 <skill-dir>/scripts/cn_content.py posts <run1.json> [<run2.json> ...] --since YYYY-MM-DD --until YYYY-MM-DD -o outputs/cn-content/posts.json
```
It prints calls, spend, failures, per-call counts, in-window posts by platform and the top posts per platform with their ids (≤ 2 KB).

### Step 3: Read the comments on the strongest items (optional, one batch)
If budget remains, pull comments for the top 2 Xiaohongshu notes (`note_id`) and top 2 Bilibili videos (`bv_id`) by the ids the digest printed, then re-run `cn_content.py posts` over all files. Skip WeChat comments (they came back empty).

### Step 4: Cluster into themes and deliver
Write `outputs/cn-content/themes.json` — 4–10 themes in the user's language, most specific first, each `{"theme": "<plain name>", "patterns": ["<regex>", ...]}` matched case-insensitively against `title | text`. Then:
```bash
python3 <skill-dir>/scripts/cn_content.py report outputs/cn-content/posts.json outputs/cn-content/themes.json --title "<topic>, <window>" -o outputs/cn-content/spec.json \
 && python3 <skill-dir>/references/build_xlsx.py outputs/cn-content/spec.json outputs/<topic-slug>-cn-content_<date>.xlsx
```
If **Other** holds most of the on-topic posts, adjust the patterns once and re-run; do not loop. The workbook has `Themes` (formula counts in total and per platform, 3 example links), `Posts`, `Creators` (accounts ranked within each platform, with official/verified flags), `Comments` (if pulled) and `Summary` (window, calls, failed calls, spend, what engagement means on each platform).

By default, publish a Setall Doc in the user's language with `publish_doc()`. Summarize the conversation. Use only `cn_content.py report` for a table of themes, per-platform counts and example links. Note coverage gaps and suggest specific content angles to test. Pass `outputs/<topic-slug>-cn-content_<date>.xlsx` in `attachments` for download from the Doc or a shared link. Do not also call `send_file()` in chat by default. Use `send_file()` only for “no doc”, “file only”, an explicit request for the file in chat, or if `publish_doc()` fails, is unavailable, or returns `requesterCannotOpenTeamDoc: true`.

### Step 5: Offer the weekly topic pulse
After delivering, offer once to repeat it weekly. On a yes, call `schedule_task()` with:
- **title**: short, e.g. "露营 weekly pulse on Chinese platforms".
- **schedule**: `kind: "weekly"`, `time: "HH:MM"`, `weekdays: [<one day>]`; offer a sensible time (e.g. Monday 09:00) if none was given.
- **contextMode**: `"task"`, so each run starts clean with its own task memory and recent run outcomes.
- **aisaBudgetUsd**: state this run's actual AIsa spend and suggest a concrete per-run cap with a small buffer, then pass `aisaBudgetUsd` so scheduled runs are pre-approved within that cap.
- **instruction** (self-contained, ≤ 2000 characters): exact keyword(s), platforms, window = the 7 days before the run, spend cap per run, whether to pull comments, deliverables (chat summary, Setall Doc with the workbook attached) with any explicit opt-outs, and "if nothing new clears the window, say so in one line and skip the Doc and workbook; compare theme counts with last week's run only when the task memory has them".
Check `list_scheduled_tasks()` first to avoid duplicates. On WhatsApp, a scheduled result sent more than 24 hours after the member's last message may wait until they write again — say so when offering.

## Chat Reply Format

Short and phone-readable, in the **user's language**. Leave details in the Doc and workbook. Mention only delivered items.
- **Line 1**: Setall Doc link `[Title](url)` using the returned URL, a note that the downloadable `.xlsx` is attached in the Doc (filename if useful), verdict from `most posts:`, window, platforms, posts reviewed, comments read, actual AIsa spend, and anything **Not checked** or failed.
- **3–5 theme bullets** in the report's order: theme — post count (per-platform split) + the strongest example (short title + link; WeChat with its reads).
- **Who's publishing**: 1 line naming the leading official/media accounts from the report, if any.
- **What to do with it**: 2–3 concrete moves tied to themes (a content angle, a platform to prioritize, a question to answer, an account worth pitching).
- **Final line**: the offer to make it a weekly pulse (Step 5), unless one already exists.
