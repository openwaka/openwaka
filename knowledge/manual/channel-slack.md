---
id: channel-slack
title: Waka in Slack
summary: Add Waka to Slack, enable replies without an @mention, read messages and files, post updates, reply in threads and approve DMs.
category: chat-apps
visibility: public
status: shipped
coversTools: [no_reply, connect_chat_app, post_to_slack_channel, list_slack_channels, read_slack_channel_history, read_slack_channel_file, send_slack_dm, slack_channel_settings, update_slack_channel_settings]
coversSkills: []
coversChannels: [slack]
ownerDoc: docs/channels.md
---

## What it does

DM or @mention Waka, or reply in a followed thread. Threads are shared by default.

A top-level @mention can include up to 20 messages from the last 24 hours (15 per minute on some installs). Ask about older messages, threads, images or files (up to 100 MB each).

Waka greets channels and lists team tools in verified internal ones with team accounts on. It welcomes installers and full members who open or message an empty DM. Auto uses the inviter’s or member’s language, then an admin’s, then English. Greetings, waves, DM `help`, `!stop` and `!mute` are free. Channel `help` isn’t.

## Availability and prerequisites

- Chat apps shows availability. Slack works on openwaka.com.
- Requires Slack install rights. Only admins connect or disconnect; members see status.
- One team per workspace and vice versa. Disconnect before switching.
- Verified emails match accounts. Other full members join via Slack on their first DM, @mention or eligible post.
- Older apps may need reconnecting.

## How to use it

Mention @Waka on new posts. Admins can ask in verified internal chats for replies without mentions here or everywhere and approve. In **Chat apps → Slack → Manage**, the switch under **Access** includes future internal channels. **Edit** saves lasting exceptions at once. Guest and external rooms need @Waka. Chatter and announcements are free. Others use credits even without a reply. Waka answers questions and feedback in threads and skips messages to others.

Admins set the [channel model](model-selection.md). Try `!fast` or `!deep` once.

1. **Add to Slack** on Waka’s Slack page signs you in and connects your team [without an account](who-can-use-waka.md). Admins can use web chat or Chat apps. Approve in the same browser within 30 minutes.
2. Admins add public channels (shared ones singly) at setup or in **Chat apps → Slack → Manage → Add to channels**. Or [ask Waka to join](slack-channel-management.md). Use `/invite @Waka` for private channels. DMs need no invite.
3. Full members can press **Stop** or send `!stop` for the latest thread reply (only yours in DMs). Waka names who stopped it. Schedules continue.
4. Reply without @Waka for 7 days after each Waka post, file or greeting. In channels, `!mute` pauses thread replies for 7 days but keeps context. Mention Waka to resume sooner.
5. Personal sign-in arrives by DM. Team sign-in, replies and [scheduled results](scheduled-tasks.md) usually stay in the thread.
6. In a DM or channel, request a post or paste a thread link for a reply. Posts elsewhere include your name if known. Waka must belong, as must you in private or shared channels. Outsiders can only post here with automatic posts on.
7. Ask “Summarize #sales daily.” Waka lists and reads private and shared channels only there or in your DM. Tasks follow the same rule and need a verified creator for other channels. Read DM history only in that DM. Tasks never read DMs or group DMs.
8. Ask “DM Alice the summary.” Review it first. Use handles for matching names. DMs to full members name you. Self-messages and approved relays work too. Slack Connect, guest and unverified rooms have no channel search or teammate DMs. Only interactive chats there can read local history.

Admins can disconnect in verified internal chat or **Chat apps → Slack → Manage → Connection**. Like uninstalling in Slack, this stops replies and clears the 30-day cache. Unless you reconnect, Waka deletes Slack chats, triggers, channel memory and Slack-only members within 14 business days. Switching workspaces does the same, except for chats of members with console access.

## Limits and boundaries

- A unique `@Name` can notify a teammate in internal channels. Names stay plain in DMs, previews and Slack Connect.
- DMs support personal and team resources. Verified internal rooms use team files, tasks, Docs, MCP and skills. Waka prefers team accounts. Ask for [your own](connected-accounts.md) or one shared with you, and approve it once per thread, even for reads. Everyone can see results. Turning off **Team accounts in Slack channels** in Chat apps or chat leaves only your unshared accounts and disables external team accounts.
- By default, Slack Connect, guest and unverified rooms use temporary files. Review drafts, files and new Docs in your DM within 24 hours. Posting makes new Docs public to anyone with the link. Changed Docs need a new review. **Reject** discards the draft and unchanged new Docs.
- Only full team members can follow up without @Waka. Bots are ignored. [Away cover](proactive-updates.md) takes priority.
- Ask for edits without @Waka while a card is open. To approve, click or address @Waka alone. Unmentioned replies never approve.
- Slack-only members have team and channel memory. Sign in with Slack for console access, personal memory and eligibility for admin roles.
- Guests need an admin’s invitation and a verified Slack email matching their team account.
- Admins can pause or resume all Slack Connect channels. Replies and posts default to DM review. Only team accounts, [APIs](custom-integrations.md) and [MCP servers](custom-mcp-servers.md) marked **External** work there (default off). No private accounts or chat connect/disconnect.
- Admins can check or change access and posting rules in verified internal chats. **Post and stop asking here** ends review even after renames. Other approvals apply.
- **+ External** lets outsiders ask and get automatic replies, use team credits and enabled tools, approve actions, publish Docs, update team/channel memory and manage team tasks (no seat, login or personal accounts).
- If outsiders ask in a channel closed to them, Waka may mention up to three admins there (once per channel in 24 hours) to choose **Turn on** or **Not now**, or else DM the admins. Other notices are mostly private.

## Common misconceptions

- DMs, external users and personal-account-only rooms have per-person sessions. Only requesters approve.
- No greeting? Slack may not have notified Waka.
