---
name: ad-creative-brief
description: Turn recent ad performance across Meta Ads, Google Ads, or exported creative tables into a concrete next-batch creative brief for designers and copywriters — backed by winning angles, formats, CTAs, and fatigued slots to replace. Use for "what should designers make next week?", creative roadmap, 下一批素材需求, 广告素材 brief, or 下周素材方向. For competitor ads use ad-library-spy.
allowed-tools: integration_search integration_describe integration_execute integration_connect bash read_file write_file publish_doc send_file schedule_task
metadata:
  waka-connectors: meta_ads google_ads
---

# Next-batch ad creative brief

Turn actual creative performance data into an actionable designer/copywriter brief for the next batch of ads — grounded in what angles, formats, hooks, and CTAs actually drove conversions, plus which fatigued creatives need replacements.

**Read-only**: produce creative recommendations and production specs only; never create, upload, or modify live ads on your own. Any live ad creation requires explicit user confirmation and the normal `integration_execute()` approval card (created paused by default). Default to a concise inline brief; honor explicit requests for a Setall Doc, spreadsheet, or recurring weekly brief via `publish_doc()`, `send_file()`, or `schedule_task()` with normal approvals.

## Gather creative performance and brand constraints

1. Confirm the optimization goal (`cpa` or `roas`), date window (typically last 14–30 days), target platform(s), how many new concepts the designer can produce, and any brand guidelines (check `/team/brand/DESIGN.md` if present).
2. **Connected ad accounts**: call `integration_search()` with `source: "ads"` to list connected Meta Ads / Google Ads accounts and read operations, then `integration_describe()` and read-only `integration_execute()` to pull ad-level metrics and creative text/format metadata. If no matching ad account is connected and no creative table/export was provided, state clearly which platform(s) need to be connected (Meta Ads and/or Google Ads), offer `integration_connect()` when available (noting a team admin connects team ad accounts), or ask for an export. Never invent winning metrics or creative tags.
3. Classify each creative's `format` (e.g. `video`, `static`, `carousel`) and `angle` (e.g. `problem-solution`, `social-proof`, `offer`, `comparison`) only from observed ad names, copy, or metadata — label unknowns as `"unknown"` rather than guessing.

## Aggregate creative patterns with the helper

Always run the bundled script, also when the user pastes a small table: `python3 <skill-dir>/scripts/brief_stats.py` with normalized JSON on stdin. Don't write your own calculation script; take every total, rate and ranking in the brief from its output. Use integer currency minor units for `spend` and optional `revenue`, integer counts for `impressions` and `clicks`, and non-negative numbers (fractional allowed, such as `12.5`) for `conversions`. If impressions or clicks are missing for any creative, pass 0 for that field on every row, then say it isn't available: never report it as 0. CTR needs both fields and CVR needs clicks, so without them ignore the script's CTR or CVR and say that isn't available either. **Unit conversion**: the ads API returns whole currency units (e.g. `12.50` USD, `5000` JPY) and raw Google Ads exports may use `costMicros` (`1,000,000` micros = 1 whole unit); convert to integer minor units (`× 100` for 2-decimal currencies, `× 1` for zero-decimal currencies like JPY/KRW, `÷ 10,000` from `costMicros` for 2-decimal currencies) before calling the helper, then report back in whole units. The helper computes exact spend-weighted CTR, CVR, CPA, and ROAS by `format`, `angle`, and `cta` (never averaging per-ad ratios) and ranks top performers above `min_spend`.

```json
{"goal":"cpa","min_spend":10000,"creatives":[{"id":"AD1","name":"UGC Pain Point 15s","format":"video","angle":"problem-solution","cta":"Shop Now","spend":40000,"impressions":40000,"clicks":1000,"conversions":20,"status":"active"},{"id":"AD2","name":"Customer Review Reel","format":"video","angle":"social-proof","cta":"Learn More","spend":30000,"impressions":35000,"clicks":700,"conversions":12,"status":"fatigued"},{"id":"AD3","name":"Static 20% Off","format":"static","angle":"offer","cta":"Shop Now","spend":25000,"impressions":30000,"clicks":360,"conversions":5,"status":"active"}]}
```

In the example, account CPA is **2568** minor units (`$25.68`), `video` (`$21.88` CPA, 2.27% CTR) outperforms `static` (`$50.00` CPA, 1.20% CTR), `problem-solution` leads angles (`$20.00` CPA), and `AD2` (`social-proof`, `$25.00` CPA) is marked `fatigued` and needs a fresh iteration.

## Deliver a designer-ready brief

1. **Performance snapshot**: summarize account baseline (spend, conversions, CPA/ROAS) and the top winning vs underperforming formats and angles with exact helper figures (calling out small-sample segments).
2. **Next batch concepts (typically 3–5 concrete specs)**: for each concept provide:
   - **Priority & why**: cite the winning pattern it extends, the fatigued slot it replaces, or the untested gap it explores.
   - **Format & deliverable**: e.g. 9:16 15s video, 4:5 static, carousel — exact aspect ratios and length.
   - **Opening hook (first 3s / headline)**, **core message & proof point**, **visual direction**, and **CTA**.
   - **Landing page alignment**: note the destination URL/offer so ad and page match.
3. **What NOT to repeat**: list underperforming formats/angles from the data so the designer avoids wasted production.
4. State any missing inputs (missing conversion values, untagged angles, or no brand guide) explicitly.
