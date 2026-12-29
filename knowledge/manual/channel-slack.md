---
id: channel-slack
title: Waka in Slack
summary: Add Waka to Slack, enable replies without an @mention, read messages and files, post updates, reply in threads and message teammates.
category: chat-apps
visibility: public
status: shipped
coversTools: [no_reply, connect_chat_app, post_to_slack_channel, list_slack_channels, read_slack_channel_history, read_slack_channel_file, send_slack_dm, answer_slack_dm, slack_channel_settings, update_slack_channel_settings]
coversSkills: []
coversChannels: [slack]
ownerDoc: docs/channels.md
---

## What it does

DM or @mention Waka, or reply in a followed thread. Threads are shared by default. See [forms](slack-forms.md), [canvases](slack-canvas.md), [lists](slack-lists.md) and [search](slack-search.md).

A top-level @mention includes up to 20 messages from the last 24 hours (sometimes 15 a minute). Ask about older messages, threads or files (up to 100 MB).

Waka greets channels, listing team tools internally when team accounts are on. It welcomes installers and full members opening or messaging an empty DM. Auto uses their language, then an admin’s, then English. Greetings, waves, DM `help`, `!stop` and `!mute` are free; channel `help` is billed.

## Availability and prerequisites

Admin invitations are fixed DMs (not for guests, bots or removed members; one reminder after 1 day, 7-day reset, uncertain sends never retry, no console control).

- Chat apps shows availability. Admins need Slack install rights.
- One team per workspace and vice versa. Disconnect to switch.
- Verified emails match accounts. Other full members join on first DM, mention, form reply or eligible post.
- Reconnect older apps in **Manage**.

## How to use it

Mention @Waka on new posts, or admins can enable no-mention replies internally (here, everywhere after approval, or under **Chat apps → Slack → Manage → Access**; **Edit** saves exceptions). Guest/external rooms always need @Waka. Every post uses credits (chatter only a quick check). Waka answers in threads, not messages to others, and notes what it checks first for longer work.

Admins set unlocked [models](model-selection.md): `!fast` or `!deep`.

1. **Add to Slack** needs no account; [early access](early-access.md) may require approval. Or use Chat apps. Approve in the same browser within 30 minutes.
2. Admins add public channels (shared ones singly) at setup or in **Chat apps → Slack → Manage → Add to channels**. Or [ask Waka to join](slack-channel-management.md). Private channels need `/invite @Waka`.
3. Full members press **Stop** or send `!stop` for the latest thread reply (only yours in DMs). `!stop` also ends your request [waiting for credits](top-ups.md). Schedules continue.
4. Reply without @Waka for 7 days after each Waka post, file or greeting. In channels, `!mute` pauses thread replies for 7 days but keeps context. @Waka resumes.
5. Sign-in cards open only for you. They, replies and [scheduled results](scheduled-tasks.md) usually stay in the thread. After a task in a DM or internal room, Waka may add up to 3 follow-up buttons below the reply (requester only; clears on a new message; off in Members → Settings).
6. Request a post or paste a thread link for a reply. Posts elsewhere name you if known. Waka must belong, as must you in private or shared ones. Outsiders can only post here with automatic posts on.
7. Ask “Summarize #sales daily.” Waka reads private and shared channels only there or in your DM. So do scheduled automations (verified creator needed for other channels; never DMs). DM history stays in that DM. Ask “Who reacted ✅?” internally (up to 20 per emoji).
8. Ask “DM Alice: does Friday work?” Waka sends it, or shows a card if unsure. Say “let me approve first” to review it. Use handles for namesakes. DMs name you. From a channel thread, the DM links it if Alice can open it. Alice replies there or only to you, by asking or on a card. Self-messages work. Slack Connect, guest and unverified rooms have no search or teammate DMs. Only interactive chats there read local history. Group DMs take 2–7 full members with you.

Admins disconnect in **Chat apps → Slack → Manage → Connection**, not chat. Disconnecting or uninstalling stops replies and clears cached data. Unless reconnected, Slack chats, triggers, channel memory and Slack-only members are deleted within 14 business days. Switching workspaces does too, except console members’ chats.

## Limits and boundaries

- A unique `@Name` can notify a teammate in internal channels, and in enabled Slack Connect channels only for internal teammates who belong to that channel (after approval if reviewed). Names stay plain in DMs, previews, guest and unverified rooms.
- DMs use personal and team resources. Verified internal rooms use team files, automations, Docs, MCP and skills. Waka prefers team accounts. Ask for [your own](connected-accounts.md) or one shared with you, and approve it per thread, even for reads unless connected there. All see results. Turning off **Team accounts in Slack channels** there or in chat leaves only your unshared accounts, no external team ones.
- Slack Connect, guest and unverified rooms use temporary files; review drafts, files and new/changed Docs in DM within 24h (posting makes new Docs public by link; **Reject** discards unchanged ones).
- Only full members can follow up without @Waka, also for edits to an open card. Only requesters approve: click or address @Waka alone. Bots are ignored. [Away cover](proactive-updates.md) takes priority.
- Slack-only members have team and channel memory. Sign in with Slack for console access, personal memory and admin roles.
- Guests need an admin’s invitation and a verified Slack email matching their account.
- Admins can pause Slack Connect channels. Internal post requests approve there, others by DM. Only **External** team accounts, [APIs](custom-integrations.md) and [MCP servers](custom-mcp-servers.md) work there (default off; no private accounts or chat connect/disconnect).
- Admins manage access and posting internally. **Post and stop asking here** ends review even after renames. Other approvals apply.
- **+ External** lets outsiders ask and get automatic replies, use team credits and enabled tools, approve actions, publish Docs, update team/channel memory and manage scheduled team automations (no seat, login or personal accounts).
- If outsiders ask in a closed channel, Waka may mention up to 3 admins there (or DM them, once/24h) to **Turn on** or **Not now**. Other [notices](slack-notices.md) are mostly private.

## Common misconceptions

- DMs, external users and personal-account-only rooms have per-person sessions.
