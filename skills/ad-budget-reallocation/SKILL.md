---
name: ad-budget-reallocation
description: Recommend how to shift ad budget from underperforming campaigns or ad sets to efficient ones with headroom across Meta Ads, Google Ads, or exported performance tables, keeping total spend neutral and respecting shift caps. Use for "where should we move ad budget?", budget optimization, 预算怎么挪, 广告预算调整建议, or 预算重分配. For overspend caps use ad-spend-audit.
allowed-tools: integration_search integration_describe integration_execute integration_connect bash read_file write_file publish_doc send_file schedule_task
metadata:
  waka-connectors: meta_ads google_ads
---

# Ad budget reallocation plan

Recommend a **budget-neutral** shift of ad spend from inefficient campaigns or ad sets into proven high-efficiency ones, while respecting per-campaign shift caps (default **20%**) and minimum conversion floors so delivery learning is not disrupted.

**Read-only**: output a concrete reallocation proposal only; never modify live campaign or ad-set budgets on your own. Any live budget change requires explicit user confirmation and the normal `integration_execute()` approval card (and remember scheduled tasks cannot change ad budgets). Default to a concise inline plan; honor explicit requests for a file, Waka Doc, or recurring weekly review via `publish_doc()`, `send_file()`, or `schedule_task()` with normal approvals.

## Gather recent performance and current budgets

1. Confirm the optimization goal (`cpa` or `roas`), optional target CPA/ROAS, evaluation window (typically 14–30 days to avoid acting on 1–2 day noise), currency, and any budget constraints (campaigns that must stay fixed or remain in learning phase).
2. **Connected ad accounts**: call `integration_search()` with `source: "ads"` to list connected Meta Ads / Google Ads accounts and read operations, then `integration_describe()` and read-only `integration_execute()` for current budgets, spend, conversions, revenue (if ROAS), and budget-limited impression share when available. If no matching ad account is connected and no table/export was provided, state clearly which platform(s) need to be connected (Meta Ads and/or Google Ads), offer `integration_connect()` when available (noting a team admin connects team ad accounts), or ask for a CSV/Excel export. Never invent budgets or metrics.
3. Exclude campaigns with missing conversion tracking or incomplete attribution windows from automatic cuts, and flag them explicitly.

## Compute a bounded reallocation with the helper

Run `python3 <skill-dir>/scripts/reallocate.py` with normalized JSON on stdin. Use integer currency minor units for `current_budget`, `spend`, optional `revenue`, and integer `target` (when `goal: "cpa"`; for `goal: "roas"`, pass target as a positive decimal such as `3.0`). `conversions` accepts fractional numbers (such as `12.5`). **Unit conversion**: the ads API returns whole currency units (e.g. `150.00` USD, `5000` JPY) and raw Google Ads exports may use `costMicros` (`1,000,000` micros = 1 whole unit); convert to integer minor units (`× 100` for 2-decimal currencies, `× 1` for zero-decimal currencies like JPY/KRW, `÷ 10,000` from `costMicros` for 2-decimal currencies) before calling the helper, then report back in whole units. **Budget types & shared budgets**: set `budget_type` to `"daily"` or `"lifetime"` and run `daily` and `lifetime` budgets in separate calls (never mix or sum daily and lifetime budgets). When campaigns share a budget, pass the same `shared_budget_id` on each member campaign so the helper counts that shared budget **once** instead of once per campaign. **Headroom ratio conversion**: Google Ads returns budget-lost impression share as a ratio (`0.35` = 35%); multiply by `100` (`35`) for `impression_share_lost_budget_pct`. If that percentage is known to be `0`, the helper holds the campaign unchanged (`keep-not-budget-limited`) instead of raising a budget that is not constrained; omit the field (`null`) when the platform does not report it (e.g. Meta Ads). Default `max_shift_pct` is `20` and `min_conversions` is `5`. Total recommended budget always equals total current budget (`budget_neutral: true`).

```json
{"goal":"cpa","target":2500,"max_shift_pct":20,"min_conversions":5,"campaigns":[{"id":"C1","name":"Brand Search","platform":"google","current_budget":10000,"spend":70000,"conversions":40,"impression_share_lost_budget_pct":35},{"id":"C2","name":"Lookalike Prospecting","platform":"meta","current_budget":20000,"spend":140000,"conversions":35},{"id":"C3","name":"New Test Campaign","platform":"meta","current_budget":5000,"spend":15000,"conversions":2,"learning_phase":true}]}
```

In the example (`target` CPA = 2500 minor units / `$25.00`), `C2` (`$40.00` CPA, donor) has up to `4000` (`−20%`) cut capacity and `C1` (`$17.50` CPA, recipient) has `2000` (`+20%`) headroom, so the helper shifts **2000** minor units (`$20.00/day`) from `C2` to `C1` while holding `C3` unchanged (`hold-learning`) and keeping total budget at **35000**.

## Return an actionable reallocation table

1. **Headline**: state the total budget shifted, from which campaign(s) to which campaign(s), the goal/target used, and confirm total budget stays unchanged.
2. **Campaign table**: show ID, name, platform, role (`donor`, `recipient`, `keep`, `hold-learning`, `hold-insufficient-data`), current budget, recommended budget, exact delta (`+/-` amount and `%`), observed CPA/ROAS, conversions, and rationale.
3. **Caveats & next step**: clearly note that incremental returns are not guaranteed linearly as budgets scale, flag any campaigns held due to low conversions or learning phase, and ask whether the user wants to apply any of these budget edits (which will prompt an approval card per live change).
