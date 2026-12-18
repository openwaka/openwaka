---
id: channel-slack
title: Waka in Slack
summary: Connecting Slack (team admins, Add to Slack) and using Waka there: DMs and @mentions, threads it follows for 7 days, its intro message in channels, and who can use it.
category: chat-apps
visibility: public
status: shipped
coversTools: [no_reply, connect_chat_app, read_slack_channel_history, read_slack_channel_file, slack_channel_settings, update_slack_channel_settings]
coversSkills: []
coversChannels: [slack]
ownerDoc: docs/channels.md
---

## What it does

Full members can DM Waka, @mention it in channels it has joined or reply in threads it follows. Waka reads the thread and keeps a separate session for each person.

A new top-level @mention can include up to 20 messages from the past 24 hours (15 on unlisted multi-team apps, once per minute). You can ask about earlier messages and threads in the same channel, including images and files shared there. Waka can tell you if Slack limits or denies access.

Waka greets new channels with an overview of its capabilities and, in verified internal channels with team accounts on, any connected team tools. It uses the team reply language (or, on Auto, the inviter's, an admin's, then English). When another person joins, Waka adds a wave reaction. DM `help` for free instructions and links even at zero balance; greetings and reactions are free too. In channels, `help` runs as a normal message.

## Availability and prerequisites

- Slack must be set up for your installation (it is on openwaka.com); otherwise Chat apps lists it as not set up.
- Only team admins can connect or disconnect Slack, and they need permission in Slack to install apps. Members see the connection status.
- One Slack workspace connects to one team, and one team to one workspace.
- There is no link code. Waka checks your Slack profile: if its verified email matches an account already on the team, Waka uses that account. Otherwise, for a full member of the workspace, the first DM or @mention creates a Slack-only membership on the team.
- Slack apps set up before some newer features may lack them until an admin updates the app's Slack settings (and reconnects Slack for permissions added later): the greeting when Waka is added to a channel, the wave reaction when someone joins a channel, and Slack's agent features (the Agent badge, starter prompts in DMs, the live working status and the Stop button during a reply). DMs, @mentions and followed threads work either way.

## How to use it

1. An admin can ask Waka to connect Slack in web chat or choose **Add to Slack** in Chat apps. Approve in Slack within 10 minutes in the same browser. Ask Waka who your admins are if needed.
2. Invite Waka into each channel where people should @mention it, for example with /invite @Waka. DMs work without this.
3. DM or mention Waka. **Open chat** goes to Slack. Any verified internal team member in the thread can press **Stop** on the active reply. Waka names who stopped it. Scheduled runs continue.
4. Waka follows a thread for 7 days after its latest reply, file, greeting or scheduled result. You can reply there without an @mention. Waka answers messages meant for it and stays silent when people talk to each other.
5. In rooms with reply review, check your DMs for approval and sign-in buttons. Scheduled tasks deliver to the original thread or DM.

Disconnect in Chat apps or uninstall in Slack to stop replies and clear the thread cache. Waka caches DMs and relevant threads, up to 50 messages for 30 days (7 for a single message). Reinstalling refreshes access.

## Limits and boundaries

- DMs can use personal and team resources. Verified internal rooms can use team files, tasks, Docs, MCP servers and skills. Turning off **Team accounts in Slack channels** in Chat apps limits eligible internal rooms to the requester’s [personal accounts](connected-accounts.md) and disables external-enabled team accounts too. Replies can be public.
- Use Waka web chat to move money. Slack blocks payments, transfers, refunds, payouts, card issuance, charges and crypto swaps. You can still check balances and transactions.
- By default, Slack Connect, guest and unverified rooms use temporary files. Review drafts, files and new Docs in your DM within 24 hours. Posting makes new Docs public to anyone with the link. **Reject** discards the draft and new Docs.
- Disconnect the workspace from its previous team before connecting. If approval expires or you cancel, start again.
- Only full workspace members already on the team can start a turn without a mention, in followed threads. Waka ignores bots and unmentioned top-level posts.
- While you have a reply or approval pending, unmentioned chatter won’t interrupt it. An @mention still reaches Waka.
- Slack-only members cannot sign in to the web console and have no admin role. They have no personal memory but can use team and channel memory. Once a verified web account with the same email is on the team, Waka uses that account, including its personal memory.
- Guests need a verified Slack email matching a team account. Other guests get no membership.
- With Slack Connect permissions, admins can pause external rooms or allow team resources (replies and scheduled posts default to DM review). External rooms only use team accounts and [custom MCP servers](custom-mcp-servers.md) marked **External** (off by default), never personal accounts or chat connect/disconnect.
- Admins can end reviews in one external room: tap **Post and stop asking here** on a review card, or ask Waka in a DM. Email, scheduled tasks and paid lookups still need approval.
- **+ External** enables automatic replies; external users use permitted team tools/credits, approve actions, publish Docs, update team/channel memory and manage team tasks (no seat, console login or personal accounts).
- Access notices are private by default. With public notices, the first refusal in a thread is public, then private for 10 minutes. Notices never extend following.
- Waka posts its intro only when Waka joins a channel; when others join, Waka adds a wave reaction (bots, DMs, group DMs and paused external rooms are skipped). Failed greetings or reactions are not retried.

## Common misconceptions

- One admin connects Slack for everyone.
- Waka answers only DMs, @mentions and replies in followed threads.
- Each person keeps their own session and approvals.
- Disconnecting leaves Slack-only members on the team.
- A missing greeting can mean Slack did not report the join. DMs and mentions still work.
