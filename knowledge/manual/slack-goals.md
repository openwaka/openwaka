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

Give Waka a result to work toward over several days. Each goal from the web or Teams has its own web conversation, private at first. Waka chooses when to check again and continues when an email reply arrives or an order changes.

## Availability and prerequisites

Your team needs access to this preview. In Teams, start in your private chat with Waka, or in a group chat or channel without guests. You need a web login. If Slack goals are enabled, use a linked account in a direct message or an internal channel with Waka, not in a group direct message or a channel shared with another company.

## How to use it

1. Open **Goals** and choose **New goal**, or ask in the main web chat. Say “Book ten customer interviews by the end of next month. Spend up to 3,000 credits.”
2. Check the result, steps, accounts and total credit limit on the card. On the web, change the limit there and choose **Approve and start**. In Slack or Teams, say what limit you want before you approve. In Teams, the card comes to your private chat. For other changes, send a message. Work starts only after you approve.
3. Once approved, a goal from **New goal** opens its page. Elsewhere, follow Waka’s link. Later, open **Goals**. Those that wait for you come first. A Slack goal links to its thread.
4. Ask “Which steps are done?” or “Check again next Monday.” Answer and approve in the conversation, even days later. In Teams, ask how your goals are going (a room only shows goals you started there), and open a goal’s page for the rest. On the web, anything else you write under a waiting card declines it, with your words as the reason.
5. On the goal page, change the credit limit, pause, resume or stop permanently. On the web, you cannot answer what a check asked while the goal is paused. It returns when you resume, unless you wrote in the meantime. At the limit, the page lets you raise it. For web and Teams goals, an email can tell you when Waka needs your input, pauses automatically or finishes. A goal from Teams also messages you privately there when Waka needs you or pauses. Waka skips both if you were just in the conversation. Waka posts the result in the conversation. In Teams it also arrives where you started, for everyone there to read, or in your private chat if a guest has joined.
6. To give a web or Teams goal to a teammate, choose **Hand over** on its page and offer it to someone in the goal. They get an email and have 14 days. Until they accept, your goal goes on and you can take the offer back. Then it ends, and they start a new goal, private at first, with its plan, progress and remaining credits.

## Limits and boundaries

- On a web goal’s page, **Who can see it** has three choices. With **Only me**, nobody else can open the goal. With **People I choose**, up to 20 teammates get an email, read the full conversation, with what Waka read from your accounts and files, and open its files. Check it before you add anyone. With **Whole team**, everyone sees the title, your name, status, plan, progress, next check, credits and result, but not the conversation. An admin can change the limit of a goal the team sees.
- Everyone who can open a Slack channel finds its goals under **Goals**, with the same details as **Whole team**. Under **Team**, admins see what waits longest, and only numbers per person for other goals.
- Teammates you chose can write while the goal is active, answer what Waka asks during a check, attach the file it needs and ask for an earlier check. **Change** removes someone, **Only me** everyone, from the conversation and its files. Work underway goes on, except what a removed person just asked for.
- In a web goal set to **Only me**, a new [Doc](online-docs.md) is private to you and team admins unless you say who can open it. In a shared one, it is for the people in the conversation and team admins. It belongs to whoever asked for it, or to the goal owner for automatic checks. Adding or removing people later does not change who can open existing Docs.
- While others are in the conversation, Waka leaves personal files and private notes alone. Teammates can use team accounts. Waka asks before using your personal account for the group. Automatic checks keep using the accounts you approved.
- After a handover, the new owner approves, and Waka asks for their accounts instead of using yours. Waka does not remember the old conversation in the new goal. Everyone who was in it can still open it and attach again what is needed. A Teams room gets the result only if the new owner is in it.
- Only the creator can approve, pause, resume, hand over or stop. In a Slack channel, Waka can use permitted team accounts and personal accounts the creator approved. A Slack thread can have one unfinished goal, also if paused.
- Each email still needs approval, unless sending is automatic for that account. If the creator leaves or loses channel access, Waka pauses. Someone else in the channel can then ask Waka in a new thread to start the goal again. Slack goals have no handover.
- A new goal you have not approved stays in the browser you used. Its waiting plan also opens from [Activity](activity.md) on any device. **Start over** begins a new one, with an undo. Web goals keep the last 500 messages. After a goal ends, they expire after 90 days without a new one.
- Reminders and other automations you ask for in a web goal report in your main web chat. Once you add people, ask there for reminders, websites with sign-in, web browsing and new accounts.
- All automatic work counts toward the limit. A step underway can exceed it. Waka pauses before the next one, and also if the team runs out of credits. After an admin adds some, the creator resumes the goal. Without billing, no limit applies. One check often uses 300 credits or more, because Waka rereads the thread.

## Common misconceptions

Messages you start are billed as usual, outside the goal’s limit. Without a reply, Waka still checks as planned.
