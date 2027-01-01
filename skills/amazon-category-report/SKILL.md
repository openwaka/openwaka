---
name: amazon-category-report
description: Research an Amazon category/niche for product selection from a blank keyword and marketplace input using Setall's built-in AIsa MCP tools, save raw run evidence locally, run deterministic Stage-1 category market audit and Stage-2 full merchant decision analysis (unit economics/breakeven, 1-3★ reviews & sample kill criteria, same-window ABA/SIF/CPC & conversion, per-SKU compliance/IP verification, and Reddit/TikTok/YouTube social feedback), and deliver an Amazon category research report in the requester’s language with separate CSV files.
allowed-tools: aisa_search aisa_get_schema aisa_quote aisa_run bash write_file read_file publish_doc send_file
---

## Report language

Use the language of the user's request for the report and CSV descriptions. An explicit request for a particular report language takes priority. Set `--lang zh` for Chinese, `--lang en` for English, and `--lang pt-BR` for Portuguese. For any other language, generate the report with `--lang en` and tell the user in their language that the report is in English. The marketplace and search keyword do not determine the report language.

Pass the selected language on every build, including archive replays. Write any supplied category label and authored social evidence card text in that language. Preserve original product titles, source quotations, identifiers and links.

## Budget & Scope (Consolidated Approvals)

- **Hard user caps**: Establish marketplace, primary keyword, scope (`first-batch` default unless `full` merchant decision report is requested), and any user USD spend or item cap as hard ceilings before calling paid tools. Default AIsa spend cap when unspecified: `$1.50` (`first-batch`) or `$3.00` (`full`).
- **Delivery.** By default, build the CSVs on disk regardless of item count. Publish a Setall Doc with `publish_doc()`, passing the file paths in `attachments`. Do not also call `send_file()` in chat by default. Use `send_file()` only for “no doc”, “file only”, an explicit request for the file in chat, or if `publish_doc()` fails, is unavailable, or returns `requesterCannotOpenTeamDoc: true`. “Chat only” skips both. “No file” skips building and attaching data files but keeps the Doc unless excluded. For “no doc” or “file only”, skip the Doc and send the CSVs in chat unless excluded.
- **Upfront estimate & merged wave approvals**: Estimate total AIsa spend across planned waves before the first paid call; if projected spend exceeds the user's cap, stop and ask first. Pack all independent calls of each wave into **one** `aisa_quote()` → `aisa_run()` batch (up to 20 calls/batch) so the user approves once per wave—**never split independent stages or small sub-batches into separate approval prompts**:
  - **Wave 1**: combine `primary_search` + any `parallel_supplemental_calls` into **one** `aisa_quote()` → `aisa_run()` batch.
  - **Wave 2**: batch all `keepa_identity` calls together; then combine `keepa_reverse_parents` + `sif_identity` (`--max-sif 15` so total `<= 20`) + `variation_probe` into **one** batch; batch `detail_verification` (TOP20 & `>=$40` unknowns only) into **one** call only if budget remains.
  - **Wave 3 (`full` only)**: batch `aisa_get_schema()` (free) once across all unverified Stage-2 tools, then combine all independent Stage-2 calls (`negative_reviews`, `keyword_competition`, `supplier_quotes` search, `social_feedback`) into **one** `aisa_quote()` → `aisa_run()` batch (`<= 20` calls), slicing `calls[]` by stage before `collect_stage.py ingest`.
- **Minimal calls & stop rule**: Prefer the fewest calls that answer the request; don't re-search or re-fetch what you already have, use `format: "text"` with `web_fetch`, and chain `init` / `ingest` / `plan-next` / `verify` / `build` commands in merged `bash` calls where practical. Track actual reported spend across waves and stop on any `unknown` outcome. When the budget cap is reached, stop collecting, build the report with ingested data, and leave uncollected sections marked **Unverified / Uncollected**, in the report language.
- **Keep raw data out of context & script all tables**: If `aisa_run()` returns a file path and summary, **do not read the full file into chat/context** (never open it with `read_file()`, `cat`, or raw JSON stdout dumps). Process that file path directly with Python or `jq` in `bash` to slice `calls[]` by stage, run `scripts/collect_stage.py ingest`, or extract only the minimal fields needed for selection (`<= 2 KB` stdout). Never hand-write Markdown report tables, CSV rows, or optional `.xlsx` sheets in model output: generate Markdown and CSVs by default via `scripts/build_first_batch.py` (and convert those CSVs with Python `openpyxl` in `bash` if the user asks for `.xlsx`).

