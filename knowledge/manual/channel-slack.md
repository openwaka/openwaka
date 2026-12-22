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

DM Waka, mention it in a joined channel or reply in a followed thread. By default, teammates share channel and group DM threads and can add details mid-request.

A top-level @mention can include up to 20 messages from the last 24 hours (15 per minute on some installations). Ask about older messages, threads, images or files. Waka reads and sends files up to 100 MB each.

Waka greets new channels, listing team tools in verified internal ones with team accounts on. It DMs one welcome to the installer and full members who open or message an empty DM. Auto follows the inviter’s or member’s language, then an admin’s, then English. Greetings, waves, DM `help`, `!stop` and `!mute` are free. Channel `help` is a normal request.

## Availability and prerequisites

- Chat apps shows availability. Slack works on openwaka.com.
- Requires Slack install rights. Only admins connect or disconnect; members see status.
- Each team links to one Slack workspace and vice versa.
- Verified Slack emails match team accounts; unmatched full members get Slack-only access on first DM or @mention.
- Older apps may need an admin to reconnect for new features.

## How to use it

Admins can set a [channel model](model-selection.md). Try `!fast` or `!deep` for one reply.

1. Choose **Add to Slack** on Waka’s Slack page. [No account needed](who-can-use-waka.md): Waka signs you in, sets up your team and connects Slack for everyone. Admins can ask in web chat or use Chat apps. Approve in the same browser within 30 minutes.
2. After setup or in **Manage channels → Add to channels**, admins can add public channels (pick shared ones individually), [ask Waka to join](slack-channel-management.md), or use `/invite @Waka` (private channels). DMs need no invite.
3. Full team members can press **Stop** or send `!stop` to stop a thread’s latest reply (or your own in DM). Waka names who stopped it; scheduled runs continue.
4. Waka follows threads for 7 days after each post, file or greeting. Reply without @Waka. In channels, `!mute` pauses thread replies for 7 days but keeps context. Mention Waka to resume sooner.
5. Check your DMs for reviews and sign-in. Replies and [scheduled results](scheduled-tasks.md) stay in the thread or DM by default.
6. In a DM or channel, request a post or paste a thread link for a reply. Posts elsewhere include your name if known. Check any DM preview. Waka must belong, as must you in private or shared channels. External users can only post here with automatic posts on.
7. Try “List your channels” or “Summarize #sales daily.” Waka lists and reads private and shared channels you belong to only inside them or in your one-to-one DM, so nothing reaches other channels. Tasks follow the same rule and need a verified creator to read other channels. Name a channel in DMs. Tasks never read DMs or group DMs.
8. Try “DM Alice the summary.” Check recipient and draft before approval. Use handles for matching names. Waka names you in DMs to other full members. You can message yourself or approve relaying a reply. Slack Connect, guest and unverified rooms have no channel search or teammate DMs, and only interactive chats can read local history. Other DMs stay private.

Disconnect in Chat apps or uninstall in Slack to stop replies and clear cached messages (kept up to 30 days). Unless you reconnect, Waka deletes Slack chats, triggers, channel memory and Slack-only members within 14 business days. Connecting another workspace does this to the old one, except chats of members with console access.

## Limits and boundaries

- A unique `@Name` can notify a teammate in internal channels. Names stay plain in DMs, previews and Slack Connect.
- DMs can use personal and team resources. Verified internal rooms can use team files, tasks, Docs, MCP servers and skills. Turning off **Team accounts in Slack channels** in Chat apps limits eligible internal rooms to the requester’s [private accounts](connected-accounts.md) and disables external-enabled team accounts too. Replies can be public.
- By default, Slack Connect, guest and unverified rooms use temporary files. Review drafts, files and new Docs in your DM within 24 hours. Posting makes new Docs public to anyone with the link. Changed Docs need a new review. **Reject** discards the draft and unchanged new Docs.
- Disconnect the old team first. Retry or use web chat if available.
- Only full members on the team can reply without a mention. Waka ignores bots and top-level posts without @Waka.
- While Waka waits for approval, an answer or sign-in, you can request changes without @Waka. A plain “yes”, “ok” or a reply tagging others leaves the card open.
- Slack-only members have team and channel memory but no console access, admin roles or personal memory. Signing in to Waka with Slack makes them regular members with console access and personal memory.
- Guests need an admin’s invitation and a verified Slack email matching their team account.
- With Slack Connect permissions, admins can pause external rooms or allow team resources (replies and new posts default to DM review). External rooms only use team accounts and [custom MCP servers](custom-mcp-servers.md) marked **External** (off by default), never personal accounts or chat connect/disconnect.
- Admins can end reviews by tapping **Post and stop asking here** or asking Waka in a DM. The change survives channel renames. Other approvals still apply.
- **+ External** enables automatic replies; external users use permitted team tools/credits, approve actions, publish Docs, update team/channel memory and manage team tasks (no seat, console login or personal accounts).
- Access notices are private by default. With public notices, the first refusal in a thread is public, then private for 10 minutes.

## Common misconceptions

- One-to-one DMs, external users and personal-account-only rooms keep separate sessions per person. Only the requester can answer or approve.
- A missing greeting can mean Slack did not notify Waka.
