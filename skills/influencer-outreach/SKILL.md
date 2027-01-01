---
name: influencer-outreach
description: Find influencers, KOLs, creators, YouTubers, TikTok Shop affiliates, 达人, 博主, 网红, 创作者, influenciadores, criadores de conteúdo, creadores de contenido or Content-Ersteller. Use for YouTube creator discovery and contact email lookup, TikTok and Instagram screening, Setall Doc and Excel shortlists, rate evaluation and outreach drafts.
allowed-tools: aisa_quote aisa_run aisa_get_schema aisa_search bash write_file read_file publish_doc send_file
---

# Influencer Discovery & Outreach

Find, vet, and shortlist creators with verified AIsa data — zero external OAuth required to run discovery and produce deliverables. Optionally draft personalized outreach emails if the team has Gmail connected.

Read `references/aisa-tools.md` for pinned AIsa tool names and exact argument shapes, `references/practice-tips.md` for practitioner screening and pricing heuristics, and `references/build_xlsx.py` for the Excel builder script.

## Budget & Scope

- **Hard user caps**: Treat any user-stated creator count, follower/view filter, USD spend limit, or exclusion (e.g. "no outreach drafts") as a hard ceiling—never exceed the cap or run excluded steps.
- **Delivery.** By default, build the Excel workbook on disk regardless of item count. Publish a Setall Doc with `publish_doc()`, passing the workbook path in `attachments`. Do not also call `send_file()` in chat by default. Use `send_file()` only for “no doc”, “file only”, an explicit request for the file in chat, or if `publish_doc()` fails, is unavailable, or returns `requesterCannotOpenTeamDoc: true`. “Chat only” skips both. “No file” skips building and attaching data files but keeps the Doc unless excluded. For “no doc”, “file only” or “Excel only”, skip the Doc and send the workbook in chat unless excluded.
- **Defaults when unspecified**: `10` vetted creators, max `$0.50` total AIsa spend.
- **Upfront estimate & consolidated approval**: Estimate total AIsa spend (discovery + shortlisted vetting/email lookup) before calling `aisa_run()`; if projected spend exceeds the user's cap, stop and ask or trim enrichment to stay strictly under budget. Combine discovery into **one** `aisa_quote()` → `aisa_run()` batch (`limit <= 2×` target count, max `20`), and combine all shortlisted enrichment/email calls (capped at target count) into **at most one** `aisa_quote()` → `aisa_run()` batch (up to 20 calls)—never split into repeated small approvals.
- **Minimal calls**: Prefer the fewest calls that answer the request; don't re-search or re-fetch what you already have.
- **Stop & deliver**: Once the budget or target-count cap is reached, stop collecting immediately, deliver with collected data, and mark unchecked rows/emails as **Unverified** (`Discovery Candidates (Unvetted)`).

## Core Rules

1. **Start YouTube sourcing in the creator database.** Pre-filter with `post_waveinflu_ai_search`, then check missing or unverified emails on the shortlist with `post_waveinflu_email_lookup` or `influencersclub.creators-enrich-profile`. YouTube hides emails behind a click-to-reveal button. Never use raw YouTube search scraping for bulk discovery.
   - Quote the exact arguments with `aisa_quote()` before `aisa_run()` in the same turn (<= 20 calls per batch). Skip `aisa_search()` for pinned tools unless a named tool or its arguments are rejected.
   - Never fan out parallel subagents to write ad-hoc parsing scripts or hit the same endpoint concurrently. Use one shared pipeline for consistent dates and deduplication and to avoid rate limits and wasted tokens.
