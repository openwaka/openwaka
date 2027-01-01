# Pinned AIsa Tools — Social Trend Radar

Verified with real calls on 2026-12-07 (X: 2026-12-23). Use these names and argument shapes directly with `aisa_quote()` and `aisa_run()` — **do not call `aisa_search()` first** unless a tool returns `invalid_arguments` or is unavailable. Prices are the observed per-call charge; always rely on the live quote.

Every JSON object below is **one entry inside the `calls` array**:
```json
{ "calls": [ { "tool": "get_reddit_subreddit", "arguments": { "subreddit": "ClaudeCode", "sort": "top", "timeframe": "week" } } ] }
```

`scripts/radar.py posts` reads the saved result files of every tool below.

## X (Twitter)

### `twitter.search` (~$0.028/call, up to 20 posts per page)
High-engagement posts in a window. `section`: `top` (default) or `latest`.
```json
{
  "tool": "twitter.search",
  "arguments": {
    "query": "(\"AI coding\" OR \"coding agent\" OR \"vibe coding\") min_faves:200 lang:en -filter:replies since:2026-11-30 until:2026-12-07",
    "section": "top"
  }
}
```
- Operators that work: `min_faves:N`, `lang:xx`, `-filter:replies`, `since:YYYY-MM-DD`, `until:YYYY-MM-DD` (exclusive), `OR`, quoted phrases, `-word`.
- Ambiguous names pull noise (`Cursor` matched animated mouse-cursor posts). Add context words or `-exclusions`.
- Page 2: pass the returned `next_cursor` as `cursor` when `has_more` is true.
- Returns `data.tweets[]` with `text`, `url`, `createdAt`, `isRetweet`, `author.handle` and `metrics` (`likes`, `replies`, `retweets`, `quotes`, `views`, `bookmarkCount`).

### `twitter.profiles.handle.tweets` (~$0.014/call) — watchlist mode
```json
{ "tool": "twitter.profiles.handle.tweets", "arguments": { "handle": "OpenAIDevs", "limit": 20 } }
```
- One call per account. Optional `includeReplies: true`, `cursor`. A page can hold fewer posts than `limit`.
- Returns `data.tweets[]` (same fields as above). Includes reposts and older posts; `radar.py` skips reposts and drops posts outside the window.
- If an account returns 0 tweets, report it, don't guess.

## Reddit

### `get_reddit_subreddit` (~$0.00188/call, 25 posts) — preferred
Top posts of one community in a window. `timeframe` requires `sort: "top"`.
```json
{ "tool": "get_reddit_subreddit", "arguments": { "subreddit": "vibecoding", "sort": "top", "timeframe": "week" } }
```
- `subreddit` is the bare name (no `r/`). `timeframe`: `day`, `week`, `month`, `year`, `all`.
- Returns `posts[]` with `title`, `selftext`, `subreddit`, `score`, `num_comments`, `created_utc`, `permalink`, `link_flair_text`. `url` can be an image or external link — build the thread link from `permalink` (the script does).

### `get_reddit_search` (~$0.00188/call, 25 posts) — discovery only
Site-wide search. Noisy: in testing most results for "AI coding agent" came from unrelated communities. Use one call to discover which subreddits matter, then use `get_reddit_subreddit`.
```json
{ "tool": "get_reddit_search", "arguments": { "query": "Claude Code", "sort": "top", "timeframe": "week", "limit": "25", "trim": "true" } }
```

### `get_reddit_post_comments` (~$0.00188/call)
```json
{ "tool": "get_reddit_post_comments", "arguments": { "url": "https://www.reddit.com/r/cursor/comments/1y9nv4d/rip_cursor_we_had_a_good_run/", "trim": true } }
```
- Returns `post` and `comments[]` (`body`, `score`, `created_utc`, `url`). It can return 0 comments for a busy thread; report "comments unavailable".

## YouTube

### `get_youtube_search` (~$0.0029/call, ~20 videos)
```json
{ "tool": "get_youtube_search", "arguments": { "engine": "youtube", "q": "AI coding agent", "gl": "us", "hl": "en", "sp": "EgIIAw==" } }
```
- `sp: "EgIIAw=="` limits to uploads from this week (16 of 16 results were in the window; without it most results were months or years old).
- Returns `videos[]` with `title`, `link`, `views`, `channel.title`, `published_time` (relative, e.g. "3d ago" — dates are approximate). No likes or comment counts.

## TikTok

### `tiktok.search` (~$0.014/call, 10 videos)
```json
{ "tool": "tiktok.search", "arguments": { "query": "AI coding", "datePosted": "this-week", "sortBy": "most-liked", "trim": true } }
```
- `datePosted`: `yesterday`, `this-week`, `this-month`, `last-3-months`, `last-6-months`, `all-time`. `sortBy`: `relevance`, `most-liked`, `date-posted`. Optional `region` (ISO-2).
- Returns `data.videos[]` with `caption`, `createdAt`, `url`, `stats` (`views`, `likes`, `comments`, `shares`, `saves`).

## Xiaohongshu (小红书)

### `get_tikhub_xiaohongshu_app_v2_search_notes` (~$0.01/call, 20 notes)
```json
{ "tool": "get_tikhub_xiaohongshu_app_v2_search_notes", "arguments": { "keyword": "AI编程", "sort_type": "time_descending" } }
```
- `sort_type`: `general`, `time_descending`, `popularity_descending`, `comment_descending`, `collect_descending`. `popularity_descending` returned all-time hits (0 of 20 inside a 7-day window); `time_descending` returned 20 of 20 inside it. For "hot this week", use `time_descending` (add `page: 2` if needed) and rank locally.
- Returns `data.data.items[].note` with `title`, `desc`, `liked_count`, `collected_count`, `comments_count`, `shared_count`, `timestamp`, `id`, `xsec_token`.

## Douyin (抖音)

### `get_tikhub_douyin_app_v3_fetch_hot_search_list` (~$0.001/call, ~50 terms)
Today's hot-search board — what the whole platform is searching, not topic-filtered.
```json
{ "tool": "get_tikhub_douyin_app_v3_fetch_hot_search_list", "arguments": {} }
```
- Returns `data.data.word_list[]` with `word` and `hot_value`. `radar.py` keeps them as `trend` rows dated the collection day.

## Output Handling
Large `aisa_run()` responses are saved to a workspace file and return its path plus a short summary. Never read the full file into chat. Pass the paths to `scripts/radar.py posts`, which accepts both Setall's saved `aisa_run` files and `aisa call --json` output, and sums the actual spend from them.

## Fallback Rule
If a pinned tool returns `invalid_arguments`, call `aisa_get_schema()` on that exact name once, re-quote and re-run. If a platform has no working tool, mark it **Not checked**.
