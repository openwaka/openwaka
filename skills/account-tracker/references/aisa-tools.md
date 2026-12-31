# Pinned AIsa Tools — Account Tracker

Verified with real calls on 2026-12-07. Use these names and argument shapes directly with `aisa_quote()` and `aisa_run()` — **do not call `aisa_search()` first** unless a tool returns `invalid_arguments` or is unavailable. Prices are the observed per-call charge; always rely on the live quote.

Every JSON object below is **one entry inside the `calls` array** (no other keys):
```json
{ "calls": [ { "tool": "crawl4ai.instagram-user-profile", "arguments": { "body": { "username": "lululemon" } } } ] }
```

`scripts/tracker.py digest` reads the saved result files of every tool below and ignores any other tool.

## Stage 1 — profiles and account lookup

### `crawl4ai.instagram-user-profile` (~$0.0009/call)
```json
{ "tool": "crawl4ai.instagram-user-profile", "arguments": { "body": { "username": "lululemon" } } }
```
- Returns `rows[0]` with `username`, `full_name`, `followers`, `following`, `posts`, `is_verified`, `is_private`, `profile_url`, `bio_links`.

### `crawl4ai.tiktok-user-profile` (~$0.0006/call)
```json
{ "tool": "crawl4ai.tiktok-user-profile", "arguments": { "body": { "username": "lululemon" } } }
```
- Returns `rows[0]` with `username`, `nickname`, `followers`, `likes`, `videos`, `verified`, `sec_uid`, `url`.
- A missing account returns 0 rows and a `meta.warnings` line ("no account @…"). Guessed handles can also hit an unrelated user (`Vu Ori`, 1 follower) — check name and `verified`.