2. **Zero fabricated metrics, vetting claims, or emails.**
   - Every numeric claim (followers, average views, engagement rate, GMV) must include its **source platform/tool** and **collection date**.
   - Never copy a platform's self-reported database total as verified cross-source coverage.
   - **Never label discovery-only rows as "vetted".** Mark them **Discovery Candidates (Unvetted)**. Track **Content Language Match**, **30-Day Activity Status**, and **Email Verification Level** separately.
   - Keep the raw API `region` field verbatim, and flag when a creator's content language differs from the target market language so buyers can verify actual audience fit.
   - Keep cross-platform addresses in **Public Email** with the label `Found in creator database (across_platform, unverified)`. Count them separately from verified emails.
   - Count only `Verified in creator database (bio_email)`, `Verified in creator database (valid)` and `Independently verified on external site` as verified. Use the last label only after checking the same address on that site. Leave the address blank for `Not public` (`missing` or `not_found`) and `Unverified` (discovery only, failed or unchecked). Never guess addresses.
3. **Never send outreach without explicit approval.** Only if the user wants outreach (never when excluded) and Gmail is connected, draft personalized emails and request confirmation before sending.
4. **Keep raw data out of context & script the spreadsheet.**
   - Run `python3 <skill-dir>/scripts/creators.py parse` on the saved files in `bash` to normalize profiles, filter, parse multilingual relative and ISO dates, and merge matching channel IDs, handles and URLs. Read only the compact digest (<= 2 KB). Never load raw results into chat with `read_file()`, `cat` or stdout dumps.
   - Generate `.xlsx` with Python (`openpyxl`) directly from the on-disk result files using `references/build_xlsx.py` — **never write Excel rows cell-by-cell in model output** (pass only your short per-handle judgment notes such as tier, fit reason, and flags into the script).
   - Merge `bash` work into as few calls as possible (e.g. filter/extract together; merge enrichment, generate `.xlsx`, and verify sheets/row counts/formulas together).

## Workflow

### Step 1: Confirm Brief (or proceed with stated defaults)
Extract from the user's request (respecting user caps or defaults above):
- **Platform(s)**: TikTok, Instagram, YouTube (or TikTok Shop e-commerce)
- **Market / Country & Language** (e.g. Japan / `JP`, Brazil / `BR`, US / `US`)
- **Niche / Product**, **target count** (default `10`, hard ceiling if specified), and **budget / exclusions**
- **Size / Quality criteria**: follow user follower/view bounds strictly; otherwise apply the optional practitioner benchmarks in `references/practice-tips.md` (labeled as defaults, never silently overridden).

If the request already names niche, platform, and market, start discovery immediately without unnecessary back-and-forth.

### Step 2: Discover Candidates (Cheap & Direct First)
Pick the pinned discovery tool from `references/aisa-tools.md` matching the brief and run **one** quoted batch:
- **YouTube, or regional TikTok / Instagram**. Run `post_waveinflu_ai_search` and set `platform` to match the brief (`"youtube"`, `"tiktok"`, or `"instagram"`). Apply the brief's `filters.regions`, `filters.languages`, `filters.minFollowers`, `filters.maxFollowers` and `filters.minPlayCount`. Use `filters.creatorTypes: ["solo_creator"]` to exclude brands, vendors and agencies when seeking individuals. Screen the returned `biography`, `email`, `averagePlayCount`, `medianPlayCount`, `averageEngagementRate` and `faceVisibility` before spending more.
- **US / UK cross-source discovery or Chinese platforms (`douyin`, `xiaohongshu`, `bilibili`)**: `task_creators.search` (`creator_countries` only accepts `["US"]` or `["GB"]`; omit for other regions).
- **TikTok Shop e-commerce GMV creators**: `post_fastmoss_apis_v1_fastmoss_creator_rank_topecommerce`.
- **Seed-to-similar expansion** (when given 1–3 benchmark creators): `influencersclub.creators-similar` or `post_waveinflu_similar_creators`.

Preview discovery with `scripts/creators.py parse` and the brief's filters. On later rounds, add `--exclude-file drafts/creators-seen.json` to skip previous results without recording this round yet. Shortlist up to the target count.

