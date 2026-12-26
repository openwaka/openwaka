---
id: event-triggers
title: Automations that respond to app events, webhooks, Slack and Teams messages
summary: Have Waka respond to new Gmail messages, spreadsheet rows, store updates, Slack posts or Teams messages. Preview results and manage who can see and change each automation.
category: automations
visibility: public
status: shipped
coversTools: [list_app_triggers, list_event_triggers, create_event_trigger, test_event_trigger, manage_event_trigger]
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack, teams]
ownerDoc: docs/scheduled-tasks.md
---

## What it does

An [automation](scheduled-tasks.md) can start when something happens: an app update, a webhook, a [page change](watch-pages.md) or a Slack or Teams channel message. The source tells Waka where to listen, and your instructions say what to do. Try “When a deal is won, post a summary in #sales.”

Choose a type:

- **Agent**: Waka reads each event and decides what to say. Use it when the answer needs judgment, such as spotting an upset customer. Each event uses credits like a normal request.
- **Script** runs Python rules, such as flagging orders over $500. Only the text it prints is sent. Waka can write it for you. It uses no AI credits.

## Availability and prerequisites

Connect your account in **Integrations**. Ask “When a customer emails my Gmail, summarize it for me.” Or watch new spreadsheet rows or GitHub changes. Check the account, event, filters and instructions before approving. If the event is already watched, add an automation to its source.

Gmail sends the subject and message ID without the body. Choose **Agent** to read the email through that account if permitted. A script can use only the fields the app sends.

Set up personal or selectively shared accounts in private. Only you see and manage the automation. Everyone sees those on team accounts. Their creator and admins manage them.

Set up Slack and Teams listeners in private. In Slack, invite Waka to the channel. In Teams, add Waka to the team and use the same email in both or connect your Microsoft account in **Profile**, if shown. Only you can manage your listeners. Your team sees shared webhook automations, scripts and recent errors. Creators and admins manage them. Only creators see the last script output.

Results default to the chat where you ask. To get them in a Teams chat or channel thread, ask there. In the console, **Send results to** defaults to **Web chat**. Pick your own Slack DM, WhatsApp, Telegram or iMessage, or a Slack channel you and Waka have joined. Link missing apps in **Chat apps**. The creator can ask Waka to switch, or choose **Change destination** in its menu. Teams-only members get results only in Teams. An admin opens their webhook setup links.

Everyone in a channel or group chat can read results, including private messages or details from the source account. An agent can read that account while you have access. It cannot use your other personal accounts, files, notes or memory. Shared Teams rooms get only team automations, and nothing while outsiders are present. External Slack channels require your approval of a private preview unless automatic posting is on. A workspace pause blocks posting.

If access fails, Waka stops delivery and alerts you once in web chat, your linked Slack DM and, for Teams results, your private Teams chat. When WhatsApp’s 24-hour window closes, reply to one notice to get waiting results in order, each with its title. They expire after seven days.

## How to use it

1. Ask in a linked internal chat. Check the source, destination, instructions and full script before approving. For a long script, continue in web chat.
2. For a webhook, open the setup link in your private chat with Waka. Sign in and choose **Reveal credential**. Copy the details into the sending app. If it cannot sign updates, ask for a link with a shared token when creating the webhook. Keep that entire address private.
3. Ask Waka to try a sample order. A preview shows the reply or the script’s result without sending it, reaching the internet, or changing other apps. A real test needs your approval.
4. In **Automations**, choose **New automation**, then **When something happens** to create one for a webhook, with your own script if you have one. Open a row to read its script and last run. Its menu can pause, resume or delete it. **New setup link** replaces the previous link. Links work once within 30 minutes.
5. For **Script**, open **Test script**. Edit the sample JSON and choose **Run preview**. This offline test shows output or errors within 30 seconds. It saves and sends nothing and uses no credits.
6. If a script fails, ask Waka “Why did my order alert stop? Fix it and try it on a sample order.” You approve the corrected script, then resume it.

## Limits and boundaries

Some apps check every few minutes for new items. Events can cost extra, even for scripts. For a daily digest, use a schedule. Open a row for the last event and error. After reconnecting, check the account and resume each automation. After removing a connection, create a new automation. Pausing all automations pauses the subscription. Deleting the last one ends it.

Slack listeners can cover one channel or all eligible channels you can read. A Teams listener covers one standard channel and its replies, not edits, deletions, group chats or meetings. Disconnecting Teams deletes it. Do not have it post back to its channel through a connected account, or it will start itself again. Waka skips bots, direct messages, shared channels with other companies, rooms with guests and channels it cannot verify. Each source accepts up to 240 updates a minute. A team can have 240 runs waiting or in progress, including up to 10 script runs at once and 30 script runs a minute.

A script can run for up to 10 minutes per event, or less on some installations. It runs alone in an isolated space, without your files, connected accounts or memory. Live runs can reach the internet. Never put passwords in one. A script can have up to 16,000 characters and send up to 8,000 per event.

Waka pauses an automation after three consecutive failures. Timeouts count, temporary outages do not. Fix the error before resuming.

## Common misconceptions

Deleting an automation removes its history. Others using the same source keep working. A new setup link shows the same credential, and the one saved in your app keeps working.

A script cannot judge tone or use Waka’s tools. Choose **Agent** for that. To switch type, create a new one and delete the old one.
