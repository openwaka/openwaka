---
name: keyword-niche-research
description: Decide whether a keyword, niche, or small-tool site idea is worth building using built-in AIsa Google keyword data (search volume, CPC, keyword difficulty, trend), live Google top-10 results, and ranking-domain authority, then deliver a Setall Doc with the verdict and an Excel keyword and competitor sheet. Use when asked "is this keyword/niche worth it", "这个词/方向值不值得做", "find keywords and competitors for an AI tool site about X", "compare search interest for A vs B", or for long-tail angles such as "xx generator / maker / converter" keywords.
allowed-tools: aisa_quote aisa_run aisa_get_schema aisa_search bash write_file read_file publish_doc send_file
---

# Keyword & Niche Research

Answer "is this worth building?" with real Google demand and real competition: volume, cost per click, difficulty and trend for the seed and its long-tail ideas, then who holds the top 10 for the best few and how strong they are.

Read `references/aisa-tools.md` for pinned AIsa tool names and exact argument shapes. `references/keyword_report.py` digests saved results and builds the workbook (it uses `references/build_xlsx.py`).

## Budget & Scope

- **Hard user caps**: Any user-stated spend limit, keyword count, market, or exclusion (e.g. "no competitor check") is a hard ceiling.
- **Delivery.** By default, build the Excel workbook on disk regardless of item count. Publish a Setall Doc with `publish_doc()`, passing the workbook path in `attachments`. Do not also call `send_file()` in chat by default. Use `send_file()` only for “no doc”, “file only”, an explicit request for the file in chat, or if `publish_doc()` fails, is unavailable, or returns `requesterCannotOpenTeamDoc: true`. “Chat only” skips both. “No file” skips building and attaching data files but keeps the Doc unless excluded. For “no doc”, “file only” or “Excel only”, skip the Doc and send the workbook in chat unless excluded.
- **Defaults when unspecified**: market United States / English; 1 main seed (up to 5 seeds or comparison terms); 50 long-tail ideas; top 10 checked for at most 3 keywords, always including the user's main seed; max `$0.50` AIsa spend.
- **Budget on quotes**: Quotes for these tools are conservative (the default plan quotes about $0.43; the verified run was charged $0.06). Keep the sum of quotes within the cap; report the actual charge from `costUsd` / `spentMicros`. The default limit is $0.30 per turn. Follow the quote’s `needsConfirmation` and state the amount before approval.
- **One batch per stage**: demand (one `aisa_quote()` → `aisa_run()`), top-10 results (one), authority (one). Never split a stage into repeated small approvals, never re-fetch data already on disk.
- **Stop & deliver**: When the cap would be exceeded, skip the remaining stage, deliver with what you have, and mark the unchecked part **Unverified** (e.g. "Top 10 not checked — budget").

## Core Rules

1. **Skip `aisa_search()` for pinned tools.** Call `aisa_quote()` then `aisa_run()` with the exact names and shapes in `references/aisa-tools.md`. Use `aisa_get_schema()` / `aisa_search()` only after `invalid_arguments` or an unavailable tool.
2. **Only returned numbers.** Every volume, CPC, difficulty, trend, position and authority value comes from a saved result. Never estimate traffic, revenue, or rankings that were not returned. A keyword with no data stays blank, not zero. Trend-explore values are relative interest (0–100), never searches.
3. **Name things for what they are.** Monthly searches are Google's monthly average for the market; difficulty is DataForSEO's 0–100 score; authority is DataForSEO's backlink rank (0–100), not Moz DA or Ahrefs DR. Top-10 results are a snapshot on the collection date.
4. **Flag branded keywords.** Keywords containing a product, company or competitor name ("canva ai headshot generator") are **Branded**: list them, never pick them as angles. A huge branded spike with a near −100% yearly change is a launch spike, say so.
5. **Keep raw data out of context.** Never `cat` / `read_file` saved results. Run `python3 <skill-dir>/references/keyword_report.py digest <files…>` (≤ ~3 KB) and `… domains <serp-file>` in `bash`. If a result came back inline (no path), save it verbatim with `write_file` to `drafts/aisa/<name>.json` first. Build the workbook with the script; never write rows in model output.

## Workflow

