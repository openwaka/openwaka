---
id: slack-channel-management
title: Create Slack channels and invite people
summary: Ask Waka in Slack to create a public or private channel, invite teammates to a channel, or join a public channel itself.
category: chat-apps
visibility: public
status: shipped
coversTools: [create_slack_channel, invite_to_slack_channel, join_slack_channel]
coversSkills: []
coversChannels: [slack]
ownerDoc: docs/channels.md
---

## What it does

In Slack, Waka can create a channel, invite teammates to a channel or join a public channel. It asks for your approval every time.

When Waka creates a channel, it adds you and anyone you name. Channels are public unless you ask for a private one.

## Availability and prerequisites

- Ask in a one-to-one DM with Waka or in a channel or group DM that has only your team in it.
- You must be a full member of the Slack workspace. Guests and people from other companies cannot use this.
- To create a channel, you must also be an admin or owner of the Slack workspace. Being an admin in Waka is not enough. Other full members can still ask Waka to invite people or join a public channel.
- Teams that connected Slack before this feature need an admin to reconnect it once in Chat apps. Until then Waka tells you it lacks the permission, and everything else keeps working.
- If your Slack workspace limits who can create channels, Waka may be refused too. A Slack workspace admin can change that.

## How to use it

1. Create: “Create a channel called launch-plan and invite Alice and Bob.” For a private one, say “private”.
2. Invite: “Add Carol to #launch-plan.” Waka joins a public channel first if it is not in it yet.
3. Join: “Join #sales.” This replaces /invite @Waka for public channels.
4. Check the channel name, whether it is public or private, and the people on the card. Then choose Approve or Deny.

If several people share a name, Waka asks which one you mean. Use an @mention to be exact.

## Limits and boundaries

- Waka invites only full members of your Slack workspace, up to 20 at a time. It does not invite guests, bots or people from other companies.
- To invite people to a private channel, both you and Waka must be in it. Ask inside that channel or in a one-to-one DM with Waka. New members can read its earlier messages.
- Waka cannot join a private channel by itself. Someone in it must use /invite @Waka.
- It does not work for channels shared with other companies or for group DMs.
- Waka cannot rename, archive or delete channels, or remove people.
- Scheduled tasks cannot create channels, invite people or join channels.
- Channel names have no spaces and at most 80 characters.

## Common misconceptions

- Approving creates the channel once. If Slack does not confirm the result, check Slack before asking again.
- If someone could not be added, Waka names them. The others are still in the channel.
