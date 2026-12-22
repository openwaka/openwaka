# Pinned AIsa Tools — Influencer Discovery & Outreach

Use these verified AIsa MCP tool names directly with `aisa_quote()` and `aisa_run()` — **do not call `aisa_search()` first** unless a tool returns `invalid_arguments` or is unavailable.

Every JSON object below is **one entry inside the `calls` array** passed to `aisa_quote` and `aisa_run`, e.g.:
```json
{
  "calls": [
    {
      "tool": "post_waveinflu_ai_search",
      "arguments": {
        "body": { "query": "Japan skincare routine creator", "platform": "tiktok", "filters": { "regions": ["JP"] }, "limit": 20 }
      }
    }
  ]
}
```

## 1. Discovery Tools

### `post_waveinflu_ai_search` (Primary global creator search, approx. $0.03–$0.06/call)
Start YouTube sourcing here. Filter before paying for individual lookups. This example finds individual creators in Brazil.
```json
{
  "tool": "post_waveinflu_ai_search",
  "arguments": {
    "body": {
      "platform": "youtube",
      "query": "rotina de cuidados com a pele",
      "limit": 20,
      "filters": {
        "regions": ["BR"],
        "languages": ["pt"],
        "creatorTypes": ["solo_creator"],
        "minFollowers": 10000,
        "maxFollowers": 100000,
        "minPlayCount": 10000
      }
    }
  }
}
```
- `platform` enum: `"instagram"`, `"tiktok"`, `"youtube"`.
- For Simplified Chinese use `zh-Hans`. Region tags such as `zh-cn` are rejected. Other filters include `maxPlayCount`, `playCountMetric`, `genders` and `faceVisibilities`.
- Read `data.data.items[]` or `data.items[]`. Fields include `id`, `username`, `fullName`, `biography`, `email`, `followerCount`, `region`, `language`, `averagePlayCount`, `medianPlayCount`, `averageEngagementRate`, `medianEngagementRate`, `faceVisibility` and `profileUrl` or `url`. Keep the original case of channel IDs for lookups.

### `task_creators.search` (Unified multi-source search, per delivered item)
Use for US/UK cross-source creator discovery or Chinese platforms (`douyin`, `xiaohongshu`, `bilibili`).
```json
{
  "tool": "task_creators.search",
  "arguments": {
    "body": {
      "input": {
        "platform": "youtube",
        "query": "AI productivity tools for founders",
        "creator_countries": ["US"],
        "followers_min": 10000,
        "followers_max": 200000,
        "limit": 15
      }
    }
  }
}
```
- `platform` enum: `"instagram"`, `"tiktok"`, `"youtube"`, `"douyin"`, `"xiaohongshu"`, `"bilibili"`.
- **Important V1 constraint**: `creator_countries` only accepts `["US"]` or `["GB"]` (`maxItems: 1`). For all other countries, either omit `creator_countries` or use `post_waveinflu_ai_search`.

### `post_fastmoss_apis_v1_fastmoss_creator_rank_topecommerce` (TikTok Shop GMV ranking, approx. $0.03/call)
Use specifically for TikTok Shop e-commerce / affiliate creators ranked by sales/GMV.
- Call `aisa_get_schema()` on this tool once before first use if you need exact `date_info` / `creator_category_id` values for the target region.

## 2. Seed-to-Similar Expansion

### `post_waveinflu_similar_creators` (approx. $0.12/call)
```json
{
  "tool": "post_waveinflu_similar_creators",
  "arguments": {
    "body": {
      "platform": "tiktok",
      "target_account": "seed_handle_without_at",
      "limit": 15
    }
  }
}
```

### `influencersclub.creators-similar` (approx. $0.03/call)
Cheaper alternative for finding creators similar to a known reference account. Call `aisa_get_schema()` once if passing extra filters beyond `body.paging.limit`.

## 3. Verification & Email Enrichment (Shortlisted Candidates Only)

