# Pinned AIsa Tools — Chinese Platform Content Research

Verified with real calls on 2026-12-08 (Beijing time). Use these names and argument shapes directly with `aisa_quote()` and `aisa_run()` — **do not call `aisa_search()` first** unless a tool returns `invalid_arguments` or is unavailable. Prices are the observed per-call charge; always rely on the live quote.

Every JSON object below is **one entry inside the `calls` array**. Pass only `tool` and `arguments` — no `call_id` or other keys:
```json
{ "calls": [ { "tool": "get_tikhub_zhihu_web_fetch_article_search_v3", "arguments": { "keyword": "露营", "time_interval": "a_week", "sort": "upvoted_count" } } ] }
```

`scripts/cn_content.py posts` reads the saved result files of every tool below. Search with the exact Chinese keyword the user named; add a second keyword only for a clear synonym (e.g. 露营 / 野营), never a broader topic.

## Stage 1 — search (one batch, one call per platform)

### Xiaohongshu (小红书): `get_tikhub_xiaohongshu_app_v2_search_notes` (~$0.01/call, 20 notes)
```json
{ "tool": "get_tikhub_xiaohongshu_app_v2_search_notes", "arguments": { "keyword": "露营", "sort_type": "popularity_descending", "time_filter": "一周内" } }
```
- `time_filter` takes literal Chinese values: `不限`, `一天内`, `一周内`, `半年内`. With `一周内` + `popularity_descending`, 20 of 20 notes were inside the 7-day window and ranked by likes. For a window longer than a week use `半年内` and let the script drop older notes.
- Page 2: `page: 2` plus `search_id` / `search_session_id` from the first response.
- Returns `data.data.items[].note` with `id`, `xsec_token`, `title`, `desc`, `liked_count`, `collected_count`, `comments_count`, `shared_count`, `timestamp`, `user.nickname`, `user.red_official_verified`.

### WeChat official-account articles (公众号): `post_tikhub_wechat_search_v2_fetch_search` (~$0.01/call, ~36 articles)
```json
{ "tool": "post_tikhub_wechat_search_v2_fetch_search", "arguments": { "body": { "keyword": "露营", "business_type": "article", "publish_time": "week", "sort": "hot", "raw": false } } }
```
- `publish_time`: `all`, `day`, `week`, `half_year`. `sort`: `default`, `latest`, `hot`. Page 2: pass the returned `cursor` (offset alone returns page 1 again).
- Returns `data.items[]` with `title`, `desc` (highlight tags stripped by the script), `doc_url`, `timestamp`, `source.title` (the official account) and `source.tag[]` holding the read count as shown (`阅读 1.6万`). No likes or comments: WeChat rows are ranked by reads, and the rounded figure is kept as shown.
- Results default to a Beijing location; local news accounts are common.

### Zhihu (知乎): `get_tikhub_zhihu_web_fetch_article_search_v3` (~$0.001/call, ~20 results)
```json
{ "tool": "get_tikhub_zhihu_web_fetch_article_search_v3", "arguments": { "keyword": "露营", "time_interval": "a_week", "sort": "upvoted_count" } }
```
- Despite the name it returns answers, articles and questions. `time_interval`: `a_day`, `a_week`, `a_month`, `three_months`, `half_a_year`, `a_year`. `sort`: empty (relevance), `upvoted_count`, `created_time`.
- Returns `data.data[].object` with `type`, `id`, `question.id/name`, `title`, `excerpt`, `voteup_count`, `comment_count`, `favorites_count`, `created_time`, `author.name`. Questions carry no date and are kept out of the counts; a week of Zhihu on a consumer topic is thin (11 dated answers/articles for 露营).

### Weibo (微博): `get_tikhub_weibo_app_fetch_search_all` (~$0.001/call, ~12 posts)
```json
{ "tool": "get_tikhub_weibo_app_fetch_search_all", "arguments": { "query": "露营", "search_type": 1 } }
```
- No date filter; the script drops posts outside the window. `search_type`: `1` all, `61` real-time, `60` trending.
- Posts sit inside nested cards; the script finds every object with `mblogid` and reads `created_at`, `text`, `attitudes_count`, `comments_count`, `reposts_count`, `user.screen_name`, `user.verified_type` (1–7 = organization, blue V).
- Keyword search is noisy: posts that only mention the word in a hashtag or not at all come back. Leave them in **Other**.
- Not used: `get_tikhub_weibo_web_v2_fetch_advanced_search` returned every like/comment/repost count as 0.

### Bilibili (B站): `get_tikhub_bilibili_web_fetch_general_search` (~$0.001/call, 20 videos)
```json
{ "tool": "get_tikhub_bilibili_web_fetch_general_search", "arguments": { "keyword": "露营", "order": "click", "page": 1, "page_size": 20, "pubtime_begin_s": 1796054400, "pubtime_end_s": 1796745599 } }
```
- `pubtime_begin_s` / `pubtime_end_s` are 10-digit Unix seconds; compute them for 00:00:00 and 23:59:59 Beijing time of the window with Python, never by hand. `order`: `totalrank`, `click` (most played), `pubdate`, `dm`, `stow`.
- Returns `data.data.result[]` with `bvid`, `title`, `author`, `pubdate`, `play`, `like`, `review` (comments), `favorites`, `video_review` (danmaku).

## Stage 2 — comments on the top items (one batch, optional)

### `get_tikhub_xiaohongshu_app_v2_get_note_comments` (~$0.01/call, ~10 comments)
```json
{ "tool": "get_tikhub_xiaohongshu_app_v2_get_note_comments", "arguments": { "note_id": "<note id from stage 1>", "sort_strategy": "like_count" } }
```
- Returns `data.data.comments[]` with `content`, `like_count`, `sub_comment_count`, `time`, `note_id`.

### `get_tikhub_bilibili_web_fetch_video_comments` (~$0.001/call, 20 comments)
```json
{ "tool": "get_tikhub_bilibili_web_fetch_video_comments", "arguments": { "bv_id": "<bvid from stage 1>" } }
```
- Returns `data.data.replies[]` with `content.message`, `like`, `rcount`, `ctime`.

## Not available
- **Douyin (抖音) keyword search**: `post_tikhub_douyin_search_fetch_video_search_v5` failed twice with `provider_unavailable` (not charged) and `post_tikhub_douyin_search_fetch_general_search_v3` returned no items while charging $0.01. Do not call them; report Douyin as **Not checked**.
- **WeChat article comments**: `post_tikhub_wechat_mp_v2_fetch_article_comments` returned 0 comments (`empty_reason: no_result`) on the most-read article and still charged $0.01. Skip it.

## Output Handling
Large `aisa_run()` responses are saved to a workspace file and return its path plus a short summary. Never read the full file into chat. Pass the paths to `scripts/cn_content.py posts`, which accepts both Setall's saved `aisa_run` files and `aisa call --json` output and sums the actual spend from them.

## Fallback Rule
If a pinned tool returns `invalid_arguments`, call `aisa_get_schema()` on that exact name once, re-quote and re-run. If a platform still has no working tool, mark it **Not checked**.
