---
name: demand-signal-finder
description: Find people on Reddit and X who are asking for, switching away from, or complaining about a problem or a named tool, then score how strong the demand is and what they want — pain points, requested features, alternatives they name, and prices they mention, all with links — using built-in AIsa social data. Use for "find people asking for / complaining about X", "who is looking for an alternative to X", "is there demand for a tool that does Y", "what would people pay for", idea validation after keyword-niche-research, or a weekly feed of new threads asking for X.
allowed-tools: aisa_quote aisa_run aisa_get_schema aisa_search bash write_file read_file publish_doc send_file
---

# Demand Signal Finder

Answer "do real people want this, and what exactly do they want?" from public threads and posts: who is asking for a tool, who is leaving one, what hurts, what they would pay. Every count, quote and link comes from returned posts; the verdict comes from a fixed rule in the script.

Read `references/aisa-tools.md` for pinned AIsa tool names, argument shapes and search caveats. `scripts/signals.py` tags, scores and clusters the saved results and writes the workbook spec; `references/build_xlsx.py` writes the `.xlsx`.

## Budget & Scope

- **Hard user caps**: A stated platform list, time window, subreddit list, thread count or USD cap is a ceiling.
- **Delivery.** By default, build the Excel workbook on disk regardless of item count. Publish a Waka Doc with `publish_doc()`, passing the workbook path in `attachments`. Do not also call `send_file()` in chat by default. Use `send_file()` only for “no doc”, “file only”, an explicit request for the file in chat, or if `publish_doc()` fails, is unavailable, or returns `requesterCannotOpenTeamDoc: true`. “Chat only” skips both. “No file” skips building and attaching data files but keeps the Doc unless excluded. For “no doc”, “file only” or “Excel only”, skip the Doc and send the workbook in chat unless excluded. On scheduled runs, check for new results before running `build_xlsx.py`.
- **Defaults when unspecified**: Reddit over the last `12` months (demand threads are sparse; a week finds almost nothing), X over the last `30` days, max `$0.20` AIsa spend per turn (never above `$0.50` without asking). The platform’s default automatic limit is `$0.30` per turn.
- **One batch per stage**: all searches in **one** `aisa_quote()` → `aisa_run()` batch (≤ 10 calls); then at most **one** comments batch for up to 8 threads. Never split a stage into repeated small approvals, never re-fetch data already on disk.
- **Stop & deliver**: at the cap, stop and deliver what you have; name skipped platforms or threads as **Not checked**.

## Core Rules

1. **Skip `aisa_search()` for pinned tools.** Call `aisa_quote()` then `aisa_run()` directly with the shapes in `references/aisa-tools.md`. Each call entry has only `tool` and `arguments`; never add `call_id` or other keys. Use `aisa_get_schema()` or `aisa_search()` only after `invalid_arguments` or a missing tool.
2. **Always search the exact thing the user named** (product, problem phrase, competitor) in at least one Reddit and one X query, spelled as they wrote it.
3. **Evidence only.** Describe posts only with returned fields (title, text, date, score, comments, link). Never invent sentiment percentages, market sizes, willingness-to-pay figures or "people want" claims beyond what the rows show. A price is evidence only where someone quoted it; say "mentioned $X", never "would pay $X". Keep the whole range and unit exactly as written ("$8–10k", not "$8"). Name what the price is for only if the same sentence says it; otherwise quote the original sentence with its link instead of attaching the price to a product.
4. **Demand is not supply.** "I built a free alternative to X" posts are **Launch** rows: they show competition, not buyers, and the verdict ignores them. Roundup lists ("10 tools that replace…") are **Mention** rows.
5. **Keep raw data out of context.** `aisa_run()` saves large results to a file and returns its path. Never `read_file()` or `cat` it. Run `scripts/signals.py` on the saved files and read only its digest.
6. **The lens is yours, counts and the verdict are the script's.** You write pain, feature and alternative names with regex patterns; `signals.py report` assigns rows, counts mentions and threads, picks example links and prints the verdict. Quote numbers, rankings and the verdict only from its output. "Most mentioned" / "top" only for what its `most mentioned:` line names; a tie names nothing. Conclusions cover only what was queried: "in the Reddit threads and X posts searched", never "the market".
7. **Privacy.** Brands, products and community names are fine. In chat and in any summary, refer to people by what they said, never by username or handle.

## Workflow

### Step 1: Parse the request
- **Subject**: the problem or tool (e.g. "Calendly", "invoicing for freelancers"), plus any competitors the user named.
- **Queries (3–5)**: the exact subject; `"<tool> alternative"` and `"alternative to <tool>"` phrasing; one plain-language need ("best scheduling app booking link"); one pain phrase ("<tool> expensive", "<tool> too complicated"). For a problem with no product, use how a buyer would ask ("looking for a tool to …", "how do you handle …").
- **Topic regex** for `--topic`: product names and the category's core words (`calendly|cal\.com|schedul|booking|appointment`). Rows that don't match are dropped as off-topic.

