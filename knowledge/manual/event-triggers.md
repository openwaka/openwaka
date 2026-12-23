---
id: event-triggers
title: Respond to app events, webhooks and Slack messages
summary: Have Waka respond to new Gmail messages, spreadsheet rows, store updates or Slack posts. Preview results and manage who can see and change each handler.
category: automations
visibility: public
status: shipped
coversTools: [list_app_triggers, list_event_triggers, create_event_trigger, test_event_trigger, manage_event_trigger]
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack]
ownerDoc: docs/scheduled-tasks.md
---

## What it does

Waka can respond when another app sends an update or someone writes in Slack. The source tells Waka where to listen. Each handler tells it what to do. For example, a store can send order updates and Waka can flag orders that need a call. Results go to the creator’s private **Web chat** by default. Choose **Slack DM** to receive them privately in Slack, or ask Waka to switch delivery later.

Choose one of two types for each handler:

- **Agent**: Waka reads each event and decides what to say. Use it when the answer needs judgment, such as spotting an upset customer. Each event uses credits like a normal request.
- **Script**: a small Python program checks each event, and what it prints is sent to you. Use it for frequent events with fixed rules, such as orders over $500. Waka can write it for you. No AI model runs, so it uses no credits.

## Availability and prerequisites

Connect your account in **Integrations**. In chat, ask “When a customer emails my Gmail, summarize it for me.” You can also ask about new Google Sheets rows or changes in Linear or GitHub. Availability depends on the app and your permissions. Check the account, event, filters and instructions before approving. If the same event is already being watched, add a handler to its source.

Gmail sends the subject and message ID without the body. Choose **Agent** to read the email through that account if permitted. A script can use only the fields the app sends.

Use a private chat for personal accounts and accounts shared with selected people. Only you see and manage the handler. For a team-wide account everyone sees it and the creator or an admin manages it. Results still go to the creator alone.

Ask in a signed-in or linked internal chat. Teams-only members cannot use event handlers because results go to web chat. For a Slack listener, use a private chat. Connect Slack first and invite Waka to the channel. Only you can see and manage your listeners, even if someone else is a team admin. Team members can see shared webhook handlers, including their scripts and latest errors. Their creator and team admins can manage them. Only the creator sees what a script last sent.

Connect Slack before choosing **Slack DM**. Waka checks the creator’s Slack account each time. If it cannot verify the account or Slack disconnects, delivery fails. For a new direct conversation, Waka may send the handler title first.

## How to use it

1. Ask “When an order arrives, tell me if delivery takes over a week” or “Watch #sales for requests for a quote.” For a script, ask “Write a script that tells me about orders over $500 and ignores the rest.” Check the source and instructions before approving. The approval shows the whole script. If it is too long for your chat app, Waka asks you to continue in web chat.
2. For a webhook, open the setup link in your private web chat. Sign in and choose **Reveal credential**. Copy the details into the sending app. If it cannot sign updates, ask for a link with a shared token when creating the webhook. Keep that entire address private.
3. Ask Waka to try a sample order. A preview shows the reply or the script’s result without sending it, reaching the internet, or changing other apps. A real test needs your approval.
4. In **Scheduled tasks**, choose **Event handlers**. **New handler** creates a webhook handler there, with your own script if you have one. Expand a row to read its script, inspect its last run, pause, resume or delete it. **New setup link** replaces the previous link. Each link works once within 30 minutes.
5. For **Script**, open **Test script** before saving. Edit the sample event in JSON and choose **Run preview**. Within 30 seconds the preview shows what the script printed, whether it would skip the event, or a Python error you can fix. It runs offline, sends nothing, saves no run and uses no credits.
6. If a script fails, ask Waka “Why did my order alert stop? Fix it and try it on a sample order.” You approve the corrected script, then resume the handler.

## Limits and boundaries

Some apps check every few minutes and start with new items after the first check. Each delivered event can cost extra, even for scripts. For a daily digest, a scheduled task costs less. Ask Waka why updates stopped or check the last event and error in the list. Lost access stops new runs until access returns. After reconnecting an expired account, check which account you chose and resume each paused handler. If you removed the connection, create a new handler. Pausing all handlers pauses the subscription. Deleting the last one ends it.

Slack listeners can cover one channel or all eligible channels you can read. Waka skips bots, direct messages, shared channels with other companies, rooms with guests and channels it cannot verify. Each source accepts up to 240 updates a minute. A team can have 240 runs waiting or in progress, including up to 10 script runs at once and 30 script runs a minute.

A script can run for up to 10 minutes per event. Some installations stop it sooner. It runs alone in an isolated space, without your files, connected accounts or memory. Live runs can reach the internet, while previews run without internet access. Do not put passwords in a script. A script can have up to 16,000 characters and send up to 8,000 per event. If it prints nothing, nothing is sent.

Waka pauses a handler after three consecutive failures. A script that runs out of time counts as a failure, while a temporary system outage does not pause a healthy handler. Check the error and fix the problem before resuming.

## Common misconceptions

Deleting a handler removes its history. Other handlers using the same source keep working. A new setup link lets you see the same credential again. It does not revoke the credential already saved in your app.

A script follows its rules exactly. It cannot judge tone or use Waka’s tools. Choose **Agent** for that. To switch type, create a new handler and delete the old one.
