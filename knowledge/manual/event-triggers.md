---
id: event-triggers
title: Respond to app events, webhooks, Slack and Teams messages
summary: Watch public pages or feeds for changes and respond to new emails, spreadsheet rows, store updates, Slack or Teams messages. Review and manage handlers.
category: automations
visibility: public
status: shipped
coversTools: [list_app_triggers, list_event_triggers, create_event_trigger, test_event_trigger, manage_event_trigger]
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack]
ownerDoc: docs/scheduled-tasks.md
---

## What it does

Ask “Watch this pricing page and tell me when prices change” or share an RSS or Atom feed for new posts. Give a public link anyone can read without signing in or running JavaScript. Your team sees the watch. Approve the link, interval and destination once. Waka then tells you if the part you mean is missing from what it read. Checks default to hourly, from 10 minutes (30 on some installations) to 7 days.

An unchanged page uses no credits, even when “5 minutes ago” moves on. An agent reviews any other change, which costs credits, and stays silent if it is not what you asked for. After 10 silent reviews in a row, you get one private notice. Check less often or stop the watch if it costs too much. Three failed checks also trigger one. Both reach web chat, your linked Slack DM and the private chat you chose for results. Checks continue. If a run fails, the next check reports the change again. Resuming after your own pause starts from the current page.

Ask Waka to act on an event, such as “When a deal is won, post a summary in #sales.”

Choose a handler type.

- **Agent** uses credits to judge each event, for example to spot an upset customer.
- **Script** runs Python rules without AI credits and sends only printed text. Waka can write it.

## Availability and prerequisites

For app events, connect an account in **Integrations**. Ask “Summarize new Gmail messages.” Review the account, filters and instructions. Reuse an existing source for another handler.

Gmail sends a subject and ID. An agent with access can read the email. Scripts see only what the app sends.

Set up personal or selectively shared accounts in private. Only you see and manage the handler. Everyone sees team account handlers. Their creator and admins manage them.

Teams-only members cannot use event handlers. Set up Slack and Teams listeners in private. In Slack, invite Waka to the channel. In Teams, add Waka to the team and use the same email in both or connect your Microsoft account in **Profile**, if shown. Only you can manage your listeners. Your team can see shared webhook handlers, scripts and recent errors. Creators and admins can manage them. Only the creator sees the last script output in the list.

Results default to the chat where you ask. In the console, **Send results to** defaults to **Web chat**. Pick your own Slack DM, WhatsApp, Telegram or iMessage, or a Slack channel you and Waka have joined. Link missing apps in **Chat apps**. Ask Waka to switch or expand the handler and choose **Change destination**.

Everyone in the channel can read results, including private messages or details from the source account. An agent can read that account while you have access. It cannot use your other personal accounts, files, notes or memory. External channels require your approval of a private preview unless automatic posting is on. A workspace pause blocks posting.

If access fails, Waka stops delivery and alerts you once in web chat and your linked Slack DM. When WhatsApp’s 24-hour window closes, reply to one notice to get waiting results in order, each with its title. They expire after seven days.

## How to use it

1. In a linked internal chat, check the source, destination, instructions and script before approval. Review long scripts in web chat.
2. For webhooks, sign in through the private web chat link. Choose **Reveal credential** and copy the details to the sender. For senders that cannot sign updates, request a shared token at setup. Keep the entire address private.
3. Preview a sample offline without sending or changing anything. Live tests need approval.
4. In **Scheduled tasks** → **Event handlers**, create webhooks with **New handler**. Expand a row for its script, last run, pause, resume or delete. **New setup link** replaces the link. Each works once within 30 minutes.
5. In **Test script**, edit the sample JSON and choose **Run preview** for a free offline check within 30 seconds. Nothing is saved or sent.
6. Ask Waka to fix a failed script and try a sample. Approve the fix and resume.

## Limits and boundaries

Some apps check every few minutes for new items. Events can cost extra, even for scripts. For a daily digest, schedule a task. Check the last event and error in the list. After reconnecting, check the account and resume each handler. After removing a connection, create a new handler. Pausing all handlers pauses the subscription. Deleting the last one ends it.

Slack listeners can cover one channel or all eligible channels you can read. A Teams listener covers one standard channel and its replies, not edits, deletions, group chats or meetings. Disconnecting Teams deletes it. Do not have it post back to its channel through a connected account, or it will start itself again. Waka skips bots, direct messages, shared channels with other companies, rooms with guests and channels it cannot verify. Each source accepts up to 240 updates a minute. A team can have 240 runs waiting or in progress, including up to 10 script runs at once and 30 script runs a minute.

Scripts run alone for up to 10 minutes, 30 seconds for watched pages and less on some installations, without your files, accounts or memory. Only live runs have internet access. Keep passwords out. Scripts allow 16,000 characters and send up to 8,000 per event. No output means no message.

Waka pauses a standalone handler after three consecutive failures. A script that runs out of time counts as a failure, while a temporary system outage does not pause a healthy handler. Check the error and fix the problem before resuming.

## Common misconceptions

Deleting a handler removes its history. Other handlers using the same source keep working. A new setup link lets you see the same credential again. The credential saved in your app keeps working.

Scripts cannot judge tone or use Waka’s tools. To switch types, replace the handler. A watch keeps its link and interval. To change them, ask Waka to create it again and delete the old one.
