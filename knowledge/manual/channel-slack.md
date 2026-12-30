---
id: channel-slack
title: Waka in Slack
summary: Add Waka to Slack, manage replies without an @mention, read messages and files, post updates, reply in threads and message teammates.
category: chat-apps
visibility: public
status: shipped
coversTools: [no_reply, connect_chat_app, post_to_slack_channel, list_slack_channels, read_slack_channel_history, read_slack_channel_file, send_slack_dm, answer_slack_dm, slack_channel_settings, update_slack_channel_settings]
coversSkills: []
coversChannels: [slack]
ownerDoc: docs/channels.md
---

## What it does

DM or mention Waka, or reply in a followed thread. Threads default to shared. See [forms](slack-forms.md), [canvases](slack-canvas.md), [lists](slack-lists.md) and [search](slack-search.md).

A top-level @mention includes up to 20 messages from the last 24h (sometimes 15/min). See [saved posts](data-and-privacy.md). Ask for older messages, threads or files (to 100 MB).

Waka greets channels, listing internal team tools, and welcomes installers and members opening/messaging an empty DM (Auto: their locale, admin's, then English). Greetings, waves, DM `help`, `!stop`, `!mute` are free; channel `help` is billed.

## Availability and prerequisites

Admin invitations are fixed DMs (no guests/bots/removed members; 1 reminder after 1d, 7d reset, no retry on uncertain sends, no console toggle).

- Chat apps shows availability. Admins need install rights.
- One team per workspace and vice versa. Disconnect to switch.
- Verified emails match accounts. Other full members join on first DM, mention, form reply or eligible post.
- Reconnect older Slack installs in **Manage**.

## How to use it

In verified internal channels, including new ones, Waka replies without mentions by default. Admins can disable this in **Chat apps → Slack → Manage → Edit** or in chat. Start new threads in guest or external rooms with @Waka. Every post uses credits (chatter: quick check). Waka answers in threads and notes what it checks first.

Admins set unlocked [models](model-selection.md): `!fast` or `!deep`.

1. **Add to Slack** needs no account; [early access](early-access.md) may require approval. Or use Chat apps; approve in the same browser within 30 min.
2. Admins add public channels (shared ones singly) at setup or **Chat apps → Slack → Manage → Add to channels**, or [ask Waka to join](slack-channel-management.md). Private rooms need `/invite @Waka`.
3. Full members press **Stop** or send `!stop` for the latest thread reply (yours only in DMs); `!stop` also ends requests [waiting for credits](top-ups.md). Schedules continue.
4. Full members can follow up without @Waka for 7d after each Waka post, file or greeting. `!mute` pauses channel thread replies for 7d but keeps context; @Waka resumes.
5. Sign-in cards open only for you; replies and [scheduled results](scheduled-tasks.md) usually stay in-thread. In DMs/internal rooms, Waka may add up to 3 follow-up buttons (requester only; off in Members → Settings).
6. Request a post or paste a thread link to reply (web chat/goals too). Posts elsewhere name you if known. Waka must belong; you too in private/shared rooms or, from web, any room. Outsiders post only with auto-posts on.
7. Ask “Summarize #sales daily.” Private/shared rooms are read only there, in DM or private web chat/goals; same for schedules (verified creator needed for other rooms; never DMs). DM history stays in that DM. Ask “Who reacted ✅?” internally (up to 20/emoji).
8. Ask “DM Alice: does Friday work?” Waka sends it, or shows a card if unsure; say “let me approve first” to review. Use handles for namesakes. DMs name you and link channel threads Alice can open; Alice replies there or only to you. Slack Connect, guest and unverified rooms skip search and teammate DMs, reading local history interactively only. Group DMs take 2–7 full members with you.

Admins disconnect in **Chat apps → Slack → Manage → Connection**, not chat. Disconnecting/uninstalling stops replies and clears caches. Unless reconnected, Slack chats, triggers, channel memory and Slack-only members are deleted within 14 business days (workspace switches too, except console chats).

## Limits and boundaries

- A unique `@Name` notifies teammates internally, and in enabled Slack Connect internal channel members only (after review). Plain in DMs, previews, guest/unverified rooms.
- DMs use personal and team resources. Verified internal rooms use team files, automations, Docs, MCP and skills. Waka prefers team accounts; ask for [yours](connected-accounts.md) or a shared one, and approve per thread (even for reads unless connected there). All see results.
- Slack Connect, guest and unverified rooms use temp files; review drafts, files and Docs in DM within 24h (posting makes new Docs public by link; **Reject** discards unchanged ones).
- Full members follow up without @Waka (incl. edits to open cards). Only requesters approve: click or @Waka alone. Bots ignored. [Away cover](proactive-updates.md) takes priority.
- Slack-only members have team/channel memory. Sign in with Slack for console, personal memory and admin roles.
- Guests need an admin’s invite and matching verified Slack email.
- Admins can pause Slack Connect or turn on **Allow external people to ask by default** (console **Access** or chat) for current and future external rooms without their own setting. Internal post requests approve there, others by DM. Only **External** team accounts, [APIs](custom-integrations.md) and [MCP servers](custom-mcp-servers.md) work there (default off; no private accounts or chat connect/disconnect).
- Admins manage access and posting internally: replies and new posts share one mode when members-only; **+ External** locks replies to auto while new posts default to review-first. **Post and stop asking here** ends review even after renames. Members' tool approvals in external rooms always go to DM, even with auto-send on.
- **+ External** lets outsiders ask questions. Once Waka replies, they can follow up without a mention for 7 days from an internal full member’s last @Waka in that thread. This uses team credits. Muted threads and pending requests pause replies. Outsiders can use enabled tools, approve, publish Docs, edit team/channel memory and manage scheduled team tasks (no seat/login/personal accounts).
- In closed rooms, outsider asks notify up to 3 admins (or DM, 1/24h) to **Turn on** or **Not now**. Other [notices](slack-notices.md) are mostly private.

## Common misconceptions

- DMs and external users have per-person sessions.
