---
name: competitor-site-intel
description: Size up 1–3 websites with built-in AIsa traffic and SEO data — monthly visits, search traffic and its trend, authority and backlinks, top organic keywords — then deliver a Setall Doc with a comparison and 3 concrete moves, plus an Excel workbook. Use when asked to "analyze xxx.com", check a site's traffic, where its visitors come from, backlinks or top keywords, or "compare my site with competitor A and B".
allowed-tools: aisa_quote aisa_run aisa_get_schema aisa_search bash write_file read_file publish_doc send_file
---

# Competitor Site Intel

Compare up to 3 websites on traffic, search visibility, authority and keywords — no Similarweb, Semrush or Ahrefs account required. Built-in AIsa tools return the estimates; a script builds the workbook.

Read `references/aisa-tools.md` for pinned AIsa tool names, exact argument shapes and prices, and use `scripts/build_report.py` to build the workbook.

## Budget & Scope

- **Hard user caps**: Treat any user-stated domain count, market, metric list or USD spend limit as a hard ceiling.
- **Delivery.** By default, build the Excel workbook on disk regardless of item count. Publish a Setall Doc with `publish_doc()`, passing the workbook path in `attachments`. Do not also call `send_file()` in chat by default. Use `send_file()` only for “no doc”, “file only”, an explicit request for the file in chat, or if `publish_doc()` fails, is unavailable, or returns `requesterCannotOpenTeamDoc: true`. “Chat only” skips both. “No file” skips building and attaching data files but keeps the Doc unless excluded. For “no doc”, “file only” or “Excel only”, skip the Doc and send the workbook in chat unless excluded.
- **Defaults when unspecified**: `1–3` domains (hard max `5`), US search market, max `$0.50` total AIsa spend. The default 4-call bundle costs about `$0.065` per domain (about `$0.20` for 3 domains).
- **One batch, one approval**: Build every domain's default calls into **one** `aisa_quote()` → `aisa_run()` batch. Tell the user the quoted total before running. If the quote exceeds the cap, drop the keyword lists first, then the least important domain, and say what was cut — never split into repeated small approvals.
- **Unchecked channels**: Total all-channel visits, non-search channel mix, and top-country breakdowns are not included in the default bundle. Mark them **Unverified (not available)** rather than inventing estimates.
- **Stop & deliver**: When the cap is reached, stop collecting and deliver what you have; mark anything unchecked as **Unverified**.

## Core Rules

1. **Skip `aisa_search()` for pinned tools.** Call `aisa_quote()` then `aisa_run()` directly with the exact names and shapes in `references/aisa-tools.md`. Use `aisa_get_schema()` or `aisa_search()` only after `invalid_arguments` or tool-not-found.
2. **Estimates, not facts — and say whose.**
   - Every number is a third-party estimate. Name the source next to it (Semrush search figures are for one country; DataForSEO authority is 0–1000).
   - Never mix figures from different sources or markets to invent a channel share or all-channel total.
   - Use only returned fields. Never invent visits, countries, channel shares, rankings or backlink counts. Missing or failed data is **Unverified**, not zero.
   - Search history rows carry no dates: say "latest" and "N months earlier", never month names. When two estimates for one site disagree more than 2× (the script flags it), report both and mark that metric **Unverified**.
   - A 0 in `US keywords with ads` means Semrush saw no ads in that market, not that the company never advertises.
   - Claim only what the returned rows show about the sites you checked. "These 3 sites run no search ads" is supported; "nobody bids on this keyword" or "the ad slots are empty" is not, because no keyword-level ad data was pulled.
3. **Keep raw data out of context & script the workbook.**
   - `aisa_run()` saves large results to a file and returns its path. Never read that file into chat. Run `python3 <skill-dir>/scripts/build_report.py <spec.json|-> outputs/<name>.xlsx` with spec `{"own": "<user's domain or omit>", "calls": <exact calls passed to aisa_run>, "result": "<saved path>", "collected": "YYYY-MM-DD", "notes": ["<Unverified / caveat lines>"]}`. If the result came back inline, first `write_file` it as JSON and pass that path.
   - If the workbook is excluded, use the script’s `collect()` and digest calculations without writing a workbook. The script prints a compact digest (per-domain size, search trend, authority, top ranking page, shared keywords, spend). Base the verdict on that digest only. Never write workbook rows cell by cell in model output.

## Workflow

### Step 1: Parse Targets
- Domains (bare hostnames), which one is the user's own site (if any), search market (`us` default; Semrush `database` code), and budget.
- More than 3 domains without a raised cap: ask which 3, or quote and confirm.

### Step 2: Collect (one batch)
Per domain, in one `aisa_quote()` → `aisa_run()` batch:
1. Search channel split: `get_semrush_domain_overview`.
2. Search trend: `get_semrush_domain_rank_history`.
3. Authority & backlinks: `post_dataforseo_backlinks_summary_live`.
4. Top organic keywords: `get_semrush_domain_organic_keywords`.

### Step 3: Build & Read the Digest
Run `scripts/build_report.py` once on the saved result. In the same `bash` call, confirm sheet names and row counts. The workbook has `Overview`, `Channels`, `Search Trend`, `Keywords`, `Backlinks` and `Notes` sheets.

### Step 4: Compare & Recommend
From the digest only, decide in plain words:
- **Who is bigger and growing**: visits, search traffic now vs 6 / 12 months earlier.
- **Where visitors come from**: how much rides on search, whether anyone buys search ads, which single page pulls most of the keywords.
- **Authority gap**: referring domains and authority rank side by side.
- **Keyword overlap**: keywords two or more sites rank for, and who holds the higher position.
- **3 concrete moves** for the user's site (or for a newcomer if no own site): each names the page, keyword or link gap it comes from.

### Step 5: Deliver
By default, publish a Setall Doc in the user's language with `publish_doc()`. Lead with the verdict. Use only the digest for a site comparison table with sources. Flag estimates, disagreements and unchecked metrics, then give the 3 moves from Step 4. Pass `outputs/<domains>_<YYYY-MM-DD>.xlsx` in `attachments` for download from the Doc or a shared link. Do not also call `send_file()` in chat by default. Use `send_file()` only for “no doc”, “file only”, an explicit request for the file in chat, or if `publish_doc()` fails, is unavailable, or returns `requesterCannotOpenTeamDoc: true`.

## Chat Reply Format

Short and phone-readable, in the **user's language**. Leave details in the Doc and workbook. Mention only delivered items.
- **Line 1**: Setall Doc link `[Title](url)` using the returned URL, a note that the downloadable `.xlsx` is attached in the Doc (filename if useful), the verdict in one sentence (who leads, on what) + actual AIsa spend.
- **3 one-line bullets**: the 3 moves, each tied to a number from the digest.
- **1 caveat line**: what is an estimate or **Unverified** (e.g. channel mix not bought, estimates disagree).
- **Final line**: One next step, by skill slug when it fits: `keyword-niche-research` to size the keyword gaps, `ai-visibility-check` to see how AI assistants describe these brands, or a monthly re-check via `schedule_task()` (when scheduling, tell the user this run's AIsa cost and suggest a per-run cap such as `$0.50` for 1–3 domains, then pass `aisaBudgetUsd` so batch lookups run automatically).