## Hard rules against stale, mixed, or fabricated data

- **Never reuse pre-baked JSON or prior-run files** from another keyword, marketplace, or date to answer a fresh request. Every fresh request starts a new run directory with `scripts/collect_stage.py init`, so no data from another run mixes in.
- **Never fabricate** ASINs, sales, prices, 1688 quotes, COGS percentages, FX/freight rates, review complaints, CPC, conversion rates, or compliance/patent passes. Missing inputs stay explicitly blank with targeted follow-up questions and algebraic breakeven formulas.
- **Never reuse unmatched supplier quotes or cross-marketplace/cross-category evidence**: every supplier quote must bind to a target ASIN in this run with `spec_match_status: "matched"` and matching marketplace; keyword/review/compliance inputs from another marketplace or without an explicit time window are rejected.
- **Never mix conversion calibers**: keep `niche_category_cvr_pct` (category/niche click conversion from Jiimore), `aba_search_cvr_pct`, `aba_click_cvr_pct`, and `listing_session_cvr_pct` strictly separate. Only click-level ad/listing CVR (`aba_click_cvr_pct` or `listing_session_cvr_pct`) may compute `breakeven_cpc_usd` — never use category/niche conversion or ABA search conversion as ad CVR.
- **Never rely on truncated tool previews or invent virtual request IDs**: when `aisa_run()` returns a file path and summary, pass that exact file path directly to Python / `collect_stage.py ingest` in `bash` (without reading the full file into chat) so workspace `source_origin` and `sha256` are preserved. When upstream omits `request_id`, leave it blank/`未返回` — never fabricate synthetic request IDs.
- Keep supplier credentials and API keys out of the workspace and outputs. A quote is not an actual charge.

## Blank-input collection workflow (Setall real AIsa MCP — 3-Wave Parallel Execution)

Load the built-in `aisa` skill and follow [AIsa data collection runbook](references/aisa-data.md). Execute in a dedicated workspace run directory `<run-dir>` (for example, `research/<marketplace>-<slug>-<YYYY-MM-DD>`), parallelizing independent calls to cut wall-clock latency without weakening parent dedup or verification:

### Stage 1: Market scan, parent dedup, and frozen TOP100 (Waves 1–2, always required)

1. **Initialize the run and launch Wave 1**:
   ```sh
   python3 scripts/collect_stage.py init \
     --run-dir <run-dir> \
     --keyword "<keyword>" \
     --marketplace US \
     --collection-date <YYYY-MM-DD> \
   && python3 scripts/collect_stage.py plan-next --run-dir <run-dir>
   ```
   - `plan-next` returns `primary_search` and (for `travel_vacuum_bags`) `parallel_supplemental_calls`: merge both into **one** `aisa_quote()` → `aisa_run()` batch in Wave 1 instead of running separate approval waves.
   - Pass the file path returned by `aisa_run()` directly into **one** `bash` call (never read the full file into chat) that slices combined `calls[]` by stage in Python, runs `collect_stage.py ingest --run-dir <run-dir> --stage <stage> --source <json-path>` for each stage, and runs `plan-next --max-sif 15` (only if a small response returned inline with no file path, save it to `<run-dir>/tmp-stage.json` before ingesting).
