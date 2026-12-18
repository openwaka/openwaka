---
name: ad-library-spy
description: Audit competitors' active ads across Meta (Facebook/Instagram), TikTok, and Google Ads Transparency using built-in AIsa ad-library data, dissect hooks, formats, offers, and landing pages, and deliver a structured Waka Doc teardown plus Excel tracker. Use when asked to spy on competitor ads, analyze ad creatives, benchmark ad hooks, or monitor rivals' paid campaigns.
allowed-tools: aisa_quote aisa_run aisa_get_schema aisa_search bash write_file read_file publish_doc send_file
---

# Competitor Ad Library Teardown

Inspect what ads competitors are actively running on Meta, TikTok, and Google Ads Transparency — zero ad-account OAuth required. Built-in AIsa data pulls live ad creatives, hooks, run signals, and landing pages.

Read `references/aisa-tools.md` for pinned AIsa tool names and exact argument shapes, `scripts/ads.py` to normalize saved AIsa results and generate the workbook spec in one step, and `references/build_xlsx.py` to build the `.xlsx`.

## Budget & Scope

- **Hard user caps**: Treat any user-stated brand count, ad count, platform list, or USD spend limit as a hard ceiling. Skip a deliverable **only** if the user explicitly excludes it (e.g. "chat only", "no file", "no doc") — otherwise both the Excel tracker (`send_file`) and Waka Doc (`publish_doc`) are **default required deliverables**, even for short or casual questions.
- **Defaults when unspecified**: `1–3` brands (hard max `5`), `10–20` ads per brand, Meta + TikTok, max `$0.50` total AIsa spend.
- **Upfront estimate & single-batch approval**: Estimate total AIsa spend upfront before calling `aisa_run()`; if projected spend exceeds the user's cap, stop and ask first. Merge all independent brand/platform pulls into **one** `aisa_quote()` → `aisa_run()` batch (up to 20 calls) so the user approves once—never split per brand or platform. Run optional landing-page checks (`web.markdown`) in one follow-up batch only if remaining budget allows.
- **Minimal calls & stop on budget**: Prefer the fewest calls that answer the request; don't re-search or re-fetch what you already have. If the budget cap is reached, stop collecting, deliver with collected data, and mark unchecked items as **Unverified**.

## Core Rules

1. **Skip `aisa_search()` for pinned tools.** Call `aisa_quote()` then `aisa_run()` directly using the exact tool names and parameter shapes in `references/aisa-tools.md`. Call `aisa_get_schema()` or `aisa_search()` only if a pinned call returns `invalid_arguments` or is unavailable.
2. **Strict evidence & provenance.**
   - Every ad claim (copy, CTA, start date, platform, creative format, landing URL) must trace directly to a returned AIsa record with **source tool + collection date**.
   - Never fabricate spend figures, ROAS, or CTR — public ad libraries show active creatives, run dates, formats, and landing pages, not private performance metrics. **Longevity (days active) is only a "worth testing / sustained delivery" signal — never claim a creative is "proven effective" or a "conversion winner" without spend/conversion evidence.**
   - Separate verifiable statistics cleanly (e.g. count landing-page PDP links separately from exact body-copy mentions such as colorway or discount phrases — never extrapolate a partial pattern to 100% of ads).
   - If a brand returns zero active ads on a platform, state `"No active ads returned on <platform> as of <date>"` rather than guessing.
3. **Keep raw data out of context & script the spreadsheet.**
   - If `aisa_run()` returns a file path and summary, **do not read the full file into chat/context** (never open it with `read_file()`, `cat`, or raw JSON stdout dumps). Run `scripts/ads.py parse` directly on the saved file(s) to normalize ads, compute format/CTA/landing-URL/date stats, print a compact digest (`<= 2 KB`), and emit the `build_xlsx.py` spec JSON in one step.
   - `web_fetch` returns full page content inline into context; prefer `web.markdown` inside the optional follow-up `aisa_run()` batch when budget allows (so large pages stay on disk and Python extracts offers/pricing/CTAs). If budget requires `web_fetch`, use `format: "text"` and never re-echo full page text.
   - Generate `.xlsx` with `scripts/ads.py` + `references/build_xlsx.py` directly from the on-disk result files — **never write Excel rows cell-by-cell in model output**, and **never skip building/sending the workbook or merely offer to create it later**.
   - Merge `bash` work into as few calls as possible (e.g. run `ads.py parse`, `build_xlsx.py`, and verify sheets/row counts/formulas in one `bash` call).

## Workflow