### Step 3: Vet Quality & Cross-Verify Contact Emails
For the top shortlisted candidates only (up to target count and within remaining budget), batch needed paid lookups into **one** `aisa_quote()` → `aisa_run()` call:
1. Check recency (active within 30 days), average views vs. follower count, content relevance, and red flags (pure AI-voice/slideshow farms, bot comments, or direct competitor founders — flag competitors as `"Exclude — competitor"`).
2. Enrich only shortlisted candidates using:
   - For missing emails or verification, batch `post_waveinflu_email_lookup` (~`$0.002`/creator) with profile URLs. For deeper checks use `influencersclub.creators-enrich-profile` with the matching `platform` and `email_required: "preferred"` or `"must_have"`. For YouTube, use a full `/channel/UC...` or `/@handle` URL for lookup and a full URL or `@handle` for enrichment (never a bare channel ID).
   - `crawl4ai.tiktok-user-profile` (~`$0.0006`/creator) or `influencersclub.creators-enrich-raw` (~`$0.018`/creator) when profile metrics need confirmation.
   - Reserve `crawl4ai.youtube-*` and `web_fetch` for shortlisted creators only when the user explicitly requests per-video or per-comment audits or independent website checks. For a requested website check, prefer batched `web.markdown` to keep large pages on disk.
3. Parse discovery and enrichment files together with the same filters. Use `--state-file drafts/creators-seen.json` once per completed round of the same brief to exclude previous creators and record the kept profiles. Use a fresh file for unrelated briefs. See `references/aisa-tools.md` for the commands.

### Step 4: Deliver Decision-Ready Assets
Produce deliverables in the user's language:
1. **Editable Excel Shortlist (`.xlsx`)** built directly from the on-disk AIsa result files via Python (`openpyxl`) using `python3 <skill-dir>/references/build_xlsx.py <spec.json|-> outputs/influencer-shortlist.xlsx` (merge only your short per-handle tier/fit/flags notes in Python; never write full rows cell-by-cell in model output), then verify sheet names/row counts/formulas in the same `bash` call. Pass a formula only as `{"formula": "=COUNTA(...)"}`; every other value is written as plain text, so source text starting with `=`/`+`/`-`/`@` never runs.
   - **Sheet 1 (`Shortlist`)**: Priority Tier (`High` / `Medium` / `Watch` / `Exclude`), Handle, Display Name, Platform, Profile URL, Region, Content Language, Followers, Avg Views (real value only; blank if unavailable), Engagement Rate (formula when likes+comments+views exist), 30-Day Activity Evidence, Public Email (verified or cross-platform addresses), Email Verification Level, Fit Reason (specific to recent content), Red Flags / Notes, Source & Collection Date, Outreach Status (`Pending`).
   - **Sheet 2 (`Summary`)**: Formula-driven counts by stage (`Discovery Candidates` vs `Vetted Shortlist` — never count unvetted discovery rows as vetted), Tier, Email Verification Level, and Language Match + total AIsa cost spent + exact screening rules applied.
2. **Publish a Setall Doc with `publish_doc()` by default.** Summarize the shortlist. Use only the script output for a table of picks, fit evidence and email status. Separate vetted from unvetted creators, flag gaps and recommend whom to check next. Pass `outputs/influencer-shortlist.xlsx` in `attachments` for download from the Doc or a shared link. Do not also call `send_file()` in chat by default. Use `send_file()` only for “no doc”, “file only”, an explicit request for the file in chat, or if `publish_doc()` fails, is unavailable, or returns `requesterCannotOpenTeamDoc: true`.

## Chat Reply Format

Mention only delivered items. Keep the final chat message short and phone-readable, in the **user's language**. Put full metrics, fit notes, and screening tables in Excel/Doc—never paste long write-ups into chat:
- **Line 1**: Setall Doc link `[Title](url)` using the returned URL, a note that the downloadable `.xlsx` is attached in the Doc (filename if useful), creator count (vetted vs. unvetted), verified email count, and actual AIsa spend.
- **3–5 one-line bullets**: Top picks (handle + 1-line fit) plus key exclusions/risks or **Unverified** items.
- **Final line**: One natural next step (e.g. asking which creators to draft outreach for—omit if excluded—or offering CPM rate evaluation via `references/practice-tips.md`).
