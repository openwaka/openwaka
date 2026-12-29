---
name: client-report
description: Draft or refresh weekly and monthly client ad performance reports from connected Meta or Google ad accounts or authorized spreadsheets. Use for weekly ad reviews, reporting batches, "same format as last month", channel ROAS and CPA, won orders versus estimates, 每周广告回顾, 客户周报, or 按上月模板出月报. For live cap exceptions use ad-spend-audit; for competitor creatives use ad-library-spy.
allowed-tools: integration_search integration_describe integration_execute integration_connect bash read_file write_file publish_doc send_file schedule_task
metadata:
  waka-connectors: meta_ads google_ads
---

# Weekly ad review & client performance reports

Produce one reviewable report per ready client plus an internal verification checklist. Check who can see the chat, inputs, and destination first, and keep restricted work in the matching private context. In a shared room without clearance, ask for a private review without naming clients or files.

Default to a concise inline review in the authorized chat. When the requester explicitly asks for a report file (Excel, CSV, or PDF), a Waka Doc, or a recurring weekly/monthly digest — or when running inside a scheduled task they already set up — deliver it with `publish_doc()`, `send_file()`, or `schedule_task()` using the normal approvals. Never contact clients unasked, change source records, adjust ad budgets, or pause campaigns.

## Gather authorized inputs

1. Build a client roster by stable ID and confirm the reporting period, comparison window (e.g. week-over-week), time zone, currency, attribution window, and desired format.
2. **Connected ad accounts**: when pulling live data, call `integration_search()` with `source: "ads"` to list connected Meta Ads and Google Ads accounts and read operations, then `integration_describe()` and read-only `integration_execute()`. If no matching ad account is connected and the requester did not provide an export or table, state clearly which platform(s) to connect (Meta Ads and/or Google Ads), offer `integration_connect()` when available (noting a team admin connects team ad accounts), or ask for a CSV/Excel export. Never invent metrics.
3. **Prior templates & exports**: check referenced files or earlier threads (in Slack, use `read_slack_channel_history` when available) for last period's layout, headings, and column order. If no template is accessible, state that and use the fallback layout below. Never claim a format match on a guess.
4. Track coverage per client. Block only clients missing mandatory inputs. If partial reporting is acceptable, label the **actual** dates in the title and every comparison. Compare equivalent periods only.

## Verify numbers with the helper

Map each conversion to one channel under the agreed rule and separate confirmed orders/revenue from estimates. Reconcile duplicates, unattributed rows, and refunds before combining channels.

Run `python3 <skill-dir>/scripts/report.py` with normalized JSON on stdin. Use opaque IDs, integer currency minor units in one currency, and one disjoint row per expected channel. **Unit conversion**: the ads API returns whole currency units (e.g. `12.50` USD, `5000` JPY) and raw Google Ads exports may return `costMicros` (`1,000,000` micros = 1 whole unit); convert to integer minor units (`× 100` for 2-decimal currencies like USD/EUR/BRL, `× 1` for zero-decimal currencies like JPY/KRW, `÷ 10,000` from `costMicros` for 2-decimal currencies), then format outputs back to whole currency units. `conversions` accepts fractional numbers (such as `12.5` from attribution splitting). `revenue` is optional (`null` or omitted): for lead-generation clients or when no purchase/value event is configured (even if an ads API returns `purchaseValue: 0`), pass `revenue: null` so ROAS is reported as unavailable rather than `0.00`. Include optional `prior_rows` for period-over-period deltas. Missing channels suppress blended totals; zero spend leaves ROAS `null`; zero conversions leaves CPA `null`. Resolve input errors before quoting results.

```json
{"client":"C1","period":"2026-W12","channels":["meta_ads","google_ads"],"rows":[{"client":"C1","period":"2026-W12","channel":"meta_ads","spend":30000,"revenue":60000,"conversions":12},{"client":"C1","period":"2026-W12","channel":"google_ads","spend":10000,"revenue":40000,"conversions":8}],"prior_rows":[{"client":"C1","period":"2026-W11","channel":"meta_ads","spend":28000,"revenue":61600,"conversions":14},{"client":"C1","period":"2026-W11","channel":"google_ads","spend":10000,"revenue":36000,"conversions":7}]}
```

Blended ROAS is **2.50×** (total attributed revenue divided by total spend, never an average of channel ratios) and blended CPA is **2000** minor units (`$20.00`). Render `null` as unavailable and state what is missing.

## Deliver the report and checklist

- **Client-ready review**: preserve the prior layout when available; otherwise include period & coverage, headline verdict (what worked, what needs attention), channel table (spend, attributed revenue, conversions, ROAS, CPA, period delta), concise explanation backed by figures, and recommended next actions (advisory only). Use only client-safe citations.
- **Internal checklist**: list draft/hold status per client, account or file source, exclusions, missing data, and next owner. Keep internal fees, margins, private links, and other clients out of client deliverables.
- If asked to save separate client files, inspect each file before reporting it ready and never combine unrelated clients in one shared deliverable.