2. **Wave 2 — finish Stage-1 identity & detail verification**:
   ```sh
   python3 scripts/collect_stage.py plan-next --run-dir <run-dir> --max-sif 15
   ```
   Complete `keepa_identity` in one batch, then run the combined `keepa_reverse_parents`/`sif_identity`/`variation_probe` batch in one `aisa_quote()` → `aisa_run()` call, then `detail_verification` (only TOP20 & `>= $40` unknowns — never all 100 items; 0-product supplemental calls are recorded as queried and never repeated).

### Stage 2: Full merchant decision report (Wave 3 — Run Independent Stages in Parallel)

Targets the **two same-price-band, same-spec primary benchmark ASINs** selected deterministically from Stage 1 (plus an **optional high-price contrast** ASIN; overridable via `--target-asins A,B --contrast-asin C`):

1. **Plan all pending Stage-2 stages at once**:
   ```sh
   python3 scripts/collect_stage.py plan-next --run-dir <run-dir> --mode full
   ```
   Inspect `parallel_stage2_plans`: **`negative_reviews`, `keyword_competition`, `social_feedback`, and `supplier_quotes` are mutually independent once Stage 1 finishes**.
   - **Batch schema discovery ONCE** before Wave 3: call `aisa_get_schema()` (free) in parallel only for candidate tools whose live schema you have not already verified in this run.
   - Merge all independent Wave-3 calls (`negative_reviews`, `keyword_competition`, `supplier_quotes` search, `social_feedback`) into **one** `aisa_quote()` → `aisa_run()` batch (<= 20 calls) in the same turn, then process the returned file path directly in Python in one `bash` call to slice `calls[]` by stage and ingest (never read raw JSON into chat).
   - **Fast-stop on 1688**: when the seller has not supplied `merchant_assumptions`, run at most 1 search + 1 matched-detail probe for `supplier_quotes`; if no exact spec match exists, stop retrying and build with `--report-mode full` (the template automatically outputs the Chapter 7 landed-cost reference scale and formulas).
   - Current catalog-discoverable candidate hints — e.g. Jiimore niche `post_linkfox_apis_v1_linkfox_jiimore_getnicheinfo_8885d9`, SIF `post_linkfox_apis_v1_linkfox_sif_keywordoverview`, Amazon reviews `post_linkfox_apis_v1_linkfox_amazon_reviews_list`, 1688 listings `get_aisa_commerce_apis_v1_commerce_alibaba_1688_listings` & tier/MOQ detail `get_aisa_commerce_apis_v1_commerce_alibaba_1688_l_9fe25e` — are catalog-discoverable only with unverified live field fill rates; always tag observed metrics and exact windows from the actual response, and never claim Jiimore/niche lookup is unavailable (see [AIsa data collection runbook](references/aisa-data.md)):
   - `negative_reviews`: 1–3★ real buyer reviews per target ASIN (same marketplace). Follow `verified_param_hint` in `plan-next` / `aisa-data.md` to avoid parameter retries. Deduplicated by `review_id` or content hash; reports sample size `N`, star split, date range, theme frequency, verbatim snippets, sample inspection steps, and kill criteria.
   - `keyword_competition`: same-marketplace, explicit-window Jiimore niche / ABA / SIF / CPC & strictly separated conversion calibers (`aba_search_cvr_pct`, `aba_click_cvr_pct`, `listing_session_cvr_pct`), per-tool field fill audit, natural vs ad competition, and per-SKU CPC breakeven / cold-start budget comparison. When Jiimore returns multiple niche candidates, extract only the compact candidate list (`id`, `name`, `searchVolume`) via Python without dumping raw JSON and explicitly pass `--meta-json '{"selected_niche_id":"..."}'` on ingest; `merchant_decisions.py` automatically parses Jiimore weekly/total search volume, TOP5 brand/product click share, category CVR, ACoS, and return rate into Chapter 9 (no manual JSON re-read or duplicate ingest needed).
   - `supplier_quotes`: two-step 1688 AIsa search (`listings`) → tier/MOQ detail (`l_9fe25e`) or verified workspace factory quotes explicitly bound to `target_asin` with `spec_match_status: "matched"`, unit (`per_set` / `per_piece` + `units_per_set`), currency, MOQ, and source ref. Unmatched/raw-search/cross-category quotes are rejected.
   - `merchant_assumptions`: explicit merchant JSON (FX rate, freight $/kg or $/unit, referral %, return/storage %, 3-scenario ad ACOS, target net margin %, price basis). Missing fields stay blank with follow-up questions and algebraic breakeven formulas — never fabricated.
   - `social_feedback`: standardized Reddit / TikTok / YouTube social user discussion file (`{ok:true, calls:[{ok:true, tool, request_id, arguments, data:{platform, source_url, collection_date, collection_mode?, status, records:[{id, text, url, record_type}]}}]}` or explicit `user_authorized: true` historical summary without fabricating individual records). Set `collection_mode: "archive_replay"` whenever replaying archived records so the report labels them as archive replay, not live collection, in the report language. After ingesting raw records, the Agent may optionally extract compact deduped text snippets via Python (`<= 2 KB` stdout, never dumping full raw JSON into chat) and ingest a category-agnostic `evidence_cards` JSON (`{evidence_cards:[{card_id, topic, target_section, observation_zh, action_zh, evidence_ids, counterexample_zh?, counterexample_ids?}]}`) capturing key business issues, concrete actions, and balanced positive/reverse counterexamples; `social_feedback.py` strictly verifies every cited ID & source against accepted non-promo records, prioritizes verified cards over regex fallback (suppressing unsubstantiated regex statistics when cards are present), and only renders verified cards (zero category-specific code rules required). Empty-text raw records are safely skipped. Displays per-platform raw → deduped → filtered discussion counts, avoids dumping irrelevant/rejected raw comment quotes in the chapter, strictly separates `collected` / `empty` / `unavailable` / `uncollected`, prevents duplicate source accumulation, quarantines promotional/distributor videos from social user discussion, rejects off-category/generic noise, never renders usernames, never claims unverified commenters are verified buyers (social user discussion, not verified buyer feedback), and never treats social discussion as Amazon sales or CVR.
   - `compliance_checks` (optional): factual supplier certificates / USPTO screening records. Missing certificates stay explicitly marked as awaiting factory proof or unverified, in the report language; design patents never claim clearance without formal legal FTO opinion.
