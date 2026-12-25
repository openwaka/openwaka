---
id: slack-goals
title: Ongoing goals in web chat, Slack and Microsoft Teams
summary: Start a goal, review its plan and credit limit, answer questions and decide who can follow progress.
category: automations
visibility: public
status: beta
coversTools: [goal]
coversSkills: []
coversChannels: [web, slack, teams]
ownerDoc: docs/scheduled-tasks.md
---

## What it does

Give Waka a result to work toward over several days. Each goal from the web or Teams has its own web conversation, private at first. Waka chooses when to check again and also continues when an email reply arrives or an order changes.

## Availability and prerequisites

Your team needs access to this preview. The web needs no chat app. In Teams, start in your private chat with Waka, or in a group chat or channel without guests. You need a web login. If Slack goals are enabled, use a linked account in a direct message or an internal channel where Waka is a member, not in a group direct message or a channel shared with another company.

## How to use it

1. Open **Goals** and choose **New goal**, or ask in the main web chat. Say “Book ten customer interviews by the end of next month. Spend up to 3,000 credits.”
2. Check the result, steps, accounts and total credit limit on the card. On the web, change the limit right there and choose **Approve and start**. In Slack or Teams, say what limit you want before you approve. In Teams, the card comes to your private chat. For any other change, send a message. Work starts only after you approve.
3. Once approved, a goal from **New goal** opens its page. From the main web chat or Teams, follow Waka’s link. Later, open **Goals**. Those that wait for you come first, and the menu counts them. A Slack goal links back to its thread.
4. Ask “Which steps are done?” or “Check again next Monday.” Answer questions and approve actions in the conversation, even days later. In Teams, ask how your goals are going (a room only shows goals you started there), and open a goal’s page for the rest. On the web, anything else you write while a card waits turns that action down, and Waka reads your words as the reason. After more than a day away, the page starts with what happened since.
5. On the goal page, change the limit, pause, resume or stop permanently. A paused web goal takes no answer to what a check asked. The question returns when you resume, unless you sent a message meanwhile. At its limit, the page lets you raise it. Waka posts the result in the conversation. For web and Teams goals, an email can take you back when Waka needs your input, pauses automatically or finishes. A goal from Teams also messages you privately there when Waka needs you or pauses. It skips both if you just viewed or answered the conversation. The result arrives where you started in Teams, for everyone there to read, or in your private chat, with a note, if a guest has joined.

## Limits and boundaries

- On a web goal’s page, **Who can see it** has three choices. With **Only me**, nobody else can open the goal. With **People I choose**, up to 20 teammates get an email with a link, read the full conversation, with what Waka read from your accounts and files, and open every file it shows. Check it before you add anyone. With **Whole team**, everyone sees the title, your name, status, plan, progress, next check, credits and result, but not the conversation. People you chose keep their access. An admin can change the limit of a goal the team sees.
- Everyone who can open a Slack channel finds its goals under **Goals**, with the same details as **Whole team**. Under **Team**, admins see what waits longest. Of other goals they see only numbers per person: open goals, credits used and how many wait longer than a day.
- Teammates you chose can write while the goal is active. They can answer what Waka asks during a check, attach the file it needs and ask for an earlier check. Approvals wait for you. **Change** removes someone, **Only me** everyone. They can no longer open the conversation or its files. Work that has started goes on, except what a removed person just asked for.
- In a web goal set to **Only me**, a new [Doc](online-docs.md) is private to you and team admins unless you say who can open it. A Doc linked in a Teams room’s result is open to the whole team. In a shared goal, it is for the people in the conversation and team admins. It belongs to whoever asked for it, or to the goal owner for automatic checks. Adding or removing people later does not change existing Docs. Change access in the Doc. Only its creator or a team admin can have Waka update it here.
- While others are in the conversation, Waka leaves personal files and private notes alone. Teammates can use team accounts. Waka asks before using your personal account for the group. Automatic checks keep using the accounts you approved.
- Only the creator can approve, pause, resume or stop. In a Slack channel, Waka can use permitted team accounts and personal accounts the creator approved. A Slack thread can have one unfinished goal, also if paused.
- Approving an account does not approve sending email. Each send needs approval unless it is automatic for that account. If the creator leaves or loses channel access, Waka pauses.
- A new goal you have not approved stays in the browser you used. Its waiting plan opens from [Activity](activity.md) on any device. **Start over** begins a new conversation, and you can undo that right away. Web goals keep the last 500 messages while open or paused. Once they end, the history expires after 90 days without a new message.
- Reminders and other automations you ask for in a web goal conversation report in your main web chat. Once you add people, ask there for reminders, websites with sign-in, web browsing and new account connections.
- Automatic work counts toward one total, including tools and work billed later. A step underway can exceed the limit. Waka pauses before the next one. It also pauses, and says so once, if the team runs out of credits. After an admin adds credits, the creator resumes the goal. With billing off, no limit applies. One check often uses 300 credits or more, because Waka rereads the thread. Allow for that.

## Common misconceptions

Messages you start are billed as usual, outside the goal’s limit. If you get no reply, Waka can still check as planned.
