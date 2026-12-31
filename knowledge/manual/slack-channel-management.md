---
id: slack-channel-management
title: Manage Slack channels and check teammate availability
summary: Create or archive channels, change topics, invite or remove people, have Setall join or leave, and check whether a teammate is around in Slack.
category: chat-apps
visibility: public
status: shipped
coversTools: [create_slack_channel, invite_to_slack_channel, join_slack_channel, set_slack_channel_topic, remove_from_slack_channel, archive_slack_channel, leave_slack_channel, check_teammate_availability, update_slack_channel_settings]
coversSkills: []
coversChannels: [slack, web, whatsapp, telegram, imessage, teams]
ownerDoc: docs/channels.md
---

## What it does

A channel change you ask for runs directly. Setall [asks first](approval-modes.md) when it adds or removes 10 or more people, goes beyond your request or may be impossible to undo. Checking a teammate’s availability needs no approval.

When Setall creates a channel, it adds you and anyone you name. Channels are public unless you ask for a private one.

## Availability and prerequisites

- Ask in a one-to-one DM with Setall or in a channel or group DM that has only your team in it.
- Team admins can also have Setall join a public channel from web chat, a verified internal Teams chat or their linked WhatsApp, Telegram or iMessage. This does not need Slack membership. All other requests on this page require Slack.
- In Slack, you must be a full member of the workspace. Guests and people from other companies cannot use this.
- To create a channel, you must also be an admin or owner of the Slack workspace. Being an admin in Setall is not enough. Other full members can still ask Setall to invite people or join a public channel.
- You must belong to the channel to change its topic, remove people, archive it or ask Setall to leave. To remove people or archive, you must also be the channel creator or a Slack workspace admin or owner.
- Teams that connected Slack before this feature need an admin to reconnect it once in Chat apps. Until then Setall tells you it lacks the permission, and everything else keeps working.
- If your Slack workspace limits who can create channels, Setall may be refused too. A Slack workspace admin can change that.

## How to use it

1. Create: “Create a channel called launch-plan and invite Alice and Bob.” For a private one, say “private”.
2. Invite: “Add Carol to #launch-plan.” Setall joins a public channel first if it is not in it yet.
3. Join: “Join #sales.” This replaces /invite @Setall for public channels. Outside Slack, say “Join our Slack channel #sales.”
4. “Set the topic of #sales to June renewals.” Topics can have up to 250 characters.
5. “Remove Carol from #sales.” She stays in the workspace. To remove Setall itself, say “Leave #sales.” Setall stops answering there.
6. “Archive #launch-plan.” Nobody can post there until a Slack admin restores it. For 4 to 6, Setall joins a public channel first if needed. If a card appears, check the channel and proposed changes, then approve or deny.
7. “Is @Alice around?” Setall can show a full member’s active or away indicator, local time, current status and whether they’re in a huddle. Active doesn’t guarantee a quick reply.

If several people share a name, Setall asks which one you mean. Use an @mention to be exact.

## Limits and boundaries

- You can invite or remove up to 20 full workspace members at a time. Guests, bots and people from other companies are excluded.
- To manage a private channel, both you and Setall must be in it. Ask there or in a one-to-one DM with Setall. New members can read earlier messages.
- Setall cannot join a private channel by itself. Someone in it must use /invite @Setall.
- You cannot manage channels shared with other companies or treat a group DM as a channel. Admins can still add Setall to a public shared channel, from another chat or in Chat apps. The card then says that people outside your team can see what Setall posts.
- To [manage Slack settings](change-settings-in-chat.md), admins can use any verified internal chat, including a group DM. Shared lists show public channels, the current channel and how many private channels were omitted. If you name another private channel, everyone here can see the name on the card.
- Setall cannot archive the general channel, rename channels or delete them.
- Automations cannot manage channels or check availability.
- Channel names have no spaces and at most 80 characters.

## Common misconceptions

- Approving creates the channel once. If Slack does not confirm the result, check Slack before asking again.
- Setall reports who was added or removed, who was already in or out, and any failures or uncertain results.