2. **Verify and build** with `report_lang` set to the language chosen above:
   ```sh
   python3 scripts/collect_stage.py verify --run-dir <run-dir> --mode full \
   && python3 scripts/build_first_batch.py --run-dir <run-dir> --output-dir <run-dir>/output --report-mode full --lang "$report_lang"
   ```
   For “no file” or “chat only”, still verify but skip the CLI build, which always writes CSVs. Use the script’s `build_first_batch()` for the analysis and, if publishing, `render_full_report_md()` under `report_language()` for Markdown alone. Omit references to excluded CSVs.
   (Use `--mode first-batch` / `--report-mode first-batch` for Stage-1-only runs; `--report-mode auto` automatically emits Chapters 7–11 whenever Stage-2 data is ingested.)
   Only pass `--evidence-dir <dir> --allow-legacy-evidence` when the user explicitly requests an archive replay of pre-saved legacy compound JSON files.

## Report quality and caliber contract

Follow [First-batch and merchant decision schema](references/first-batch-schema.md):

1. **Merchant-first structure and natural language**:
   - **Use merchant language throughout. Avoid internal terms such as “frozen”, “congelado” or「冻结」** (body prose, table headings, product badges, file labels, or CSV descriptions). State exact observed counts naturally (e.g., `本次分析纳入 94 款商品`, `价格分布基于 91 款有价格的商品`), and on first mention add one sentence in the report language explaining how off-category items are filtered out, how same-parent variants are reconciled without double-counting, and how supplemental searches are listed separately. Keep all underlying filtering rules, conflict handling, denominators, and machine JSON/CSV field names unchanged.
   - **Answer the seller's four core questions right at the start of Chapter 1**: (1) whether this category is worth continuing, (2) which spec and price band to prioritize, (3) which two benchmark samples to order first, and (4) what triggers a pause/hold.
   - **Actionable recommendations & honest data gaps**: Across selection advice, profit (`七`), reviews & sampling (`八`), traffic & ads (`九`), and compliance & IP (`十`), state **the basis, the next step, and the condition for continuing**; when data is missing, state explicitly **what is missing** and **what it would settle once filled**, in the report language. Use natural merchant phrasing for headings and conclusions, placing engineering details in the method/audit appendix.
   - **Chapter map**: Stage 1 covers `一` (4-question executive decision card, KPI summary, selection advice & pause triggers, woven with traceable social signals when present), `二` (same-band/same-spec two-product benchmark, variation-matrix strategy & optional high-price contrast), `三` (brands & tracks), `四` (price/rating/review/pack/supply, ≤12m newcomer case breakdown, variation structure & seasonality lead-time check), `五` (`5.1`–`5.9` track reps), `六` (full product table preview); Stage 2 adds `七` (per-SKU 3-scenario profit, max sourcing ceiling, breakeven ACOS/CPC, Coupon/promo realized-price alert, FBA weight/dimension tier savings hint, 5pp return sensitivity & initial launch capital), `八` (1–3★ review themes, evidence, sample kill criteria, `8.4` social QC cross-check & `8.5` visual/video shot list + Frequently Returned Item badge warning), `九` (same-window ABA/SIF/CPC, separated conversion calibers, ad budget & `9.2` 30-day cold-start playbook with head vs long-tail split and weak-ASIN Product Targeting targets), `十` (per-SKU compliance & patent verification matrix), `十一` (Reddit/TikTok/YouTube traceable social evidence, product/marketing angles & sample limitations); ending with `附录、方法说明、审计留痕与数据口径边界`.
