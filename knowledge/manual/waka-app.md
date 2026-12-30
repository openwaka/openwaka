---
id: waka-app
title: The Waka app for phones and computers
summary: Use Waka in its own app: sign in, give jobs, speak instead of typing, answer requests from your other chat apps, and go on with a private chat that you began in another app.
category: chat-apps
visibility: public
status: beta
coversTools: [read_other_chat]
coversSkills: []
coversChannels: [web]
ownerDoc: docs/channels.md
---

## What it does

The Waka app shows the same private chat as [web chat](web-chat.md), and your jobs next to it. A job is something you or your team gave Waka to do. It has a conversation of its own with its results, and its times if it repeats.

In the app and in web chat, Waka can also pick up a private chat that you had with it in another chat app.

## Availability and prerequisites

- Your team needs access to this preview.
- The app is for iPhone, Android phones, Mac and Windows. It is not in the app stores yet.
- Sign in with the account you use for the web console.

## How to use it

1. Open the app and choose how to sign in. Your browser opens. Confirm there that you opened the app yourself, and you are back in it. To choose another way, press **Back to the Waka app** there. If nothing happens, type the six digits from the browser into the app.
2. The home page lists **Ask Waka**, which is your own chat, then **Jobs from me** and **Jobs from my team**. A lock marks a job that only you can see. A finished job shows how Waka’s last answer begins. Until your team has a tool and everyone is invited, a card there says what is missing and which free credits the first teammate brings. You can close it.
3. Say what you need in the field at the bottom of the home page, or press **+** for more ways to begin. Open a job to read its results, also earlier ones, change when it runs, pause it or delete it. Results that go to Slack, Teams or a private chat in another app are read there. If the last result did not arrive, the page says why, and a saved result can be sent again from the page.
4. Answer Waka’s requests on their cards. Your own chat also shows approvals that wait in your private chats with Waka in Telegram, WhatsApp, iMessage, Slack and Teams. A step that [an automation asks about](automation-approvals.md) there is also on the page of its job. Waka then goes on in that app.
5. Choose the microphone and speak for up to two minutes. Your words land in the message box, so you can check them before you send. The paperclip adds photos and files.
6. After a reply, the empty message box may suggest your next message in grey, in the language of the conversation. Press Tab on a computer, or the arrow on a phone or tablet, to put it in the box. You can change it before you send it. Escape, or anything you write or attach yourself, removes it. After a finished task in your own chat or one of your jobs, Waka may also show up to 3 follow-up buttons below the reply to keep going or save a repeating automation (the button shows the schedule and destination; paid data asks to confirm spend; buttons stay 7 days across restarts and clear on a new message). Both use a small amount of [credits](credits-and-billing.md). Admins can turn them off in the web console, in Members → Settings.
7. To go on with a chat from another app, say “Continue the quote from Telegram” here or in web chat. Waka reads that chat and answers where you asked.
8. On a computer, a notification tells you what Waka found or asks, such as “The grey throw runs out in 3 days. Ask Mia to reorder it?” People who see your screen can read it too. If you are signed out, they stop until you sign in again. Under **This computer** in your account you turn them on or off, and choose whether Waka opens when the computer starts.
9. On an iPhone, the app asks once whether Waka may notify you, when you have your first job. A notification then comes for what you have not read in the app or in web chat, and when a result could not reach another chat app. Press it to open the job. You can change your answer in the iPhone’s settings, under **Notifications**.
10. To delete your account, press your picture on the home page, then **Delete account**. Waka shows which teams go with it and emails you a code to confirm. Everything it erases and keeps is on the **Delete account** page of openwaka.com. The privacy policy and the terms are at the bottom of the same panel.

## Limits and boundaries

- Waka can pick up only your own one-to-one chats used in the last 30 days in linked apps, never groups or channels. Write there once after your team gets this preview, so that Waka finds the chat. Other apps cannot read web chat or each other. An approval given there does not count here.
- Requests from groups and channels do not appear in the app. Neither does the question of an automation in another chat app that reached its time limit. Answer them where they arrived. If you last wrote to Waka on WhatsApp more than 23 hours ago, answer there too.
- Deleting your own job stops it and deletes your conversation about it. Of a colleague’s job, you can delete only your own conversation. An admin who has none can delete the job itself. Waka also clears what tasks remember in that conversation. If it cannot erase the memory right away, it retries in the background.
- A message carries up to 10 files of at most 100 MB each. A file that you drop or paste on a computer can have up to 64 MB.
- Lost your phone? Sign the app out in the web console, in Profile under [Signed-in devices](signed-in-devices.md), or in chat. Its notifications stop too. If the app was not used for about a week, it is no longer on the list but can still get notifications. **Sign out all others** stops those as well. The app shows the time you signed in to the browser you started it from.
- Waka does not keep your recording. Turning it into text uses a small amount of [credits](credits-and-billing.md).
- An Android phone gets no notifications. An iPhone gets them only if your Waka is set up for it, and otherwise the app does not ask you. Their text goes through Apple and can show on your lock screen. You still hear from Waka in your chat apps.
- The web console has no list of all your jobs. Those that repeat are on its **Automations** page. A job’s conversation opens there from a result email, an Activity card or the details of a run.
- Billing, member roles, team settings, tool permissions, custom APIs and publishing skills stay in the web console.

## Common misconceptions

- “The app is a second Waka.” No. Your chat, your jobs’ conversations and your team are the same as on the web.
- “My colleagues can read my chat in the app.” No. They see only the jobs that the whole team shares.
