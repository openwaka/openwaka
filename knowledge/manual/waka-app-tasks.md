---
id: waka-app-tasks
title: Automations, Activity and Goals in the Setall app
summary: In the Setall app, see what runs and when, add or change an automation, choose who sees it, handle what waits for you, and follow your goals.
category: chat-apps
visibility: public
status: beta
coversTools: []
coversSkills: []
coversChannels: [web]
ownerDoc: docs/channels.md
---

## What it does

[The Setall app](waka-app.md) has three pages beside your chat and jobs:

- **Automations** lists what Setall does by itself, [at set times](scheduled-tasks.md) or [when something happens](event-triggers.md).
- **Activity** shows [what waits for you](activity.md): approvals, questions, teammates who want to see a document, and automations that did not finish.
- **Goals** lists [what Setall works towards](slack-goals.md) for you.

## Availability and prerequisites

- You need the Setall app.
- **Activity** and **Goals** appear only if your installation has turned them on.
- Results can go to Slack once it is connected. Only an admin can send an automation to a Slack channel from the app.

## How to use it

1. Open **Automations**. On a phone, press your picture to find all three pages. Each automation says whether it is active, what starts it and where its result goes. **Failing** means that the last run failed or was missed, or that Setall can’t read what starts it. The reason stands below. Filter by status, on a computer also by what starts them, or choose **Finished** to see the ones that have ended. You can also search. On a phone, the search shows once you have eight automations. **Calendar** shows a week with what ran and what will run at set times.
2. To add one, choose **New automation**. Give it a title, say what Setall should do, and choose the days, the time and where the result goes. **Browse templates** offers morning updates such as store sales or ad spend, at 8:30 in the morning. If one needs a tool, connect it there.
3. To change an automation, choose **More** at its end. On a computer you can also right-click it, and on a phone hold it. There you run it now, pause it, change its days or time, change where it goes, or delete it. New days or a new time also turn a paused one on again.
4. Press an automation that starts with an event to read what it does and what went wrong. If you made it or are an admin, **More** also lets you pause it, turn it on again, delete it, or open the web console, where you change the rest.
5. **Who can see it** makes your own automation visible to the whole team, or to you alone. A team one uses only the team’s shared accounts. One for you alone uses your own accounts, so the app first shows you what it does.
6. Open **Activity** to handle what waits. The button of each item opens the chat, the automation or the page where you answer. If a sign-in has expired, choose **Reconnect** and sign in again. You can let a teammate see a document right there. **Dismiss** puts an item aside, and **Undo** brings it back.
7. Open **Goals** to see how far each one is and what it waits for. A goal opens in your browser.

## Limits and boundaries

- The app adds automations that repeat every day, on weekdays or once a week. For other times, tell Setall in chat.
- To add an automation that starts with an event, use the web console or ask Setall in chat. What Setall does by itself for the team is only in the web console.
- Only the person who made an automation decides who sees it. One that posts to a Teams group cannot become private.
- Anyone can pause a team automation that runs at set times. Only the person who made it or an admin can turn it on again, or pause one that starts with an event.
- Once the results of an automation go to Slack, you cannot bring them back to the app. Create a new one for that.
- Deleting an automation cannot be undone. Its past runs stay in the web console, except those of one that starts with an event.
- Approvals are not given on the **Activity** page itself. It leads you to the card.

## Common misconceptions

- “Dismissing an item answers it.” No. The approval, the question or the automation still waits where it is.
- “Finished automations were deleted.” No. They have ended by themselves, such as one for a single day.