2. **Strict data hygiene and non-misleading metrics**:
   - When generating data files, keep all 3 Stage-1 UTF-8 BOM CSVs (`top100-candidates-47col.csv`, `candidate-audit.csv`, `supplemental-candidates.csv`) intact; clean negative/zero price sentinels (`Prime价 = -1` → blank `""`).
   - Keep per-family single-observation totals separated from child `variant30DayUnits` (display `未取得匹配观测` when unobserved, never `0 件`), disclose conflict-exclusion sensitivity, reconcile revenue vs unit CR5/CR10, flag anomalies, and warn when TOP20 or `> 5%` revenue remains in `待判定/未知`.
   - Present track, price, rating and review distributions as compact Markdown tables. Include counts, shares, denominators and missing values.

## Delivering the report

By default, save the verified Markdown and CSVs together in the requester’s workspace. Keep the validated report unchanged and use the default HTTPS image mode. Publish a Setall Doc with `publish_doc()`, passing its title, `markdownPath` (or `markdown`) and all three generated CSVs in `attachments` for download from the Doc or a shared link. In the copy you publish, replace the CSV filenames in the text with the names you gave the attachments. Do not also call `send_file()` in chat by default. Use `send_file()` only for “no doc”, “file only”, an explicit request for the file in chat, or if `publish_doc()` fails, is unavailable, or returns `requesterCannotOpenTeamDoc: true`.

## Chat Reply Format

Mention only delivered items. Keep the final chat message short and phone-readable, in the **user's language**. Put all full tables, review quotes, and audit details in the Setall Doc / Markdown and CSVs—never paste report chapters into chat:
- **Line 1**: Setall Doc link `[Title](url)` using the returned URL, a note that the downloadable CSVs are attached in the Doc (filenames if useful), included product count, and actual AIsa spend (note any **Unverified / Uncollected** stages).
- **3–5 one-line bullets**: The 4 core seller answers (worth entering, priority spec & price band, 2 benchmark samples, pause trigger) plus any critical data gap.
- **Final line**: One natural next step (e.g. supplying landed-cost assumptions for profit math, running Stage-2 `full` analysis, or zooming into one sub-track).
