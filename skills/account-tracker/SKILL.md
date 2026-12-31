---
name: account-tracker
description: Track a list of competitor, brand or creator accounts on Instagram, TikTok, YouTube, Xiaohongshu (小红书) or Douyin (抖音) with built-in AIsa social data — what each account posted since the last check, which posts beat that account's usual engagement, and whose followers are growing — then deliver a Setall Doc and an Excel tracker, once or as a weekly or daily digest. Use for "watch these accounts", "track my competitors' Instagram/TikTok", "what did these brands post this week", "which posts outperformed", "who is growing", "竞品账号追踪", "盯一下这几个达人", or a recurring account digest. X (Twitter) watchlists belong to social-trend-radar.
allowed-tools: aisa_quote aisa_run aisa_get_schema aisa_search bash write_file read_file publish_doc send_file
---

# Competitor & Creator Account Tracker

Turn a list of accounts into a short, evidence-backed read of what each one posted, what outperformed, and who is growing — no social-account OAuth required. Every count, median and ranking comes from `scripts/tracker.py`.

Read `references/aisa-tools.md` for pinned AIsa tool names, argument shapes and platform caveats. `scripts/tracker.py` normalizes results, computes per-account stats and writes the workbook spec and a snapshot; `references/build_xlsx.py` writes the `.xlsx`.

X (Twitter) accounts are not tracked here: use `social-trend-radar` (watchlist mode) for them.

## Budget & Scope

- **Hard user caps**: A stated account list, platform list, window or USD cap is a ceiling.
- **Delivery.** By default, build the Excel workbook on disk regardless of item count. Publish a Setall Doc with `publish_doc()`, passing the workbook path in `attachments`. Do not also call `send_file()` in chat by default. Use `send_file()` only for “no doc”, “file only”, an explicit request for the file in chat, or if `publish_doc()` fails, is unavailable, or returns `requesterCannotOpenTeamDoc: true`. “Chat only” skips both. “No file” skips building and attaching data files but keeps the Doc unless excluded. For “no doc”, “file only” or “Excel only”, skip the Doc and send the workbook in chat unless excluded. On scheduled runs, check for new results before running `build_xlsx.py`.
- **Defaults when unspecified**: window = last `7` days (since the previous run for scheduled digests); up to `20` account-platform pairs; max `$0.20` AIsa spend per run (never above `$0.50` without asking). A first run of 15 accounts cost under `$0.09`.
- **One batch per stage**: Stage 1 (profiles / account lookup) and Stage 2 (recent posts) are each **one** `aisa_quote()` → `aisa_run()` batch (≤ 20 calls). One small fix-up batch is allowed for handles Stage 1 could not confirm. Never split into repeated small approvals.
- **Stop & deliver**: At the cap, stop and deliver with what you have; name skipped accounts as **Not checked**.

## Core Rules

1. **Skip `aisa_search()` for pinned tools.** Call `aisa_quote()` then `aisa_run()` directly with the shapes in `references/aisa-tools.md`. Each call is exactly `{"tool", "arguments"}` — never add `call_id` or other keys. Use `aisa_get_schema()` or `aisa_search()` only after `invalid_arguments` or a missing tool.
2. **Confirm every account before pulling posts.** A guessed handle often lands on an empty or look-alike account (in testing, 5 of 15 guessed brand handles were wrong: "no account", or an unverified profile with 1–46 followers). Accept a profile only when its name matches the brand and it is verified or clearly the official account; otherwise try the obvious variant once (e.g. `vuoriclothing`) or ask. An account still unconfirmed is **Not checked** — never pull posts for a look-alike.
3. **Always include every account the user named**, on every platform they asked for, in the watchlist file — unresolved ones then show up as **Not checked** instead of silently disappearing.
4. **Numbers and rankings are the script's.** Quote counts, medians, follower numbers, multiples and changes only from `tracker.py digest` output. Superlatives ("most active", "biggest outlier", "fastest growing") only for what a `most …` / `biggest …` / `highest …` line or the first OUTLIERS row names. Compare engagement within one platform, never across platforms.
5. **Evidence only.** Describe posts with returned fields (caption/title, date, likes, comments, shares, views, link). Follower change exists only against a previous snapshot — on a first run say it is the baseline, never infer growth from engagement. Counts marked `~` are rounded by the platform (YouTube "309K", Xiaohongshu "31.6万"); say "about". No reach, sentiment, spend or "viral" claims.
6. **Keep raw data out of context.** `aisa_run()` saves large results to a file and returns its path. Never `read_file()` or `cat` it; pass the paths to `tracker.py`.
7. **Privacy.** Track brand, company and public creator accounts the user names. Don't add private individuals; in chat, refer to people tagged in posts only as they appear in the caption.

- **Unconfirmed accounts stay out.** If an account cannot be confirmed as the one the user meant (a same-name channel, no verification, wrong country), add `"skip": "<reason>"` to its watchlist entry before running `digest`. The script then keeps it out of every baseline, count and sheet and lists it under Not checked. Never exclude an account in the reply while leaving it in the workbook.
- **Multiples come from the OUTLIERS lines.** Quote each outlier's multiple as printed. A range ("48–56x") may only span the posts you name, and a count of posts "at N–M x" must match those lines after rounding.

## Workflow