### `crawl4ai.youtube-channel-profile` (~$0.0009/call)
```json
{ "tool": "crawl4ai.youtube-channel-profile", "arguments": { "body": { "channel": "@lululemon" } } }
```
- Returns `rows[0]` with `handle`, `title`, `channel_id`, `subscribers` (rounded by YouTube: `subscribers_text` "309K subscribers"), `videos`, `verified`, `links` (often the brand's Instagram/TikTok).
- Handles are case-insensitive. A wrong handle returns 0 rows ("no channel … (404)") or a stranger's channel with a handful of subscribers.

### `get_tikhub_xiaohongshu_app_v2_search_users` (~$0.01/call) — find an account id by name
```json
{ "tool": "get_tikhub_xiaohongshu_app_v2_search_users", "arguments": { "keyword": "lululemon" } }
```
- Returns `data.data.users[]` with `id`, `name`, `red_id`, `sub_title` ("粉丝 31.6万", rounded), `red_official_verified`. Store accounts with the brand name also appear (`lululemon深圳KKMALL店`); pick the `red_official_verified: true` brand account.

### `get_tikhub_xiaohongshu_app_v2_get_user_info` (~$0.01/call) — exact followers on repeat runs
```json
{ "tool": "get_tikhub_xiaohongshu_app_v2_get_user_info", "arguments": { "user_id": "5b3340c211be10137cbca836" } }
```
- Returns `data.data` with `userid`, `nickname`, `red_id`, `fans` (exact), `follows`, `red_official_verified`.

### `post_tikhub_douyin_search_fetch_user_search_v2` (~$0.001/call) — find a sec_user_id by name
```json
{ "tool": "post_tikhub_douyin_search_fetch_user_search_v2", "arguments": { "body": { "keyword": "lululemon" } } }
```
- Returns `data.data.user_list[]` with `user_id` (this is the `sec_user_id`, `MS4wLjABAAAA…`), `nick_name`, `fans_cnt`, `publish_cnt`. No verification flag: pick the brand-name match with the most followers and confirm with the profile call.

### `get_tikhub_douyin_app_v3_handler_user_profile` (~$0.001/call) — followers on repeat runs
```json
{ "tool": "get_tikhub_douyin_app_v3_handler_user_profile", "arguments": { "sec_user_id": "MS4wLjABAAAAYbp1MI-hj6g2T84904znnv861iPLqjmBkM1srFo_b5pjtDNOCP51hIYMfK11gv3Q" } }
```
- Returns `data.user` with `nickname`, `unique_id`, `sec_uid`, `follower_count`, `aweme_count`, `enterprise_verify_reason` (e.g. 旗舰店账号).

## Stage 2 — recent posts

### `crawl4ai.instagram-user-posts` (~$0.0009/call, up to 12 posts)
```json
{ "tool": "crawl4ai.instagram-user-posts", "arguments": { "body": { "username": "lululemon", "limit": 12 } } }
```
- Returns `rows[]` with `owner`, `taken_at` (ISO), `kind` (`carousel`, `reel`, …), `caption`, `likes`, `comments`, `url`. No view counts.
- Without a login Instagram shows only the latest 12 posts and no next page (`partial: true`) — enough for a weekly window of a brand posting daily; say so if an account posts more.

### `crawl4ai.tiktok-user-videos` (~$0.0005/call, 20 videos)
```json
{ "tool": "crawl4ai.tiktok-user-videos", "arguments": { "body": { "account": "lululemon", "limit": 20 } } }
```
- Returns `rows[]` with `author.username`, `created_at` (ISO), `description`, `stats` (`plays`, `likes`, `comments`, `shares`, `saves`), `url`, plus `next_cursor`.
- Avoid `tiktok.profiles.handle.videos`: it quoted $0.686/call.

### `youtube.channels.videos` (~$0.014/call, 30 videos)
```json
{ "tool": "youtube.channels.videos", "arguments": { "handle": "lululemon", "sortBy": "latest" } }
```
- `handle` without `@` (or `channelId`). Returns `data.videos[]` with `channelTitle`, `publishedAt` (exact ISO time), `title`, `viewCount`, `likeCount`, `commentCount`, `url`.
- The cheaper `crawl4ai.youtube-channel-videos` only gives relative dates ("13 days ago") and views; don't use it for windows.

### `get_tikhub_xiaohongshu_app_v2_get_user_posted_notes` (~$0.01/call, 20 notes)
```json
{ "tool": "get_tikhub_xiaohongshu_app_v2_get_user_posted_notes", "arguments": { "user_id": "5b3340c211be10137cbca836" } }
```
- Returns `data.data.notes[]` with `id`, `display_title`, `desc`, `create_time` (epoch seconds), `type` (`normal`, `video`), `likes`, `collected_count`, `comments_count`, `share_count`, `sticky` (pinned), `user.userid`. Page 2: `cursor` = last note's `cursor`.

### `get_tikhub_douyin_app_v3_fetch_user_post_videos` (~$0.001/call, ~20 videos)
```json
{ "tool": "get_tikhub_douyin_app_v3_fetch_user_post_videos", "arguments": { "sec_user_id": "MS4wLjABAAAAYbp1MI-hj6g2T84904znnv861iPLqjmBkM1srFo_b5pjtDNOCP51hIYMfK11gv3Q" } }
```
- Returns `data.aweme_list[]` with `aweme_id`, `desc`, `create_time` (epoch seconds), `statistics` (`digg_count`, `comment_count`, `share_count`, `collect_count`; `play_count` is 0), `is_top`, `author.sec_uid`. If the latest videos are missing, retry once with `"channel": "lite"`.

## Output Handling
Large `aisa_run()` responses are saved to a workspace file and return its path plus a short summary. Never read the full file into chat. Pass every Stage 1 and Stage 2 path to `scripts/tracker.py digest`, which accepts both Setall's saved `aisa_run` files and `aisa call --json` output and sums the actual spend from them.

## Fallback Rule
If a pinned tool returns `invalid_arguments`, call `aisa_get_schema()` on that exact name once, re-quote and re-run. If a platform has no working tool, mark its accounts **Not checked**.
