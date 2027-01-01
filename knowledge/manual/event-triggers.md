---
id: event-triggers
title: Automations that respond to app events, webhooks, Slack and Teams messages
summary: Have Setall respond to new Gmail messages, spreadsheet rows, store updates, Slack posts or Teams messages. Preview results and manage who can see and change each automation.
category: automations
visibility: public
status: shipped
coversTools: [list_app_triggers, list_event_triggers, create_event_trigger, test_event_trigger, manage_event_trigger]
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack, teams]
ownerDoc: docs/scheduled-tasks.md
---

## What it does

Start an [automation](scheduled-tasks.md) on app updates, webhooks, [page changes](watch-pages.md), or Slack or Teams posts. Try "Post each won deal’s summary in #sales."

- **Agent**: Setall interprets events, like spotting upset customers. Runs and previews use credits.
- **Script** runs Python rules like flagging orders over $500. Only printed text is sent. Setall can write it. Runs use no AI credits.

Webhook agents share [task memory](memory.md) across senders per automation and destination. Save rules in the instructions. Memory is for field formats and units, never customer records.

## Availability and prerequisites

Connect in **Integrations**. Ask “When a customer emails my Gmail, summarize it.” You can also watch spreadsheet rows or GitHub. Review the account, event, filters and instructions. Reuse an existing source for the same event.

Gmail sends only the subject and message ID. **Agent** can read the email with permission. Scripts use only the fields supplied.

Set up personal or restricted accounts in private. Only you see and manage these automations. Everyone sees team automations. Creators and admins manage them.

Set up Slack and Teams listeners privately. Invite @Setall to the Slack channel. In Teams, add Setall to your team and use the same email in both or connect your Microsoft account in **Profile**, if shown. Only you can manage your listeners. Your team sees shared webhook automations, scripts and recent errors. Creators and admins manage them. Only creators see the last script output.

Results default to the same chat. Web forms default to **Web chat**. For Teams, pick an existing DM or internal standard channel (new posts). Ask in a thread to reply there. Pick your own Slack DM, WhatsApp, Telegram or iMessage, or a Slack channel you and Setall have joined. Link missing apps in **Chat apps**. Creators can use **Change destination** or ask Setall. Slack DMs cannot reach Teams-only members. Unless **Continue with Microsoft Teams** is on, they get results only in Teams, and an admin opens their webhook setup links.

Everyone in a group or channel sees results, including private messages and account details. An agent can read the source account while you have access. Your other personal accounts, files, notes and memory stay private. Shared Teams chats accept only team automations without outsiders.

To send app results to an external Slack channel, choose a team account enabled for external channels. Personal accounts and private listeners stay internal. Setall rechecks before sending. Approve the private preview unless automatic posting is on. A workspace pause stops posts.

If access fails, Setall stops delivery and alerts you once in web chat, your linked Slack DM and, for Teams results, your private Teams chat. When WhatsApp’s 24-hour window closes, reply to one notice to get waiting results in order, each with its title. They expire after seven days.

## How to use it

1. In **Automations → New automation → Webhook**, pick a destination. Name the app, action and recipient for integrations. Use team accounts. Steps needing approval are skipped.
2. Or ask in an internal chat. Check the source, destination, instructions and script before approving. Review long scripts on the web. Ask for a shared token if the sender cannot sign.
3. Setup link → Sign in → **Reveal credential**. **Copy instructions** omits secrets. Keep **Copy all including credential** and token URLs private. The example may use credits. Reuse IDs only on retry.
4. Open the row for the script and last run. Pause, resume or delete via its menu. **New setup link** replaces the previous one. Links work once within 30 minutes.
5. Ask for a preview or use **Test script → Run preview** with sample JSON. Previews run offline without sending or changing apps. Only Agent previews cost credits. Script previews show output or errors within 30 seconds. Real tests need approval.
6. Ask Setall to fix failed scripts and try a sample. Approve the fix and resume.

## Limits and boundaries

Webhook goals skip repeat IDs for 24 hours or, without IDs, exact copies (timestamps too) for 10 minutes.

Some apps check every few minutes. Events may cost extra, even with scripts. Schedule daily digests. Completing a **Goals** automation in chat pauses it. Open a row for the last event and error. After reconnecting, check the account and resume each automation. After removing a connection, create a new one. Pausing all automations pauses the subscription. Deleting the last ends it.

Slack listeners can cover one channel or all eligible channels you can read. A Teams listener covers one standard channel and its replies, not edits, deletions, group chats or meetings. Disconnecting Teams deletes it. Do not let it post to its channel through a connected account, or it starts itself again. Setall skips bots, direct messages, shared channels with other companies, rooms with guests and channels it cannot verify. Each source accepts up to 240 updates a minute. A team can have 240 runs waiting or in progress, with up to 10 script runs at once and 30 a minute.

Scripts run up to 10 minutes without your files, accounts or memory. Only live runs have internet access. Never include passwords. Scripts allow 16,000 characters and send up to 8,000 per event. If the sandbox returns over 64 KiB of text and errors combined, the run stops without sending.

After three straight failures, Setall pauses the automation and notifies its creator. Timeouts count, brief outages do not. Fix it and resume. Pausing again resets the count but keeps the error. Late results cannot change the count while paused.

## Common misconceptions

Deleting an automation removes its history. Others using the same source keep working. A new setup link shows the same credential, and the one saved in your app keeps working.

A script cannot judge tone or use Setall’s tools. Choose **Agent** for that. To switch type, create a new one and delete the old.