### `post_waveinflu_email_lookup` (approx. $0.002/call)
```json
{
  "tool": "post_waveinflu_email_lookup",
  "arguments": {
    "body": {
      "profile_url": "https://www.youtube.com/@creator_handle"
    }
  }
}
```

Use a full YouTube `/channel/UC...` or `/@handle` URL, TikTok URL or Instagram URL. Read `data.email.{status, value, source}` (sometimes nested under `data.data`). For `found`, keep the address and label it `Verified in creator database (bio_email)` or `Found in creator database (across_platform, unverified)` according to its source. Exclude cross-platform matches from verified totals. Map `missing` and `not_found` to `Not public`.

### `influencersclub.creators-enrich-profile`
```json
{
  "tool": "influencersclub.creators-enrich-profile",
  "arguments": {
    "body": {
      "platform": "youtube",
      "handle": "@creator_handle",
      "email_required": "preferred"
    }
  }
}
```
Use `"preferred"` for a profile even without email or `"must_have"` when email is required. For YouTube pass a full profile URL or `@handle`. Never pass a bare `UC...` ID because this tool lowercases it. Read `data.result` for `email`, `email_status`, `email_type`, business and creator flags and `links_in_bio`. The nested `youtube` profile includes `id`, `custom_url`, `link`, `subscriber_count`, `avg_views`, `engagement_percent` and `most_recent_post_date`.

### `crawl4ai.tiktok-user-profile` (approx. $0.0006/call — ultra-cheap TikTok stats check)
```json
{
  "tool": "crawl4ai.tiktok-user-profile",
  "arguments": {
    "body": {
      "username": "creator_handle"
    }
  }
}
```

### `influencersclub.creators-enrich-raw` (approx. $0.018/call — cross-platform raw profile)
```json
{
  "tool": "influencersclub.creators-enrich-raw",
  "arguments": {
    "body": {
      "platform": "instagram",
      "handle": "creator_handle"
    }
  }
}
```

### `web.markdown` (approx. $0.014/call — cross-check Linktree / bio website)
```json
{
  "tool": "web.markdown",
  "arguments": {
    "url": "https://creator-website.example"
  }
}
```

## Output Handling (Keep Raw Data Out of Context)
Use saved `aisa_run()` files directly. Read only the digest. Quote the exact calls in the same turn before each run (up to 20 calls per batch).

```sh
# Preview the pool. On later rounds add --exclude-file drafts/creators-seen.json.
python3 <skill-dir>/scripts/creators.py parse discovery.json --platform youtube --min-followers 10000 --max-followers 100000 -o drafts/pool.json
# Combine this round's results once, after enrichment.
python3 <skill-dir>/scripts/creators.py parse discovery.json lookups.json --platform youtube --min-followers 10000 --max-followers 100000 --state-file drafts/creators-seen.json -o drafts/creators.json --xlsx-spec drafts/spec.json
python3 <skill-dir>/references/build_xlsx.py drafts/spec.json outputs/influencer-shortlist.xlsx
```

- Use the actual file paths and brief's bounds. Add `--min-avg-views`, `--max-age-days` or `--require-email` only as needed. Unknown metrics fail active bounds. Email presence alone does not verify an address. `--limit` caps digest lines only. Select the requested number of rows and add screening notes, cost and localized labels to the spec before building the workbook.
- `--collected YYYY-MM-DD` records the collection date. `--reference-date YYYY-MM-DD` sets the comparison date for ISO timestamps (defaults to collection day). Relative months and years approximate 30 and 365 days. Unknown dates stay unknown.
- `--exclude-file` reads a JSON list of keys, handles, IDs or URLs without changing it. `--state-file` reads and updates canonical keys for kept creators across rounds. Use a single writer. Keep preview and final parsing separate so this round's enrichment can still join discovery.

## Fallback Rule
If any pinned tool returns `invalid_arguments`, call `aisa_get_schema()` on that exact tool name once to inspect the updated parameter schema, re-quote with `aisa_quote()`, and re-run. Never fall back to guessing data.