### Step 1: Parse Competitor Targets
Extract from the request (respecting user caps or defaults above):
- **Competitor brand names and/or domains** (resolve unknown official domains cheaply via `web.search` first).
- **Platforms**: Meta + TikTok by default, or only the platforms requested (Meta, TikTok, Google Ads Transparency).
- **Market / Country** (e.g. `US`, `BR`, `SG`, `DE`, `GB`).

### Step 2: Pull Live Ads via Pinned AIsa Tools
Combine all independent brand/platform calls into **one** `aisa_quote()` → `aisa_run()` batch:
- **Meta (Facebook / Instagram)**:
  - By competitor domain (most precise): `adyntel.meta-ads-library-advertiser` (`$0.011/call`).
  - By brand/keyword search: `crawl4ai.meta-ads-library-search` (`$0.00165/call`).
  - Optional advertiser & creative intelligence: `upspring.advertisers.search` (`$0.005/call`) → `upspring.ads.detail` (hook, offer, landing-page alignment check) or `upspring.ads.similar`.
- **TikTok Ad Library**: `tiktok.ad-library.ads.search` (`$0.042/call`).
- **Google Ads Transparency**: `serpapi.google-ads-transparency` (`$0.015/call`).

Then run, in one `bash` call on the saved AIsa result file(s), to print a compact digest AND generate `outputs/ad-library-teardown.xlsx`:
```bash
mkdir -p outputs && python3 <skill-dir>/scripts/ads.py parse <run1.json> [<run2.json> ...] -o outputs/ads-spec.json \
 && python3 <skill-dir>/references/build_xlsx.py outputs/ads-spec.json outputs/ad-library-teardown.xlsx
```
Never read the raw AIsa JSON file into chat. Pass `--brand "<name>"` if a source omits the brand name, or `--limit <N>` if the user stated a per-brand ad cap.

### Step 3: Inspect Top Landing Pages & Synthesize Patterns
If budget remains, optionally inspect top repeated/longest-running landing URLs per brand via `web.markdown` (`$0.014/call`, preferred so large pages stay on disk and Python extracts offers/pricing/CTAs) or `web_fetch` (`format: "text"`) to verify message-to-page alignment (offer, pricing, social proof, CTA).

Analyze across brands:
- **Recurring hook patterns** (pain point, founder story, UGC demo, comparison, discount/bundle).
- **Creative format mix** (static image vs. short-form video/UGC vs. carousel) and **longest-running creatives** (worth prioritizing in creative tests, though longevity alone does not prove conversion without spend/impressions data).
- **Offer & funnel structure** (free trial, discount %, quiz funnel, direct PDP, lead form).
- **Actionable white space**: 3 concrete creative angles the user's team can test next week.

### Step 4: Deliver Decision-Ready Teardown (Required by Default)
Always produce and deliver **both** outputs in the user's language (unless the user explicitly excluded one — never merely offer to make them later):
1. **Structured Excel Tracker (`outputs/ad-library-teardown.xlsx` via `send_file()`)**:
   - Already built in Step 2 via `scripts/ads.py parse` + `references/build_xlsx.py` with **Sheet 1 (`Ads`)** (Brand, Platform, Status, Start Date / Run Window, Format, Headline / Hook, Primary Copy, CTA, Landing Page URL, Creative Link / ID, Source Tool, Collection Date) and **Sheet 2 (`Brand Summary`)** (formula-driven counts, reported active total, platforms, format breakdown, date window, and AIsa spend).
   - Always call `send_file("outputs/ad-library-teardown.xlsx")` to deliver the workbook in chat.
2. **Executive Waka Doc (`publish_doc()`)**:
   - Lead with a 5-line executive takeaway (what rivals are betting on + top 3 angles to test).
   - One dedicated section per competitor brand: active platforms, format mix, top hooks (verbatim quotes), offers, landing-page notes, and source/date stamp.
   - Cross-brand comparison table + concrete test matrix (Hook, Format, Offer, Target Audience).
   - Pass `outputs/ad-library-teardown.xlsx` in `publish_doc()`'s `attachments` parameter so readers of the Doc page can download it directly.

## Chat Reply Format

Keep the final chat message strictly **under 140 words** (5–7 short lines total; keep each bullet to one crisp sentence of ~12–18 words), in the **user's language**. Put all detailed copy, tables, and brand-by-brand notes in the Waka Doc and Excel file—never paste long paragraphs into chat:
- **Line 1**: What was delivered — Excel filename, Waka Doc link, brand/ad counts, and actual AIsa spend (note any **Unverified** platforms/pages).
- **3–5 one-line bullets**: Key findings + the **3 concrete creative angles to test next week** (one line each).
- **Final line**: One natural next step (e.g. offering weekly Monday monitoring via `schedule_task()` — when scheduling, state this run's AIsa cost, suggest a per-run cap with a small buffer, and pass `aisaBudgetUsd`).
