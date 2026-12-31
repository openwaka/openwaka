---
id: resume-runs
title: Continue a stopped automation
summary: Pick up an automation on a schedule that stopped part-way, on its run page or by replying to its message in your chat app. Who can do it and for how long.
category: automations
visibility: public
status: shipped
coversTools: []
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack, teams]
ownerDoc: docs/scheduled-tasks.md
---

## What it does

An [automation on a schedule](scheduled-tasks.md) can stop before it is done, for example because a step was not approved, a file is missing or the run reached its limit. You can then continue that run. Setall knows which steps it finished and does not repeat them.

## Availability and prerequisites

You need to have created the automation. Other members cannot continue your run, admins included. You have 7 days after the run stopped.

## How to use it

1. Reply to the message that says it stopped. Write “Continue”, answer what was missing or send the file.
   - **Slack**: reply in the thread of that message. You do not need to mention @Setall, also in a channel.
   - **Telegram, WhatsApp, iMessage or a one-to-one chat in Teams**: write in the same chat. You do not need to quote the message.
   - **Teams group chat or channel**: reply to that message and mention @Setall.
2. For an automation in web chat, or to continue there, follow the link in the message to the run and choose **Continue**. Then write your message in web chat.
3. Approve the steps that need it. Approvals appear as usual.

## Limits and boundaries

- In a Slack channel, a Teams channel or a group chat, Setall reads only the names of the steps and whether they worked, because others can read the conversation. It may ask you for details. In a one-to-one chat with Setall it has the full background.
- If Setall cannot tell whether a step worked, it checks or asks you before doing it again.
- Your first message after the notice counts. In Slack and in Teams channels, only a reply in that thread does. A new message outside it starts a new request.
- If Setall is waiting for your approval or an answer in the chat, deal with that first. Then reply to continue.
- On WhatsApp, a notice may arrive only after you write to Setall again. Reply once more after you have read it.
- If several of your automations stopped in one conversation, your reply counts for the latest. Name the automation if you mean another one.
- If someone muted a Slack thread with `!mute`, mention @Setall in your reply.
- If the team is out of credits, add credits or ask an admin first. A run does not continue by itself after that, unlike a [request in chat](top-ups.md).
- If Setall could not deliver a result, use the link in the message.
- Your messages cost credits like any other request.

## Common misconceptions

Continuing does not run the whole automation again and does not change its schedule. If you write to a colleague in the conversation, Setall does not take that as a request to continue.
