---
id: channel-slack
title: Setall in Slack
summary: Add Setall to Slack, manage replies without an @mention, read messages and files, post updates, reply in threads and message teammates.
category: chat-apps
visibility: public
status: shipped
coversTools: [no_reply, connect_chat_app, post_to_slack_channel, list_slack_channels, read_slack_channel_history, read_slack_channel_file, send_slack_dm, answer_slack_dm, slack_channel_settings, update_slack_channel_settings]
coversSkills: []
coversChannels: [slack]
ownerDoc: docs/channels.md
---

## What it does

DM or tag Setall, or reply in a followed thread. Threads start shared. Use [voice notes](files-and-code.md) in DMs or verified internal rooms. See [forms](slack-forms.md), [canvases](slack-canvas.md), [lists](slack-lists.md) and [search](slack-search.md).

Top-level mentions see ≤20 [posts](data-and-privacy.md) (some 15/min). History: days in verified internal channels, 24h elsewhere. Ask for past posts, threads or files (100 MB).

Setall greets channels, listing internal team tools, and welcomes installers and members opening/messaging an empty DM (Auto: their locale, admin's, then English). Greetings, waves, DM `help`, `!stop`, `!mute` are free; channel `help` is billed.

## Availability and prerequisites

Admin invitations are fixed DMs (no guests/bots/removed members; 1 reminder after 1d, 7d reset, no retry on uncertain sends, no console toggle).

- Admins need install rights.
- Teams and workspaces pair 1:1. Disconnect to switch.
- Verified emails match accounts. Other full members join on first DM, mention, form reply or eligible post.
- Reconnect older Slack installs in **Manage**.

## How to use it

Internal channels reply without mentions by default. Admins can turn it off in **Chat apps → Slack → Manage → Edit** or chat. Use @Setall in guest or external rooms. Posts cost credits. Setall may say what it checks first.

DMs and verified internal threads show a step card 10s after starting or resuming until reply, stop or pause.

Admins set unlocked [models](model-selection.md): `!fast` or `!deep`.

1. **Add to Slack** needs no account; [early access](early-access.md) may require approval. Or use Chat apps; approve in the same browser within 30 min.
2. Admins add public channels (shared ones singly) at setup or **Chat apps → Slack → Manage → Add to channels**, or [ask Setall to join](slack-channel-management.md). Private rooms need `/invite @Setall`.
3. Full members tap **Stop** or use `!stop` for the latest thread reply (yours only in DMs); `!stop` also ends requests [waiting for credits](top-ups.md). Schedules continue.
4. Full members can reply without @Setall for 7d after each Setall post, file or greeting. `!mute` pauses channel thread replies for 7d while keeping context; @Setall resumes.
5. Sign-in cards open only for you; replies and [scheduled results](scheduled-tasks.md) usually stay in-thread. In DMs/internal rooms, Setall may add up to 3 follow-up buttons (requester only; clears on new message; off in Members → Settings).
6. Request a post or paste a thread link to reply. Posts elsewhere name you if known. Setall must belong, and you too in private/shared rooms. Outsiders post only with auto-posts on.
7. Ask “Summarize #sales daily.” Private/shared rooms are read only there or in DM; same for schedules (verified creator needed for other rooms; never DMs). DM history stays in that DM. Ask “Who reacted ✅?” internally (up to 20/emoji).
8. Ask “DM Alice: does Friday work?” Setall sends it, or shows a card if unsure; say “let me approve first” to review. Use handles for namesakes. DMs name you and link channel threads Alice can open; Alice replies there or only to you. Self-messages work. Slack Connect, guest and unverified rooms skip search and teammate DMs, reading local history interactively only. Group DMs take 2–7 full members with you.

Admins disconnect in **Chat apps → Slack → Manage → Connection**, not chat. Disconnecting/uninstalling stops replies and clears caches; unless reconnected, Slack chats, triggers, channel memory and Slack-only members are deleted within 14 business days (workspace switches too, except console chats).

## Limits and boundaries

- A unique `@Name` notifies teammates internally, and in enabled Slack Connect internal channel members only (after review). Plain in DMs, previews, guest/unverified rooms.
- DMs use personal and team resources. Verified internal rooms use team files, automations, Docs, MCP and skills. Setall prefers team accounts; ask for [yours](connected-accounts.md) or a shared one, and approve per thread (even for reads unless connected there). All see results.
- Slack Connect, guest and unverified rooms use temp files; review drafts, files and Docs in DM within 24h (posting makes new Docs public by link; **Reject** discards unchanged ones).
- Full members follow up without @Setall (incl. edits to open cards). Only requesters approve: click or @Setall alone. Bots ignored. [Away cover](proactive-updates.md) takes priority.
- Slack-only members have team/channel memory. Sign in with Slack for console, personal memory and admin roles.
- Guests need an admin’s invite and matching verified Slack email.
- Admins can pause Slack Connect or turn on **Allow external people to ask by default** (console **Access** or chat) for current and future external rooms without their own setting. Internal post requests approve there, others by DM. Only **External** team accounts, [APIs](custom-integrations.md) and [MCP servers](custom-mcp-servers.md) work there (default off; no private accounts or chat connect/disconnect).
- Admins manage access and posting internally: replies and new posts share one mode when members-only; **+ External** locks replies to auto while new posts default to review-first. **Post and stop asking here** ends review even after renames. Members' tool approvals in external rooms always go to DM, even with auto-send on.
- **+ External** bills the team. In threads Setall answered, outsiders can skip @ for 7 days from a full member’s last @Setall unless muted or awaiting input. They can use enabled tools, approve, edit channel memory and manage tasks and their own Docs here. No seat, login, private accounts, team files, team memory or team-built skills. Public links are read-only.
- In closed rooms, outsider asks notify up to 3 admins (or DM, 1/24h) to **Turn on** or **Not now**. Other [notices](slack-notices.md) are mostly private.

## Common misconceptions

- DMs and external users have per-person sessions.
