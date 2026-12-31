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

Start an [automation](scheduled-tasks.md) on app updates, webhooks, [page changes](watch-pages.md), or Slack or Teams posts. Try “When a deal is won, post a summary in #sales.”

- **Agent**: Setall interprets events, like spotting upset customers. Runs and previews use credits.
- **Script** runs Python rules, such as flagging orders over $500. Only the text it prints is sent. Setall can write it for you. It uses no AI credits.

Webhook agents share [task memory](memory.md) across senders per automation and destination. Save rules in the instructions. Memory is for field formats and units, never customer records.

## Availability and prerequisites

Connect your account in **Integrations**. Ask “When a customer emails my Gmail, summarize it for me.” Or watch spreadsheet rows or GitHub. Check the account, event, filters and instructions before approving. If the event is already watched, add an automation to its source.

Gmail sends the subject and message ID without the body. Choose **Agent** to read the email through that account if permitted. A script can use only the fields the app sends.

Set up personal or selectively shared accounts in private. Only you see and manage the automation. Everyone sees those on team accounts. Their creator and admins manage them.

Set up Slack and Teams listeners in private. In Slack, invite Setall to the channel. In Teams, add Setall to the team and use the same email in both or connect your Microsoft account in **Profile**, if shown. Only you can manage your listeners. Your team sees shared webhook automations, scripts and recent errors. Creators and admins manage them. Only creators see the last script output.

Results default to the chat where you ask. The web form defaults to **Web chat**. For Teams, pick an existing DM or internal standard channel (new posts). Ask in a thread to reply there. Pick your own Slack DM, WhatsApp, Telegram or iMessage, or a Slack channel you and Setall have joined. Link missing apps in **Chat apps**. Creators can use **Change destination** or ask Setall. Slack DMs cannot reach Teams-only members. Unless **Continue with Microsoft Teams** is on, they get results only in Teams, and an admin opens their webhook setup links.

Everyone in a channel or group chat can read results, including private messages or details from the source account. An agent can read that account while you have access. It cannot use your other personal accounts, files, notes or memory. Shared Teams rooms get only team automations, and nothing while outsiders are present. External Slack channels require your approval of a private preview unless automatic posting is on. A workspace pause blocks posting.

If access fails, Setall stops delivery and alerts you once in web chat, your linked Slack DM and, for Teams results, your private Teams chat. When WhatsApp’s 24-hour window closes, reply to one notice to get waiting results in order, each with its title. They expire after seven days.

## How to use it

1. In **Automations → New automation → Webhook**, pick a destination. Name the app, action and recipient for integrations. Use team accounts. Steps needing approval are skipped.
2. Or ask in an internal chat. Check the source, destination, instructions and script before approving. Review long scripts on the web. Ask for a shared token if the sender cannot sign.
3. Open the setup link from the row or private chat. Sign in and choose **Reveal credential**. **Copy instructions** omits secrets. Keep **Copy all including credential** and token URLs private. Running the Python example uses a fresh ID and may cost credits. Reuse IDs only for retries.
4. Open the row for the script and last run. Pause, resume or delete via its menu. **New setup link** replaces the previous one. Links work once within 30 minutes.
5. Ask for a preview or use **Test script → Run preview** with sample JSON. Previews run offline without sending or changing apps. Only Agent previews cost credits. Script previews show output or errors within 30 seconds. Real tests need approval.
6. Ask Setall to fix failed scripts and try a sample. Approve the fix and resume.

## Limits and boundaries

Some apps check only every few minutes. Events can cost extra, even for scripts. For a daily digest, use a schedule. Open a row for the last event and error. After reconnecting, check the account and resume each automation. After removing a connection, create a new automation. Pausing all automations pauses the subscription. Deleting the last one ends it.

Slack listeners can cover one channel or all eligible channels you can read. A Teams listener covers one standard channel and its replies, not edits, deletions, group chats or meetings. Disconnecting Teams deletes it. Do not let it post to its channel through a connected account, or it starts itself again. Setall skips bots, direct messages, shared channels with other companies, rooms with guests and channels it cannot verify. Each source accepts up to 240 updates a minute. A team can have 240 runs waiting or in progress, with up to 10 script runs at once and 30 a minute.

A script runs up to 10 minutes per event (or less on some installations) in an isolated space, without your files, accounts or memory. Live runs can reach the internet; previews cannot. Never put passwords in one. Scripts allow up to 16,000 characters and send up to 8,000 per event.

Setall pauses an automation after three consecutive failures and tells its creator. Timeouts count, brief outages do not. Fix the error, then resume. Pausing it again clears the failure count but keeps the error. Late results cannot change the count while paused.

## Common misconceptions

Deleting an automation removes its history. Others using the same source keep working. A new setup link shows the same credential, and the one saved in your app keeps working.

A script cannot judge tone or use Setall’s tools. Choose **Agent** for that. To switch type, create a new one and delete the old.
