---
name: wasted-search-terms
description: Audit Google Ads search terms to find queries wasting spend with zero conversions or CPA far above target, group repeated waste words, and propose negative keywords. Use for "which Google search terms are wasting money?", search term cleanup, negative keyword review, 浪费的搜索词, 否词排查, or 搜索词浪费分析. For competitor ads use ad-library-spy.
allowed-tools: integration_search integration_describe integration_execute integration_connect bash read_file write_file publish_doc send_file schedule_task
metadata:
  waka-connectors: google_ads
---

# Wasted Google Ads search terms

Find search queries spending budget without converting (or converting far above target CPA), surface repeated waste themes (n-grams), and produce a clean negative-keyword recommendation list.

**Read-only**: recommend exact or phrase negative keywords and scope (campaign vs ad group) only; never add negative keywords or modify campaigns on your own. Any live change requires explicit user confirmation and the normal `integration_execute()` approval card. Default to a concise inline review; honor explicit requests for a file, Waka Doc, or recurring weekly cleanup via `publish_doc()`, `send_file()`, or `schedule_task()` with normal approvals.

## Gather search term data

1. Confirm the date range (typically last 14–30 days to avoid overreacting to 1-day noise), currency, target CPA (if the user has one), and campaigns in scope.
2. **Connected Google Ads account**: call `integration_search()` with `source: "ads"` and `platform: "google"` to list connected Google Ads accounts and read operations, then `integration_describe()` and read-only `integration_execute()` to pull the search terms report. If no Google Ads account is connected and no search-term CSV/Excel export was provided, state clearly that **Google Ads** needs to be connected, offer `integration_connect()` when available (noting a team admin connects team ad accounts), or ask for a search-terms export. Never invent queries or spend figures.
3. Note that Google Ads hides very low-volume queries under "Other search terms" — keep that excluded gap explicit rather than guessing what sits inside it.

## Score wasted spend with the helper

Run `python3 <skill-dir>/scripts/search_terms.py` with normalized JSON on stdin. Use integer currency minor units for `spend` (and optional `target_cpa` / `zero_conv_min_spend`), integer counts for `impressions` and `clicks`, and non-negative numbers (fractional allowed, such as `12.5`) for `conversions`. **Unit conversion**: Google Ads search-term responses often return `costMicros` (`1,000,000` micros = 1 whole currency unit), while summary endpoints return whole units (e.g. `12.50` USD, `5000` JPY); convert to integer minor units (`÷ 10,000` from `costMicros` or `× 100` from whole units for 2-decimal currencies like USD/EUR/BRL; `÷ 1,000,000` from `costMicros` or `× 1` from whole units for zero-decimal currencies like JPY/KRW) before calling the helper, then report back in whole units. If `target_cpa` is omitted, the helper derives a benchmark CPA from total spend divided by total conversions. **Zero-conversion accounts**: if total conversions are `0` and neither `target_cpa` nor `zero_conv_min_spend` is supplied, the helper flags nothing (`status: "uncalibrated_no_conversions"`) — tell the user conversion tracking may be missing or ask for a target CPA / spend cutoff instead of labeling all spend as waste. Duplicate rows for the same `(term, campaign, ad_group)` are summed before judging. N-grams preserve Unicode accented letters (Portuguese, German, etc.); unspaced Chinese queries are not word-segmented into individual words by the n-gram grouper.

```json
{"target_cpa":2500,"min_clicks":5,"terms":[{"term":"crm software free download","campaign":"Search - Core","ad_group":"CRM","impressions":800,"clicks":30,"spend":6000,"conversions":0},{"term":"crm jobs remote","campaign":"Search - Core","ad_group":"CRM","impressions":500,"clicks":15,"spend":3500,"conversions":0},{"term":"b2b crm pricing","campaign":"Search - Core","ad_group":"CRM","impressions":600,"clicks":40,"spend":8000,"conversions":4},{"term":"free crm tutorial","campaign":"Search - Core","ad_group":"CRM","impressions":400,"clicks":10,"spend":2000,"conversions":0}]}
```

In the example (`target_cpa` = 2500 minor units / `$25.00`), two zero-conversion terms exceed `$25.00` spend (`"crm software free download"` at `$60.00` and `"crm jobs remote"` at `$35.00`), totaling **9500** minor units (`$95.00`, **48.72%** of total `$195.00` spend). `"free crm tutorial"` (`$20.00`) stays below the single-term threshold yet reinforces `"free"` as a repeated waste word across zero-conversion queries.

## Return a negative-keyword action list

1. **Headline**: state total analyzed search-term spend, flagged wasted spend (exact amount and % share), and the top 3–5 waste themes.
2. **Term table**: list flagged terms sorted by spend descending, with campaign, ad group, clicks, spend, conversions, CPA (or "0 conv"), reason (`zero_conversion_waste` / `high_cpa_waste`), and suggested negative match type (`[exact]` for specific bad queries, `"phrase"` for repeated irrelevant themes — flag any broad word that could block converting queries).
3. **N-gram themes**: summarize repeated 1–2 word waste patterns from zero-conversion queries with query count and combined spend, explicitly checking whether any converting terms contain that word before recommending a phrase negative.
4. State any missing data (no conversion tracking, zero conversions across the file, or excluded "Other search terms") explicitly.