### Step 1: Pin the question
Extract seeds (1–5), market (`location_code` + `language_code`), whether it is a **niche check** (one seed → ideas) or a **comparison** (A vs B → overview + trends only, ideas only if asked), and any caps.

### Step 2: Demand (one batch)
- `post_dataforseo_labs_google_keyword_overview_live` for all seeds / comparison terms in one call.
- `post_dataforseo_labs_google_keyword_suggestions_live` for the main seed (`limit` 50, `include_seed_keyword: true`, ordered by volume). Prefer a short seed ("headshot generator") so "free …", "best …", "… for linkedin" variants appear.
- `post_dataforseo_keywords_trends_explore_live` for up to 5 terms, `past_12_months`.

Run `digest` on the saved file(s). Shortlist **the keyword the user named plus up to 2 non-branded long-tail keywords** (3 at most): the user's own seed is always checked, even if its numbers look weak, because that is the question asked; pick the others for meaningful volume, lowest difficulty, transactional or commercial intent, and the best yearly trend. Note any cooling (yearly change below −30%) or rising terms.

### Step 3: Competition (one batch, then one authority call)
- `post_dataforseo_serp_google_organic_live` for each shortlisted keyword (`depth` 10), all in one batch.
- `keyword_report.py domains <serp-file>` → `post_dataforseo_backlinks_bulk_ranks_live` with every domain in one call (`rank_scale: "one_hundred"`).
- Run `digest` on all files. Read each top 10: how many sites sit under authority 40, whether it is held by small tool sites and listicles or by big platforms (Reddit, YouTube, marketplaces, household brands), and which domains appear in several top-10s (these are who to beat). Note an AI Overview or forum block, since it pushes organic results down.

### Step 4: Decide and deliver
Decide in plain words: **Worth it**, **Worth it as a niche page**, or **Not worth it now**, with one reason from demand, one from competition and one from trend. Rule of thumb, not a formula: several top-10 sites under authority 40 means beatable; a top 10 mostly above 70 means hard; demand falling by half means a smaller prize.

Write a spec and build:
```bash
python3 <skill-dir>/references/keyword_report.py build spec.json outputs/<seed>-keyword-research-<date>.xlsx
```
`spec.json`: `files` (all saved result paths), `market`, `seeds`, `branded` (brand words to flag), `picks` (shortlisted keywords), `verdict` (1–2 sentences), `angles` (2–4 one-liners with the returned numbers), `beat` (2–3 domains with their top-10 appearances and authority), `collection_date`. In the same `bash` call, verify sheet names and row counts.

The workbook has **Summary** (verdict, angles, who to beat, formula-driven counts, per-keyword top-10 authority, trend averages, AIsa spend), **Keywords** (pick flag, type, branded flag, monthly searches, yearly and 3-month change, difficulty, CPC, ads competition, intent, source, date), **SERP** (keyword, position, domain, site name, title, shown URL, authority) and **Competitors** (domain, authority, formula-driven top-10 appearances and best position). All formulas are written by the script; source text starting with `=`/`+`/`-`/`@` is stored as text.

By default, publish a Setall Doc in the user's language with `publish_doc()`. Lead with the verdict. Build a table of demand, trend and competition from the digest only. Flag missing data and recommend which term or page to test next. Pass `outputs/<seed>-keyword-research-<date>.xlsx` in `attachments` for download from the Doc or a shared link. Do not also call `send_file()` in chat by default. Use `send_file()` only for “no doc”, “file only”, an explicit request for the file in chat, or if `publish_doc()` fails, is unavailable, or returns `requesterCannotOpenTeamDoc: true`.

## Chat Reply Format

Short and phone-readable, in the **user's language**. Leave details in the Doc and workbook. Mention only delivered items.
- **Line 1**: Setall Doc link `[Title](url)` using the returned URL, a note that the downloadable `.xlsx` is attached in the Doc (filename if useful), the verdict in one sentence, with the main term's monthly searches and the actual AIsa spend.
- **3–4 one-line bullets**: the best long-tail angles (keyword · searches · difficulty), the top 10's strength (e.g. "5 of 9 sites under authority 40"), the trend, and who to beat.
- **Final line**: one next step (e.g. check another market, or a monthly re-check via `schedule_task()` — when scheduling, state this run's AIsa cost, suggest a per-run cap with a small buffer, and pass `aisaBudgetUsd`).
