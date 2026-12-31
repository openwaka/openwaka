# First-Batch Schema, Merchant Report Contract, and Setall Docs Constraints

This reference defines the deterministic outputs of `scripts/build_first_batch.py`, data-hygiene contracts, merchant-first report structure, and verified Setall Docs rendering constraints.

## 1. Input Modes & Anti-Stale Guard

1. **Primary blank-input mode (`--run-dir <dir>`)**:
   - Reads `<run-dir>/run-manifest.json` + `<run-dir>/raw/*.json` created by `scripts/collect_stage.py`.
   - Verifies SHA256 checksums for every ingested file and enforces keyword consistency.
   - Auto-selects category profile (`travel_vacuum_bags` for vacuum/compression bag queries; `generic` price-tier tracks for other Amazon categories, overridable via `--profile`).
2. **Explicit archive replay (`--evidence-dir <dir> --allow-legacy-evidence`)**:
   - Only allowed when the user explicitly requests replaying archived legacy compound JSON files.
   - Running `--evidence-dir` without `run-manifest.json` and without `--allow-legacy-evidence` exits with a non-zero error to prevent silent fallback to pre-baked JSON.

## 2. Candidate Dispositions & Parent/Child Separation

Every primary candidate receives exactly one disposition in `candidate-audit.csv`:

| Disposition | Meaning | Included in frozen TOP100? |
| --- | --- | --- |
| `excluded_pump_only` | Standalone vacuum pump (no bags) or pump-only browse node (`travel_vacuum_bags` profile). | No |
| `excluded_food_sealer` | Food/kitchen vacuum sealer (`travel_vacuum_bags` profile). | No |
| `excluded_unresolved_parent` | Keepa returned `parent = null` and no explicit SIF `isParentAsin = true`. Never backfill self ASIN. | No |
| `excluded_duplicate_parent_conflict` | Same resolved parent ASIN appears >1 time in primary pool. Never sum or take max across conflicting rows. | No |
| `admitted_top100` | In-category, conflict-free parent observation within highest-ranked `top_n` (default 100). | Yes |
| `eligible_beyond_top100` | In-category, conflict-free parent observation ranked past `top_n`. | No |

### Mandatory caliber guardrails

- **Per-family single-observation disclosure**: Frozen TOP100 sums represent one SellerSprite listing observation per conflict-free resolved parent family, **not proven family-wide total sales**.
- **Conflict-exclusion sensitivity upper bound (`conflict_sensitivity`)**: Because removing all rows of multi-variant conflict families systematically understates multi-variant bestsellers (and affected tracks), `build_first_batch.py` computes and discloses the single-representative upper bound (`single_rep_units_sum`, `single_rep_revenue_usd`, `affected_brands`, `affected_tracks`) separately from main totals.
- **CR5/CR10 independent-ranking reconciliation (`cr_reconciliation`)**: Revenue CR5/CR10 and unit CR5/CR10 are ranked independently. Because the displayed brand table is sorted by revenue, the report explicitly reconciles the sum of displayed unit shares vs independently ranked unit CR5/CR10 and names every brand that differs between the two rankings.
- **Unknown track guardrail (`unknown_audit`)**: If any TOP20 item or `> 5%` of frozen revenue remains in `待判定/未知`, the report emits an explicit warning naming the exact TOP20/high-ticket ASINs and advising readers to treat named track shares as conservative lower bounds until `detail_verification` completes.
- **Anomaly detection (`anomalies` & `anomaly_flags_str`)**:
  - `bsr_sales_divergence`: `bsr > 100,000` with `monthly_sales_units >= 500`, OR `ratings_count <= 10` with `monthly_sales_units >= 1,000`.
  - `price_rev_mismatch`: `|revenue / (price * units) - 1| > 15%` (reports implied realized unit price).
  - `low_rating_high_rev`: `rating <= 3.8` with `revenue >= $20,000`.
  - `extreme_growth`: `monthlySalesUnitsGrowthRate >= 1000`.

