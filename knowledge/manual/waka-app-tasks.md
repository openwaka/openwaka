---
id: waka-app-tasks
title: Scheduled tasks, Activity and Goals in the Setall app
summary: In the Setall app, see what runs and when, add or change a scheduled task, choose who sees it, handle what waits for you, and follow your goals.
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

- **Scheduled tasks** lists what Setall does by itself at fixed times. The web console calls these [automations](scheduled-tasks.md).
- **Activity** shows [what waits for you](activity.md): approvals, questions, teammates who want to see a document, and tasks that did not finish.
- **Goals** lists [what Setall works towards](slack-goals.md) for you.

## Availability and prerequisites

- You need the Setall app.
- **Activity** and **Goals** appear only if your installation has turned them on.
- Results can go to Slack once it is connected. Only an admin can send a task to a Slack channel from the app.

## How to use it

1. Open **Scheduled tasks**. On a phone, press your picture to find all three pages. Each task says whether it is active, when it runs next and where its result goes. **Failing** means that the last run failed or was missed. Filter by status, or choose **Finished** to see the ones that have ended. You can also search. On a phone, the search shows once you have eight tasks. **Calendar** shows a week with what ran and what will run.
2. To add a task, choose **New task**. Give it a title, say what Setall should do, and choose the days, the time and where the result goes. **Browse templates** offers morning updates such as store sales or ad spend, at 8:30 in the morning. If one needs a tool, connect it there.
3. To change a task, choose **More** at its end. On a computer you can also right-click it, and on a phone hold it. There you run it now, pause it, change its days or time, change where it goes, or delete it. New days or a new time also turn a paused task on again.
4. **Who can see it** makes your own task visible to the whole team, or to you alone. A team task uses only the team’s shared accounts. One for you alone uses your own accounts, so the app first shows you what the task does.
5. Open **Activity** to handle what waits. The button of each item opens the chat, the task or the page where you answer. If a sign-in has expired, choose **Reconnect** and sign in again. You can let a teammate see a document right there. **Dismiss** puts an item aside, and **Undo** brings it back.
6. Open **Goals** to see how far each one is and what it waits for. A goal opens in your browser.

## Limits and boundaries

- The app adds tasks that repeat every day, on weekdays or once a week. For other times, tell Setall in chat.
- Automations that start with an event, and what Setall does by itself for the team, are only in the web console.
- Only the person who made a task decides who sees it. A task that posts to a Teams group cannot become private.
- Anyone can pause a team task. Only the person who made it or an admin can turn it on again.
- Once the results of a task go to Slack, you cannot bring them back to the app. Create a new task for that.
- Deleting a task cannot be undone. Its past runs stay in the web console.
- Approvals are not given on the **Activity** page itself. It leads you to the card.

## Common misconceptions

- “Dismissing an item answers it.” No. The approval, the question or the task still waits where it is.
- “Finished tasks were deleted.” No. They have ended by themselves, such as a task for one day.
