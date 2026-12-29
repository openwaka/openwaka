---
name: ad-spend-audit
description: Check actual ad account spend against individual and shared caps, flag overspend, missing budgets and pacing risk across Meta Ads, Google Ads, or exported spend tables. Use for daily budget checks, multi-location campaigns, 广告花费核对, 广告超支排查 or 多店合计周限额. For competitor creatives use ad-library-spy.
allowed-tools: integration_search integration_describe integration_execute integration_connect bash read_file write_file publish_doc send_file schedule_task
metadata:
  waka-connectors: meta_ads google_ads
---

# Ad spend & pacing check

Return an internal spend audit as of a stated cutoff. Verify the audience and use only authorized sources. Keep client details, limits, and handoffs private. **Read-only**: never change budgets, pause campaigns, or contact clients on your own; any budget or status change requires explicit user confirmation and the normal `integration_execute()` approval card.

Default to a concise inline audit in the authorized chat. When the requester explicitly asks for a spreadsheet/file, a Waka Doc, or a recurring daily/weekly budget check — or when running inside a scheduled task they set up — deliver it with `publish_doc()`, `send_file()`, or `schedule_task()` using the normal approvals.

## Reconstruct limits and spend

1. List every expected platform and account ID, including inactive locations in scope. Resolve identical display names by stable keys, and confirm reporting time zone, currency, spend basis, period boundaries, and data watermark. Keep forecasts separate from posted spend.
2. **Connected ad accounts**: call `integration_search()` with `source: "ads"` to list connected Meta Ads / Google Ads accounts and read operations, then `integration_describe()` and read-only `integration_execute()`. If no matching ad account is connected and no spend table/export was provided, state clearly which platform(s) need to be connected, offer `integration_connect()` when available (noting a team admin connects team ad accounts), or ask for an export. Never invent spend or cap figures.
3. Search available orders, approved revisions, client messages, and handoff threads for individual **and shared** limits. Record evidence, version, exact membership, and effective dates. When asked to check Slack handoffs, use `list_slack_channels` and `read_slack_channel_history` if available; cite the actual message and report any access gaps. Preserve conflicting terms rather than picking one.
4. Reconcile account totals to the source, removing duplicate snapshots and rollups. Run separate checks for different periods or currencies, and flag incomplete exports explicitly.

## Check observed spend with the helper

Run `python3 <skill-dir>/scripts/audit.py` with JSON on stdin. Use opaque account IDs, integer currency minor units, and one row per fully observed account for the same period through the cutoff. **Unit conversion**: the ads API returns whole currency units (e.g. `12.50` USD, `5000` JPY) and raw Google Ads exports may use `costMicros` (`1,000,000` micros = 1 whole unit); convert to integer minor units (`× 100` for 2-decimal currencies like USD/EUR/BRL, `× 1` for zero-decimal currencies like JPY/KRW, `÷ 10,000` from `costMicros` for 2-decimal currencies) before calling the helper, and report back in whole units. Omit unavailable rows. List each applicable cap once, including rules with missing or conflicting caps. Use `verified` for authoritative limits, `handoff` for secondhand ones, and `conflict` or `missing` with `cap: null` for unresolved ones. Optional `elapsed_ratio` (between `0` exclusive and `1` inclusive) computes linear pacing projections separately from actual cap breaches.

```json
{"period":"W12","elapsed_ratio":0.5,"rows":[{"period":"W12","account":"A","spend":141000},{"period":"W12","account":"B","spend":171500}],"rules":[{"accounts":["A","B"],"source":"handoff","cap":300000}]}
```

For USD, lead with **$125 over the reported $3,000 pooled limit on $3,125 spend, pending original confirmation**. Apply a shared cap once to the sum, attribute its breach to the group only, and never double-count overlapping rule overruns. A partial group already over its cap yields `at-least-over`; a partial group under its cap stays `unknown`. Resolve input errors before reporting a verdict.

## Return a decision table

Lead with known and conditional exceptions **and** coverage gaps. For each rule show scope, actual spend through cutoff, cap and provenance, overage or headroom when known, pacing vs planned pace (labeled as projection, kept distinct from actual breach), evidence link, recommended next check, and owner. Equality (`at-cap`) uses up the cap without exceeding it. Never issue an all-clear when accounts or caps are missing or unverified.
