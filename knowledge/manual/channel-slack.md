---
id: channel-slack
title: Waka in Slack
summary: Add Waka to Slack, find channels, read messages and files, post updates, reply to a specific thread and approve DMs to teammates.
category: chat-apps
visibility: public
status: shipped
coversTools: [no_reply, connect_chat_app, post_to_slack_channel, list_slack_channels, read_slack_channel_history, read_slack_channel_file, send_slack_dm, slack_channel_settings, update_slack_channel_settings]
coversSkills: []
coversChannels: [slack]
ownerDoc: docs/channels.md
---

## What it does

DM Waka, @mention it in a joined channel or reply in a followed thread. By default, teammates share context in channel and group DM threads and can add details before Waka replies.

A top-level @mention can include up to 20 messages from the last 24 hours (15 per minute on some installations). Ask about older messages, threads, images or files. Waka can receive, read and send files up to 100 MB each.

Waka greets new channels, listing team tools in verified internal ones with team accounts on. It greets full members when they first open an empty DM. Auto follows the inviter’s or member’s language, then an admin’s, then English. Greetings, waves, DM `help`, `!stop` and `!mute` are free. Channel `help` is a normal request.

## Availability and prerequisites

- Chat apps shows availability. Slack works on openwaka.com.
- You need Slack install rights. In an existing team, only admins can connect or disconnect. Members see its status.
- Each team links to one Slack workspace and vice versa.
- Waka matches your verified Slack email to a team account. Otherwise a full member’s first DM or @mention creates a Slack-only membership.
- Older apps may need an admin to reconnect for new features.

## How to use it

Admins can set a [channel model](model-selection.md). Try `!fast` or `!deep` for one reply.

1. Choose **Add to Slack** on Waka’s Slack page. [No account needed](who-can-use-waka.md): Waka signs you in, sets up your team and connects Slack for everyone. Admins can also ask in web chat or use Chat apps. Approve in the same browser within 10 minutes.
2. Use /invite @Waka in each channel or [have Waka join](slack-channel-management.md).
3. Full workspace members on the team can press **Stop** or send `!stop` to stop a thread’s latest reply. Only you can stop replies in your DM. Waka names who stopped it. Scheduled runs continue.
4. Waka follows threads for 7 days after each post, file or greeting. Reply without @Waka. In channels, `!mute` pauses thread replies for 7 days but keeps context. Mention Waka to resume sooner.
5. For reviews and sign-in, check your DMs. Replies and [scheduled results](scheduled-tasks.md) stay in the thread or DM by default.
6. In a DM or channel, request a post or paste a thread link for a reply. Posts elsewhere include your name if known. Check any DM preview. Waka must belong, as must you in private or shared channels. External users can only post here with automatic posts on.
7. Try “List your channels” or “Summarize #sales daily.” Waka lists and reads private and shared channels only inside them or in your one-to-one DM, so nothing reaches other channels. You must belong to them. Tasks follow the same rule and need a verified creator to read other channels. Name a channel in DMs. Tasks never read DMs or group DMs.
8. Try “DM Alice the summary.” Check the recipient and draft before approval. Use handles for matching names. Waka names you in DMs to other full members. You can message yourself or approve relaying a reply. In Slack Connect, guest or unverified rooms, only interactive chats can read local history. Channel search and teammate DMs are unavailable there. Other DMs stay private.

Disconnect in Chat apps or uninstall in Slack to stop replies and clear cached DMs and threads (up to 50 messages for 30 days, single ones for 7). Connecting another workspace does this to the old one. Reinstalling refreshes access.

## Limits and boundaries

- A unique `@Name` can notify a teammate in internal channels. Names stay plain in DMs, previews and Slack Connect.
- DMs can use personal and team resources. Verified internal rooms can use team files, tasks, Docs, MCP servers and skills. Turning off **Team accounts in Slack channels** in Chat apps limits eligible internal rooms to the requester’s [personal accounts](connected-accounts.md) and disables external-enabled team accounts too. Replies can be public.
- By default, Slack Connect, guest and unverified rooms use temporary files. Review drafts, files and new Docs in your DM within 24 hours. Posting makes new Docs public to anyone with the link. Changed Docs need a new review. **Reject** discards the draft and unchanged new Docs.
- Disconnect a workspace from its old team before connecting. If approval expires, start again.
- Only full workspace members on the team can reply without a mention. Waka ignores bots and top-level posts without @Waka.
- While Waka waits for approval, an answer or sign-in, you can request changes without @Waka. A plain “yes”, “ok” or a reply tagging others leaves the card open.
- Slack-only members lack console access, admin roles and personal memory. They can use team and channel memory. Signing in to Waka with Slack makes them regular members with console access and personal memory.
- Guests need an admin’s invitation and a verified Slack email matching their team account.
- With Slack Connect permissions, admins can pause external rooms or allow team resources (replies and new posts default to DM review). External rooms only use team accounts and [custom MCP servers](custom-mcp-servers.md) marked **External** (off by default), never personal accounts or chat connect/disconnect.
- Admins can end reviews by tapping **Post and stop asking here** or asking Waka in a DM. The change follows the original channel through renames. Other approvals still apply.
- **+ External** enables automatic replies; external users use permitted team tools/credits, approve actions, publish Docs, update team/channel memory and manage team tasks (no seat, console login or personal accounts).
- Access notices are private by default. With public notices, the first refusal in a thread is public, then private for 10 minutes.

## Common misconceptions

- One-to-one DMs, external users and personal-account-only rooms keep separate sessions per person. Only the requester can answer or approve.
- Disconnecting leaves Slack-only members on the team.
- A missing greeting can mean Slack did not notify Waka.