### Step 2: Search (one batch)
- Reddit: 3–4 `get_reddit_search` calls, `sort: "relevance"`, `timeframe: "year"` (weekly mode: `sort: "new"`, `timeframe: "week"`). Never `sort: "top"` for these searches — it returns the site's most upvoted posts that merely contain the words.
- X: 1–2 `get_twitter_tweet_advanced_search` calls with quoted demand phrases, `lang:en -filter:retweets since:… until:…`, `queryType: "Latest"`.
- Then in one `bash` call:
  ```bash
  mkdir -p outputs/demand && python3 <skill-dir>/scripts/signals.py collect <run1.json> [<run2.json>] --topic '<regex>' --since <reddit-start> --until <today> --x-since <x-start> -o outputs/demand/signals.json
  ```
  It prints spend, per-call counts, empty comment pulls, rows by kind/type, the top asking/switching/complaint threads with links and sample comments (~4 KB).

### Step 3: Read the top threads (one batch, if budget remains)
Pick up to 8 threads from the digest's top demand list — prefer Asking and Switching with the most comments, at least one Complaint thread, and skip Launch threads. Run `get_reddit_post_comments` for each, then re-run `signals.py collect` over all saved files. A thread that returns 0 comments is reported as "comments unavailable", never guessed.

### Step 4: Write the lens, score demand and deliver
Write `outputs/demand/lens.json` from what the digest shows people actually say:
```json
{"pains": [{"name": "Price / subscription cost", "patterns": ["expensive", "\\$\\d", "subscription"]}],
 "features": [{"name": "Take payment at booking", "patterns": ["payment", "deposit"]}],
 "alternatives": [{"name": "Cal.com", "patterns": ["cal\\.com"]}]}
```
3–6 pains, 3–7 features, and the alternatives people name. Leave the subject product itself out of `alternatives` — it is in every row. Then:
```bash
python3 <skill-dir>/scripts/signals.py report outputs/demand/signals.json outputs/demand/lens.json --title "<subject>" -o outputs/demand/spec.json \
 && python3 <skill-dir>/references/build_xlsx.py outputs/demand/spec.json outputs/<subject-slug>-demand-signals_<date>.xlsx
```
If a theme's example link plainly does not fit (a broad pattern pulled noise), tighten that pattern once and re-run; do not loop. The workbook has `Summary` (verdict, rule, windows, counts, spend), `Themes` (pains, features, alternatives with mentions, threads and 3 example links) and `Signals` (every kept row with type, themes, price mentioned and link).

By default, publish a Waka Doc in the user's language with `publish_doc()`. Lead with the script's verdict. Use only `signals.py report` for a table of pains, requests and alternatives with counts and example links. Note sample gaps and suggest what to validate next. Pass `outputs/<subject-slug>-demand-signals_<date>.xlsx` in `attachments` for download from the Doc or a shared link. Do not also call `send_file()` in chat by default. Use `send_file()` only for “no doc”, “file only”, an explicit request for the file in chat, or if `publish_doc()` fails, is unavailable, or returns `requesterCannotOpenTeamDoc: true`.

The verdict rule (in the script and the Summary sheet): **Strong** = 10+ asking/switching threads or posts across 5+ communities (each subreddit counts once, X counts as one), with 2+ in the last 30 days; **Moderate** = 4+ across 2+ communities; otherwise **Weak**. Launch posts and comments are not counted.

### Step 5: Offer the weekly feed
After delivering, offer once to send new matching threads weekly. On a yes, call `schedule_task()` with:
- **title**: short, e.g. "Weekly Calendly-alternative demand feed".
- **schedule**: `kind: "weekly"`, `time: "HH:MM"`, one weekday (offer Monday 09:00 if none given).
- **contextMode**: `"task"`, so each run starts clean with its own task memory and recent run outcomes.
- **aisaBudgetUsd**: state this run's actual AIsa spend and suggest a concrete per-run cap with a small buffer, then pass `aisaBudgetUsd` so scheduled runs are pre-approved within that cap.
- **instruction** (self-contained, ≤ 2000 characters): the exact queries and topic regex, Reddit `sort: "new"`, `timeframe: "week"`, X `since:` = 7 days ago, the lens from this run, spend cap per run, deliverables (chat list of new Asking/Switching threads with links, Waka Doc with the workbook attached) with any explicit opt-outs, and "if no new asking or switching thread appeared, say so in one line and skip the Doc and workbook".
Check `list_scheduled_tasks()` first to avoid duplicates. On WhatsApp, a scheduled result sent more than 24 hours after the member's last message may wait until they write again — say so when offering.

Pairs with `keyword-niche-research`: that checks whether people search for a term on Google; this checks whether they ask for it in their own words. Suggest it when the user is validating an idea and has not checked search demand yet.

## Chat Reply Format

Short and phone-readable, in the **user's language**. Leave details in the Doc and workbook. Mention only delivered items.
- **Line 1**: Waka Doc link `[Title](url)` using the returned URL, a note that the downloadable `.xlsx` is attached in the Doc (filename if useful), `VERDICT:` and its counts (asking/switching threads, communities, last 30 days), windows, actual AIsa spend and anything **Not checked**. For a named tool, run `report` with `--named` and include the `NAMED:` split and any unrelated uses here.
- **3–5 bullets**: the leading pains, the features people ask for, and the alternatives they name, each with its mention count and one example link (thread link, not a username).
- **Prices**: what was mentioned, with link, or "no prices mentioned".
- **What to do with it**: 1–2 concrete moves (the feature or price point to lead with, the threads worth answering).
- **Final line**: the weekly-feed offer (Step 5), unless one already exists.
