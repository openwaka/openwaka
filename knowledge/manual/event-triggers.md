---
id: event-triggers
title: Respond to webhooks, Slack messages and connected apps
summary: Have Waka or a small script act on a store update, an email, a file comment or a Slack message, preview the result, choose where it goes, and fix failures.
category: automations
visibility: public
status: shipped
coversTools: [list_event_triggers, create_event_trigger, test_event_trigger, manage_event_trigger]
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack]
ownerDoc: docs/scheduled-tasks.md
---

## What it does

Waka can respond when another app sends an update, someone writes in Slack, or something new appears in a connected app. The source tells Waka where to listen. Each handler tells it what to do. For example, a store can send order updates and Waka can flag orders that need a call.

These connected apps can start a handler:

- **Gmail**: new emails, or only those matching a Gmail search.
- **Google Drive**: comments, replies and edits, in all files or in one you name.
- **Linear**: issue updates, or those of one team.
- **GitHub**: your notifications, or those of one repository.

Results go only to the creator, in private web chat or in their own Slack direct message.

Choose one of two types for each handler:

- **Agent**: Waka reads each event and decides what to say. Use it when the answer needs judgment, such as spotting an upset customer. Each event uses credits like a normal request.
- **Script**: a small Python program checks each event, and what it prints is sent to you. Use it for frequent events with fixed rules, such as orders over $500. Waka can write it for you. No AI model runs, so it uses no credits.

## Availability and prerequisites

Ask in a signed-in or linked internal chat. For a Slack listener or your private account, use a private chat. Connect Slack first and invite Waka to the channel. For another app, [connect the account](connected-accounts.md) first. Only you can see and manage your Slack listeners and handlers on your private accounts, even if someone else is a team admin. Team members can see handlers for webhooks and Team accounts, including their scripts and latest errors. Their creator and team admins can manage them. Only the creator sees what a script last sent.

## How to use it

1. Ask “When an order arrives, tell me if delivery takes over a week” or “Watch #sales for requests for a quote” or “Tell me in Slack when someone mentions me in a comment on the price list.” For a script, ask “Write a script that tells me about orders over $500 and ignores the rest.” Check the source and instructions before approving. Waka tests a script first, and the approval shows all of it. If it is too long for your chat app, Waka asks you to continue in web chat.
2. For a webhook, open the setup link in your private web chat. Sign in and choose **Reveal credential**. Copy the details into the sending app. If it cannot sign updates, ask for a link with a shared token when creating the webhook. Keep that entire address private.
3. Ask Waka to try a sample order. A preview shows the reply or the script’s result without sending it, reaching the internet, or changing other apps. A real test needs your approval.
4. In **Scheduled tasks**, choose **Event handlers**. **New handler** creates a webhook handler there. Under **Test script**, choose **Run preview** to try your own script on a sample. Choose **Slack DM** or **Web chat** for the results. Expand a row to read its script, inspect its last run, pause, resume or delete it. **New setup link** replaces the previous link. Each link works once within 30 minutes.
5. If a script fails, ask Waka “Why did my order alert stop? Fix it and try it on a sample order.” You approve the corrected script, then resume the handler.

## Limits and boundaries

Waka checks connected apps about once a minute and reports only what is new after you create the handler, up to 20 items per check. It ignores what happened while the handler was paused. Google Drive reports some comments late or not at all, so name the file if comments matter.

Slack listeners can cover one channel or all eligible channels you can read. Waka skips bots, direct messages, shared channels with other companies, rooms with guests and channels it cannot verify. Each source accepts up to 240 updates a minute. A team can have 240 runs waiting or in progress, including up to 10 script runs at once and 30 script runs a minute.

A script can run for up to 10 minutes per event. Some installations stop it sooner. It runs alone in an isolated space, without your files, connected accounts or memory. Live runs can reach the internet, while previews run without internet access. Do not put passwords in a script. A script can have up to 16,000 characters and send up to 8,000 per event. If it prints nothing, nothing is sent.

Waka pauses a handler after three consecutive failures. A script that runs out of time counts as a failure, while a temporary system outage does not pause a healthy handler. Check the error and fix the problem before resuming. If a connected account’s sign-in expires, reconnect it and the handler continues. Slack results need a Slack account with the same email as your Waka account.

## Common misconceptions

Deleting a handler removes its history. Other handlers using the same source keep working. Disconnecting an account deletes its handlers. A new setup link lets you see the same credential again. It does not revoke the credential already saved in your app.

A script follows its rules exactly. It cannot judge tone or use Waka’s tools. Choose **Agent** for that. To switch type, create a new handler and delete the old one.
