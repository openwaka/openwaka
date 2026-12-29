---
name: ad-creative-fatigue
description: Detect fatigued ads and creatives across Meta Ads, Google Ads, or exported ad tables by comparing baseline versus recent CTR, frequency, CPA, and spend share. Use for "which images or videos need to be replaced?", creative burnout checks, 素材疲劳检查, or 哪些素材该换了. For competitor creatives use ad-library-spy.
allowed-tools: integration_search integration_describe integration_execute integration_connect bash read_file write_file publish_doc send_file schedule_task
metadata:
  waka-connectors: meta_ads google_ads
---

# Ad creative fatigue check

Identify which active images, videos, or ad variations are tiring out — separating true creative fatigue (falling CTR alongside rising frequency or rising CPA on meaningful spend) from low-volume noise.

**Read-only**: recommend which creatives to rotate out, refresh, or watch; never pause ads or edit campaigns on your own. Any live change requires explicit user confirmation and the normal `integration_execute()` approval card. Default to a concise inline review; honor explicit requests for a file, Waka Doc, or recurring weekly check via `publish_doc()`, `send_file()`, or `schedule_task()` with normal approvals.

## Gather creative performance across two windows

1. Pull ad-level performance for a **baseline window** (e.g. previous 14 days or launch week) and a **recent window** (e.g. last 7 days) in the same time zone and currency. Include spend, impressions, clicks, conversions, and reach or frequency when available.
2. **Connected ad accounts**: call `integration_search()` with `source: "ads"` to list connected Meta Ads / Google Ads accounts and read operations, then `integration_describe()` and read-only `integration_execute()`. If no matching ad account is connected and no export/table was provided, state clearly which platform(s) need to be connected (Meta Ads and/or Google Ads), offer `integration_connect()` when available (noting team admin permission), or ask for a CSV/Excel export. Never fabricate numbers.
3. Note when frequency/reach is unavailable (common on some Google Ads views) and do not invent frequency values.

## Score fatigue with the helper

Run `python3 <skill-dir>/scripts/fatigue.py` with normalized JSON on stdin. Use integer currency minor units for `spend`, integer counts for `impressions`, `clicks`, and optional `reach`, non-negative numbers (fractional allowed, such as `12.5`) for `conversions`, and optional decimal `frequency`. **Unit conversion**: the ads API returns whole currency units (e.g. `12.50` USD, `5000` JPY) and raw Google Ads exports may use `costMicros` (`1,000,000` micros = 1 whole unit); convert to integer minor units (`× 100` for 2-decimal currencies, `× 1` for zero-decimal currencies like JPY/KRW, `÷ 10,000` from `costMicros` for 2-decimal currencies) before calling the helper, then report back in whole units. Default floors require at least `1000` impressions and `20` baseline clicks before flagging fatigue; override in `thresholds` only if the user specifies different cutoffs.

```json
{"creatives":[{"id":"AD1","name":"UGC Hook A - 15s","campaign":"Prospecting","format":"video","baseline":{"spend":40000,"impressions":40000,"clicks":1000,"conversions":25,"frequency":1.6},"recent":{"spend":45000,"impressions":45000,"clicks":630,"conversions":15,"frequency":3.8}},{"id":"AD2","name":"Static Offer B","campaign":"Prospecting","format":"image","baseline":{"spend":30000,"impressions":30000,"clicks":600,"conversions":18,"frequency":1.5},"recent":{"spend":32000,"impressions":32000,"clicks":620,"conversions":19,"frequency":1.7}}]}
```

In the example, `AD1` is flagged **fatigued** (CTR fell **−44.00%** from 2.50% to 1.40%, frequency climbed to **3.80**, and CPA rose **+87.50%** from 1600 to 3000 minor units), representing **58.44%** of recent spend, while `AD2` stays **healthy**.

## Deliver a rotation queue

1. **Headline**: state how many active creatives are `fatigued`, how much recent spend (and % share) sits on them, and which ones to replace first.
2. **Ranked table**: group into **Replace soon (`fatigued`)**, **Watch (`watch`)**, **Healthy (`healthy`)**, and **Too early to call (`insufficient-data`)**, showing creative ID/name, campaign, format, recent spend, baseline vs recent CTR, frequency (or "unavailable"), CPA change, and exact trigger reasons.
3. **Recommended next step**: suggest pairing fatigued slots with `ad-creative-brief` to specify replacement hooks/formats for designers, and remind that pausing ads live requires confirmation.
