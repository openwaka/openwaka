---
name: ad-performance-drop
description: Diagnose why ad CPA rose, ROAS fell, or conversions dropped across Meta Ads, Google Ads, or exported campaign tables by decomposing CPM, CTR, CVR, AOV, and campaign mix changes. Use for "why did this campaign get more expensive?", CPA spike investigation, ROAS drop analysis, 广告变贵排查, 找效果变差的原因, or 转化下降诊断. For competitor ads use ad-library-spy.
allowed-tools: integration_search integration_describe integration_execute integration_connect bash read_file write_file publish_doc send_file schedule_task
metadata:
  waka-connectors: meta_ads google_ads
---

# Diagnose ad performance drops

Explain **why** a campaign, ad set, or account became more expensive (higher CPA, lower ROAS, or fewer conversions) by separating auction cost (CPM), ad click engagement (CTR), post-click conversion (CVR), order value (AOV), and spend mix shifts.

**Read-only**: recommend next diagnostic checks or fixes only; never pause campaigns, edit bids, or change budgets on your own. Any live change requires explicit user confirmation and the normal `integration_execute()` approval card. Default to a concise inline diagnosis; if the requester asks for a Doc, spreadsheet, or recurring check, deliver with `publish_doc()`, `send_file()`, or `schedule_task()` using normal approvals.

## Gather comparable before/after data

1. Define two equal-length windows in the same time zone and currency (e.g. last 7 days vs prior 7 days, excluding incomplete today or attribution-lag hours unless noted).
2. **Connected ad accounts**: call `integration_search()` with `source: "ads"` to list connected Meta Ads / Google Ads accounts and read operations, then `integration_describe()` and read-only `integration_execute()` for campaign/ad-set metrics (and recent account change history if available). If no matching ad account is connected and no table/export was supplied, state clearly which platform(s) need to be connected (Meta Ads and/or Google Ads), offer `integration_connect()` when available (noting team admin permission), or ask for a CSV/Excel export. Never invent numbers.
3. Keep missing periods, zero-conversion segments, or attribution delays visible. Never compare a 3-day window to a 7-day window without flagging the mismatch.

## Run funnel decomposition with the helper

Run `python3 <skill-dir>/scripts/diagnose.py` with normalized JSON on stdin. Use integer currency minor units for `spend` and optional `revenue`, integer counts for `impressions` and `clicks`, and non-negative numbers (fractional allowed, such as `12.5`) for `conversions`. **Unit conversion**: the ads API returns whole currency units (e.g. `12.50` USD, `5000` JPY) and raw Google Ads exports may use `costMicros` (`1,000,000` micros = 1 whole unit); convert to integer minor units (`× 100` for 2-decimal currencies, `× 1` for zero-decimal currencies like JPY/KRW, `÷ 10,000` from `costMicros` for 2-decimal currencies) before calling the helper, then report back in whole units. Set `metric` to `"cpa"` (default, ranks segments by excess spend vs baseline CPA) or `"roas"` (requires `revenue` and ranks segments by lost revenue vs baseline ROAS). The helper computes drivers from unrounded metrics and separates spend **mix shift** from within-segment CPM/CTR/CVR/AOV changes.

```json
{"metric":"cpa","baseline_label":"W11","current_label":"W12","segments":[{"id":"C1","name":"Prospecting","baseline":{"spend":100000,"impressions":100000,"clicks":2000,"conversions":50},"current":{"spend":120000,"impressions":100000,"clicks":1200,"conversions":30}},{"id":"C2","name":"Retargeting","baseline":{"spend":50000,"impressions":50000,"clicks":1000,"conversions":50},"current":{"spend":50000,"impressions":50000,"clicks":950,"conversions":48}}]}
```

In the example, total CPA rises from **1500** (`$15.00`) to **2179** (`$21.79`, **+45.30%**), driven primarily by **CTR drop** (Prospecting CTR fell from 2.00% to 1.20%, accounting for the bulk of the worsening while CVR stayed flat at 2.50%).

## Deliver the diagnosis

1. **Headline root cause**: state the before/after change in CPA or ROAS, the **primary funnel driver** (auction CPM, creative CTR, landing/tracking CVR, AOV, or budget mix shift), and the top 1–3 culprit campaigns/ad sets with exact figures.
2. **Evidence table**: show baseline vs current spend, impressions, CPM, CTR, CPC, CVR, conversions, CPA (and ROAS/AOV when revenue is supplied) for total and key segments. Render `null` as unavailable and call out low-volume noise (`< 5` conversions).
3. **Likely cause & next check**: tie the primary driver to concrete checks:
   - **Mix shift (`mix_shift`)** → spend moved from cheaper campaigns into more expensive ones while each campaign's own CPM/CTR/CVR stayed flat; review budget changes, pacing, or bid strategy rather than blaming landing pages.
   - **CPM spike** → auction competition, narrowed audience, bid cap, or frequency saturation (pair with `ad-creative-fatigue`).
   - **CTR drop** → creative fatigue or audience mismatch (pair with `ad-creative-fatigue` / `ad-creative-brief`).
   - **CVR drop** → landing page friction, broken checkout/pixel, or mismatched offer (pair with `ad-landing-page-check` or `wasted-search-terms`).
   - **AOV drop** → product/offer mix change rather than ad delivery.
4. State any data gaps (missing change history, partial attribution window, or missing conversion values) explicitly.
