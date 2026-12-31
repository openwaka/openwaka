---
id: old-chat-connections
title: Remove an old chat connection
summary: Disconnect an old Slack, Teams, Telegram, WhatsApp or iMessage account in Integrations, then check or remove its access in the other service while keeping Setall in the chats your team uses.
category: integrations
visibility: public
status: shipped
coversTools: [integration_manage]
coversSkills: []
coversChannels: [web]
ownerDoc: docs/integrations.md
---

## What it does

Setall used to offer Slack, Teams, Telegram, WhatsApp and iMessage accounts in **Integrations**. These chat services now connect in **Chat apps**. An old account stays in Integrations so that you can disconnect it. You cannot sign in to it again.

Disconnecting stops Setall from using the account and removes its saved sign-in. The other service may still list the permission, or the key may still work elsewhere. The steps below show where to check and remove it.

## Availability and prerequisites

- You can disconnect your own accounts. Admins can also disconnect team accounts.
- In the other service you may need an admin, or the person who created the bot or key.
- Before you start, note the account name in Integrations and who added it. Check who else uses the same app, bot or key.

## How to use it

1. In **Integrations**, open the account, then **Settings**, and choose **Disconnect**.
2. Find the service below and check whether access remains.

Before you remove anything in the other service:

- **If you cannot tell two apps apart, remove neither and ask an admin.** Setall in your team's chats is a different app from the old account.
- **If several tools share a bot, token or secret, check them first.** Revoking it stops all of them, so put a new one in those tools before you start.

| Old account | Signed in with | Check and remove access |
| --- | --- | --- |
| Slack | Your Slack account | In your workspace's app management page, open **Installed Apps**, the old app and **Configuration**. Under **Authorizations**, find the person and choose **Revoke**. Leave **Remove App** alone, because it removes the app for everyone. |
| Slack Bot | A bot app in the workspace | Open the same page. Revoke the authorization that matches the old account. A Slack admin should choose **Remove App** only if nobody else uses that app. |
| Microsoft Teams | Your work account | Open myapps.microsoft.com. In the app's menu choose **Manage your application**, then **Revoke permissions**. If an admin gave the permission, a Microsoft 365 admin reviews it in the Entra admin center under **Enterprise apps**. |
| Microsoft Teams Bot | An app ID and client secret | In the Entra admin center, open **App registrations**, your bot's app and **Certificates & secrets**. Delete the secret you gave Setall. |
| Telegram | A bot token | In Telegram, the bot's owner opens @BotFather, sends /mybots, selects the bot and then **API Token**. Revoke the current token there. |
| WhatsApp | An access token from Meta | In Meta's Business settings, an admin opens **System users**, finds the user the token belongs to and revokes the token. |
| Chat API for WhatsApp | A token and instance ID | Replace the token or close the instance in your account with that provider. On the phone, open **Linked devices** in WhatsApp and log out the session you no longer need. |
| iMessage | A key from another provider | Replace or delete the key in your account with that provider. |

If you do not see the app or lack permission, send the admin the account name, who added it and the date shown in Integrations. Ask them to remove only that authorization or key.

## Limits and boundaries

- **Do not remove Setall from the chats your team uses.** It stops replying in Slack or Teams. If Setall is uninstalled from Slack and not reconnected, Setall deletes the Slack chats, triggers, channel memory and Slack-only members it saved. Messages in Slack itself stay. See [Slack](channel-slack.md).
- Setall cannot check or remove access inside the other service for you.
- Menu names in other services can change.

## Common misconceptions

- "Disconnecting in Integrations removes Setall from Slack or Teams." It only removes the old account. Setall in **Chat apps** keeps working.
- "I can add the old account again later." You cannot. Connect the chat service in **Chat apps** instead. That does not restore the old account.
