---
id: event-triggers
title: Respond to webhooks and Slack messages
summary: Have Waka act on a store update or a Slack message, preview the reply, and manage who can see and change each event handler.
category: automations
visibility: public
status: shipped
coversTools: [list_event_triggers, create_event_trigger, test_event_trigger, manage_event_trigger]
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack]
ownerDoc: docs/scheduled-tasks.md
---

## What it does

Waka can respond when another app sends an update or someone writes in Slack. The source tells Waka where to listen. Each handler tells it what to do. For example, a store can send order updates and Waka can flag orders that need a call. Results go to the creator’s private web chat.

## Availability and prerequisites

Ask in a signed-in or linked internal chat. For a Slack listener, use a private chat. Connect Slack first and invite Waka to the channel. Only you can see and manage your listeners, even if someone else is a team admin. Team members can see shared webhook handlers. Their creator and team admins can manage them.

## How to use it

1. Ask “When an order arrives, tell me if delivery takes over a week” or “Watch #sales for requests for a quote.” Check the source and instructions before approving.
2. For a webhook, open the setup link in your private web chat. Sign in and choose **Reveal credential**. Copy the details into the sending app. If it cannot sign updates, ask for a link with a shared token when creating the webhook. Keep that entire address private.
3. Ask Waka to try a sample order. A preview proposes a reply without sending it or changing other apps. A real test needs your approval.
4. In **Scheduled tasks**, choose **Event handlers**. Expand a row to inspect its last run, pause, resume or delete it. **New setup link** replaces the previous link. Each link works once within 30 minutes.

## Limits and boundaries

Slack listeners can cover one channel or all eligible channels you can read. Waka skips bots, direct messages, shared channels with other companies, rooms with guests and channels it cannot verify. Each source accepts up to 240 updates a minute. A team can have 240 runs waiting or in progress. Waka pauses a handler after three consecutive failures. Check the error and fix the problem before resuming.

## Common misconceptions

Deleting a handler removes its history. Other handlers using the same source keep working. A new setup link lets you see the same credential again. It does not revoke the credential already saved in your app.