## 3. CSV Hygiene & 47-Column Contract

All three CSV outputs are written with **UTF-8 BOM (`utf-8-sig`)** so Windows Excel opens Chinese headers without mojibake:
1. `top100-candidates-47col.csv` (merchant primary dataset, 47 columns in exact Jiupai header order):
   - `Prime价`, `当前售价`, `averagePrice`: sentinel values `<= 0` (including SellerSprite's `-1`) are cleaned to blank `""`.
   - `FBA配送费`: negative sentinels cleaned to blank `""`.
   - `包装重量` / `重量单位`: parsed strictly from `packageWeight` (never borrowing units from `weight`).
   - `毛利率`: explicitly documented as **SellerSprite platform gross margin (after referral + FBA fee only; excludes COGS, freight, ads, storage, returns — NOT net profit)**.
   - `Buy Box卖家`: mapped from SellerSprite `sellerName` with provenance noting SellerSprite `columns` metadata labels it `BuyBox卖家`.
2. `candidate-audit.csv` (44 columns including `anomaly_flags_str`, `pack_size`, `pack_size_bin`, `detail_spec_conflict`).
3. `supplemental-candidates.csv` (21 columns, `excluded_from_frozen_stats=True`).

## 4. Merchant-First Report Structure (`first-batch-report.md`)

**Language & framing rules**: Follow the report language selection in SKILL.md for Markdown and generated descriptions in CSV and JSON. Keep the machine JSON schema and all CSV column names, including the original 47-column header, stable. Use the marketplace currency for listing prices and retain explicitly denominated USD costs and supplier currencies. Avoid engineering jargon such as “frozen”, “congelado” or「冻结」in prose, headings, badges and descriptions; state exact observed counts naturally (e.g., `本次分析纳入 N 款商品`, `价格分布基于 M 款有价格的商品`), explain screening/parent-variant reconciliation/supplemental separation in one plain sentence on first appearance, and keep engineering audit details in the appendix.

1. `## 一、核心选品结论与行动建议` — Opens immediately with `### 1.1 先回答卖家的四个核心问题` (worth continuing, priority spec & price band, which two samples to order first, pause triggers), followed by the compact 3-column KPI table, `### 1.2 关键选品建议（依据 · 下一步 · 继续条件）` (woven with verified social signals when present), and `### 1.3 核心风险与暂缓红线`.
2. `## 二、先订哪两款样：同档双标杆竞品拆解` — Deterministic **same-price-band, same-spec primary benchmark pair** (`benchmark_a` vs `benchmark_b`) for apples-to-apples sourcing comparison, variation-matrix launch advice, plus an explicitly labeled **optional high-price contrast** (`high_ticket_contrast`) when present.
3. `## 三、品牌格局与细分赛道` — `3.1` CR5/CR10 reconciliation & brand table; `3.2` track distribution table with item counts, shares and a warning for unclassified products.
4. `## 四、价格带、评价门槛与供给画像` — `4.1` Price bands (including `[75, 100)` gap bin, price table introduced with the exact valid-price and missing counts); `4.2` Rating & review bins; `4.3` Pack size distribution, 6m/12m new-product share, ≤12m top newcomer case table (`老牌推新` vs `新面孔`), variation-matrix profile, seasonality/restock lead-time verification gap, seller nation mix, BS nodes, package size tier, and FBA fee median.
5. `## 五、各赛道代表商品对比` — Strictly numbered `5.1`–`5.9` (no heading collision). Each track opens with a compact comparison table, followed by concise cards with HTTPS images, localized cohort badges (Chinese examples) (`主榜商品` / `主池外候补` / `外部补充`), and zero raw image-URL text dumps.
6. `## 六、完整商品表预览（前 20 名）` — Concise 7-column preview with `⚠️` anomaly markers, preceded by the companion filename `top100-candidates-47col.csv` and its row and column counts.
7. **Stage-2 Full Merchant Decision Chapters (`--report-mode full` or `auto` when Stage-2 data is ingested)** — each chapter states **依据 · 下一步 · 继续条件**, and when data is missing states **缺什么** and **补齐后能判断哪件事**:
   - `## 七、利润测算：单件能赚多少、采购上限怎么定` — Per-SKU matched supplier quote (unit/MOQ/currency/FX/freight normalized; unmatched/cross-category quotes rejected), 3-scenario (Conservative/Neutral/Optimistic) net profit & ROI, max acceptable sourcing cost ceiling, breakeven ACOS & click-level breakeven CPC, Coupon/promo realized-price alert, FBA weight/dimension boundary tip, 5pp return-rate profit sensitivity, and initial launch capital calculation (or explicit missing-component formula); missing fields stay blank with follow-up questions, gap impact, & closed-form formulas.
   - `## 八、差评拆解与打样验样红线` — Deduplicated 1–3★ real reviews per ASIN with sample size `N`, star split, date range, theme counts, verbatim quote snippets, sample inspection steps, sample rejection (kill) criteria, actionability summary, `8.4` social QC cross-checks, and `8.5` evidence-backed visual/video shot list + `Frequently Returned Item` badge warning.
   - `## 九、流量与广告：关键词竞争、CPC 与转化保本评估` — Same-marketplace, explicit-window keyword metrics with strictly separated conversion calibers (`aba_search_cvr_pct`, `aba_click_cvr_pct`, `listing_session_cvr_pct`), natural vs ad competition, per-SKU CPC breakeven comparison (click-level CVR only), cold-start test budget, ad-launch decision summary, and `9.2` 30-day cold-start playbook (head vs long-tail keyword split + same-band weak-competitor Product Targeting ASIN targets).
   - `## 十、合规认证与知识产权排查清单（<MP>站）` — Per-SKU morphology-driven compliance requirements, required supplier documents, evidence sources, honest verification statuses (never fabricating compliance or patent clearance), and closing gatekeeper summary.
   - `## 十一、社媒用户讨论证据（Reddit / TikTok / YouTube）、营销建议与样本边界` — Platform-by-platform status table (`collected` / `empty` / `unavailable` / `uncollected`) distinguishing `live` vs `archive_replay` with clickable `https://` source links and raw → deduped → filtered discussion counts; prioritizes verified `evidence_cards` (suppressing unsubstantiated regex statistics when cards exist), traceable Listing/marketing angles (linked to exact `record.id` + username-redacted excerpts), compact quarantine/filtering audit without dumping irrelevant raw quotes, optional `user_authorized: true` historical summaries (without fabricating individual records), and explicit unverified-purchaser & non-sales limitations. Also weaves verified social discussion signals into Chapter 1 selection advice and Chapter `8.4` QC cross-checks.
8. `## 附录、方法说明、审计留痕与数据口径边界` — Candidate cleaning audit table with the separate CSV filenames `candidate-audit.csv` and `supplemental-candidates.csv`, conflict-parent child sales (displaying `未取得匹配观测` whenever no matched `variant30DayUnits` exists, never `0 件`) & sensitivity bounds, anomaly list, detail verification conflict trace, scope boundary, and Stage-1 + Stage-2 provenance.

## 5. Verified Setall Docs Rendering Contract

- Setall’s `publish_doc()` accepts a title, `markdown` or `markdownPath`, and optional `attachments` (workspace files stored as downloadable snapshots on the Doc page, each with a `path` and the `name` readers see). It renders GitHub Flavored Markdown to a static HTML snapshot. Use native Markdown tables for the report’s distributions and HTTPS image URLs for product photos (or local static images under `assets/` for offline reports).
- When including CSVs, pass all three in the `attachments` of `publish_doc()` for download from the Doc or shared link, and name them in inline code by their attachment names in the published copy. If `publish_doc()` returns `requesterCannotOpenTeamDoc: true`, also send the CSVs in chat. See the [delivery rules](../SKILL.md#delivering-the-report) for other exceptions.