### Step 1: Build the watchlist
Parse accounts and platforms (handles, profile URLs or brand names). Write `outputs/account-tracker/<list-slug>/watchlist.json`:
```json
[{"platform": "Instagram", "handle": "lululemon"}, {"platform": "TikTok", "handle": "lululemon"},
 {"platform": "YouTube", "handle": "@lululemon"},
 {"platform": "Xiaohongshu", "handle": "lululemon", "id": "<user id>"}, {"platform": "Douyin", "handle": "lululemon", "id": "<sec_user_id>"}]
```
Platform names are exactly `Instagram`, `TikTok`, `YouTube`, `Xiaohongshu`, `Douyin`. Xiaohongshu and Douyin need the account id: take it from a profile URL, or find it in Stage 1 by name search.

### Step 2: Stage 1 — profiles (one batch)
One profile call per account (Instagram, TikTok, YouTube, Xiaohongshu by id, Douyin by id), plus a name search for any Xiaohongshu / Douyin account without an id (pick the verified or highest-follower official match). The script's per-account lines and `note:` lines show which handles came back empty. Fix wrong handles once (Rule 2), update `watchlist.json` with the confirmed handle or id, then move on.

### Step 3: Stage 2 — recent posts (one batch)
One posts call per confirmed account. Then, in one `bash` call:
```bash
D=outputs/account-tracker/<list-slug>; python3 <skill-dir>/scripts/tracker.py digest <stage1.json> [<fixup.json>] <stage2.json> \
  --since YYYY-MM-DD --until YYYY-MM-DD --watchlist $D/watchlist.json [--previous $D/snapshot.json] \
  --title "<list name>, <window>" --snapshot $D/snapshot.json -o $D/spec.json \
 && python3 <skill-dir>/references/build_xlsx.py $D/spec.json outputs/<list-slug>-accounts_<date>.xlsx
```
Pass `--previous` whenever `$D/snapshot.json` exists (a repeat run); the script reads it before overwriting it. The digest prints spend, Not checked accounts, one line per account (followers and change, posts in window / fetched, median engagement, outliers, top post), the outlier list, and the only allowed rankings.

How the script judges: engagement = likes + comments + shares (views and saves kept apart); an account's baseline is the median over all its fetched posts (pinned excluded); an **outlier** is a post inside the window at ≥ 2× that median, checked only when the baseline has 5+ posts.

### Step 4: Deliver
The workbook has `Accounts` (followers, change, posts in window, median engagement, outliers, top post — counts are formulas), `Posts` (every fetched post with In Window, multiple of the account median, Outlier), `Outliers`, and `Summary` (window, calls, failures, spend, Not checked, definitions).

By default, publish a Setall Doc in the user's language with `publish_doc()`. Summarize the window. Use only the `tracker.py` digest for a table of account activity and outliers by platform. Flag missing checks and first-run baselines, then suggest a format or hook to test. Pass `outputs/<list-slug>-accounts_<date>.xlsx` in `attachments` for download from the Doc or a shared link. Do not also call `send_file()` in chat by default. Use `send_file()` only for “no doc”, “file only”, an explicit request for the file in chat, or if `publish_doc()` fails, is unavailable, or returns `requesterCannotOpenTeamDoc: true`.

### Step 5: Offer the recurring digest
After delivering, offer once to repeat it (weekly by default; daily for fast-moving accounts). On a yes, call `schedule_task()` with:
- **title**: short, e.g. "Weekly sportswear account digest".
- **schedule**: `kind: "weekly"`, `time: "HH:MM"`, `weekdays: [1]` for weekly (Monday) or `[1, 2, 3, 4, 5, 6, 7]` for daily; offer a sensible time if none was given.
- **contextMode**: `"task"`, so each run starts clean with its own task memory and recent run outcomes.
- **aisaBudgetUsd**: state this run's actual AIsa spend and suggest a concrete per-run cap with a small buffer, then pass `aisaBudgetUsd` so scheduled runs are pre-approved within that cap.
- **instruction** (self-contained, ≤ 2000 characters): "Use the account-tracker skill", the **absolute** paths of `watchlist.json` and `snapshot.json` (a team task has no personal workspace, so copy both under `/team/workspace/` first) and the confirmed handles/ids, window = since the previous run (7 days weekly, 24 hours daily), always pass `--previous` with the snapshot path, spend cap per run, deliverables (chat digest, Setall Doc with the workbook attached) with any explicit opt-outs, and "if no account posted, say so in one line and skip the Doc and workbook".
Check `list_scheduled_tasks()` first to avoid duplicates. On WhatsApp, a scheduled result sent more than 24 hours after the member's last message may wait until they write again — say so when offering.

## Chat Reply Format

Short and phone-readable, in the **user's language**. Leave details in the Doc and workbook. Mention only delivered items.
- **Line 1**: Setall Doc link `[Title](url)` using the returned URL, a note that the downloadable `.xlsx` is attached in the Doc (filename if useful), window, accounts checked per platform, posts in window, outliers, actual AIsa spend, and every **Not checked** account.
- **3–5 bullets**: the strongest outliers (account, platform, ×median, short caption, link), the most active account, and follower change (or "first run — follower baseline saved").
- **"What to do with it"**: 1–2 concrete moves tied to an outlier (a format, hook or collab worth testing).
- **Final line**: the offer to make it a weekly digest (Step 5), unless one already exists.
