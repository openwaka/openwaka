# Pinned AIsa Tools — Voice of Customer Miner

Verified with real calls on 2026-12-07. Use these names and argument shapes directly with `aisa_quote()` and `aisa_run()` — **do not call `aisa_search()` first** unless a tool returns `invalid_arguments` or is unavailable. Prices are the observed per-call charge; always rely on the live quote (some quotes are upper bounds well above the charge).

Every JSON object below is **one entry inside the `calls` array**, with only `tool` and `arguments`:
```json
{ "calls": [ { "tool": "google-play.reviews", "arguments": { "product_id": "com.duolingo", "gl": "us", "hl": "en", "sort_by": 2, "num": 199 } } ] }
```

`scripts/voc.py items` reads the saved result files of every review and comment tool below (lookup tools return no items and are skipped).

## Finding ids (only when the user gave none)

### `google-play.search-apps` (~$0.00015/call)
```json
{ "tool": "google-play.search-apps", "arguments": { "q": "Duolingo", "gl": "us", "hl": "en" } }
```
- The exact app is usually in `app_highlight` (`title`, `product_id`); similar apps follow in `organic_results[].items[]` (`title`, `product_id`). Check the title matches the name the user gave.

### `apple-app-store.search-apps` (~$0.00015/call)
```json
{ "tool": "apple-app-store.search-apps", "arguments": { "term": "Duolingo", "country": "us", "num": 3 } }
```
- Returns `organic_results[]` with `title` and numeric `id` (pass it as the string `product_id`).

### `serper.google-serp-maps` (~$0.003/call)
```json
{ "tool": "serper.google-serp-maps", "arguments": { "body": { "q": "Blue Bottle Coffee Hayes Valley San Francisco", "hl": "en" } } }
```
- Returns `places[]` with `title`, `address`, `rating`, `ratingCount`, `placeId`, `cid`, `fid`. Chains return several branches: match the address to the one the user meant.

## App reviews

### `google-play.reviews` (~$0.00015/call, up to 199 reviews)
```json
{ "tool": "google-play.reviews", "arguments": { "product_id": "com.duolingo", "gl": "us", "hl": "en", "sort_by": 2, "num": 199 } }
```
- `sort_by`: `1` most relevant, `2` newest, `3` by rating. Optional `rating` (1–5) returns only that star level. Next page: pass the `next_cursor` from the result's pagination block as `aisa_cursor`.
- Returns `reviews[]` with `id`, `rating`, `snippet`, `likes`, `iso_date`, `version`; `title` is the reviewer's name (`voc.py` drops it).
- Busy apps fill 199 newest reviews within a day; say so instead of calling it "this month".

### `apple-app-store.reviews` (~$0.00015/call, 25 reviews per page)
```json
{ "tool": "apple-app-store.reviews", "arguments": { "product_id": "570060128", "country": "us", "sort": "mostrecent", "page": 1 } }
```
- `sort`: `mostrecent` or `mosthelpful`. One call per `page` (1, 2, 3 …) in the same batch.
- Returns `reviews[]` with `id`, `rating`, `title`, `text`, `review_date` ("Dec 06, 2026"), `reviewed_version`; `search_information.total_page_count`.

## Product reviews (Amazon)

### `crawl4ai.amazon-product-reviews` (~$0.00015/call, recent reviews)
```json
{ "tool": "crawl4ai.amazon-product-reviews", "arguments": { "body": { "product": "B0D1XD1ZV3", "limit": 10 } } }
```
- `product` is the ASIN. Returns `rows[]` with `asin`, `rating`, `title`, `text`, `date`, `verified`.

### `amazon.get-product-top-reviews` (~$0.015/call, 10 most helpful reviews)
```json
{ "tool": "amazon.get-product-top-reviews", "arguments": { "body": { "asin": "B0D1XD1ZV3", "country": "US" } } }
```
- Returns `data.reviews[]` with `review_id`, `review_star_rating`, `review_title`, `review_comment`, `review_date_iso`, `helpful_votes`, `is_verified_purchase`, `reviewed_product_variant`, `review_link`, `product_title`, and `data.rating_distribution` — the **percent** of ratings per star, not counts.
- Top reviews can be years old; use it for "what the most helpful reviews say", and `crawl4ai.amazon-product-reviews` for recent ones.

## Place reviews (Google Maps)

### `serper.google-serp-reviews` (~$0.001/call, 20 reviews per page)
```json
{ "tool": "serper.google-serp-reviews", "arguments": { "body": { "placeId": "ChIJSy28upiAhYARkoxpzFnW7b4", "sortBy": "newest", "hl": "en" } } }
```
- Supply `placeId`, `cid` or `fid` from the Maps lookup. `sortBy`: `mostRelevant`, `newest`, `highestRating`, `lowestRating`. Next page: `nextPageToken`.
- Returns `reviews[]` with `id`, `rating`, `snippet`, `isoDate`, `likes`, `link`. Star-only reviews have no text and are skipped by `voc.py` (in testing, 4 of 20).

## Community comments

### `get_reddit_subreddit` (~$0.00188/call, 25 posts)
```json
{ "tool": "get_reddit_subreddit", "arguments": { "subreddit": "duolingo", "sort": "top", "timeframe": "month" } }
```
- Top threads of the product's community; `voc.py` keeps each post's flair (e.g. `[Constructive Criticism]`, `[Duolingo News]`) in front of the text so the brand's own posts can be themed as `brand`. Pick the threads with the most `num_comments` for comments.

### `get_reddit_post_comments` (~$0.00188/call, ~20–25 top-level comments)
```json
{ "tool": "get_reddit_post_comments", "arguments": { "url": "https://www.reddit.com/r/duolingo/comments/1xyj9eg/can_we_please_opt_out/", "trim": true } }
```
- Returns `post` (`id`, `title`, `num_comments`) and `comments[]` (`id`, `body`, `score`, `created_utc`, `url`). It returned 0 comments for one busy thread in testing; report "comments unavailable".

### `tiktok.videos.comments` (~$0.014/call, ~30 comments)
```json
{ "tool": "tiktok.videos.comments", "arguments": { "url": "https://www.tiktok.com/@duolingo/video/7715188932283059486", "trim": true } }
```
- Returns `data.comments[]` (`id`, `text`, `likes`, `replyCount`, `createdAt`) and `data.totalComments`. No video id in the result: label it with `--name '#N=…'`. To find a brand's videos first: `tiktok.search` (`query`, `datePosted`, `sortBy: "most-liked"`, `trim: true`, ~$0.014).

### `youtube.videos.comments` (~$0.014/call, 20 comments)
```json
{ "tool": "youtube.videos.comments", "arguments": { "url": "https://www.youtube.com/watch?v=<id>", "order": "top" } }
```
- `order`: `top` or `newest`. Returns `data.comments[]` (`id`, `text`, `likeCount`, `replyCount`, `createdAt`). Label with `--name '#N=…'`.

### `get_tikhub_xiaohongshu_app_v2_get_note_comments` (~$0.01/call, 10 comments)
```json
{ "tool": "get_tikhub_xiaohongshu_app_v2_get_note_comments", "arguments": { "note_id": "6b09f0ca000000002a02859e", "sort_strategy": "like_count" } }
```
- `sort_strategy`: `like_count` or `latest_v2`; `share_text` (a xiaohongshu.com or xhslink link) works instead of `note_id`. Returns `data.data.comments[]` (`id`, `content`, `like_count`, `time`) and `comment_count`. To find notes: `get_tikhub_xiaohongshu_app_v2_search_notes` (`keyword`, `sort_type`, ~$0.01) returns `data.data.items[].note.id`.

## Not pinned
Instagram post comments and Trustpilot were not verified with a real call. If asked, use `aisa_search()` once, quote, and mark the result as from an unpinned tool.

## Output Handling
Large `aisa_run()` responses are saved to a workspace file and return its path plus a short summary. Never read the full file into chat. Pass the paths to `scripts/voc.py items`, which accepts both Setall's saved `aisa_run` files and `aisa call --json` output, and sums the actual spend from them.

## Fallback Rule
If a pinned tool returns `invalid_arguments`, call `aisa_get_schema()` on that exact name once, re-quote and re-run. If a source has no working tool, mark it **Not checked**.
