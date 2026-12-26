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

Give Waka a result to work toward over several days. Each goal from the web or Teams has its own web conversation, private at first. Waka chooses when to check again, and goes on when an email reply arrives or an order changes.

## Availability and prerequisites

Your team needs access to this preview. The web needs no chat app. In Teams, start in your private chat with Waka, or in a group chat or channel without guests. You need a web login. If Slack goals are enabled, use a linked account in a direct message or an internal channel with Waka, not in group messages or channels shared with other companies.

## How to use it

1. Open **Goals** and choose **New goal**, or ask in the main web chat. Say “Book ten customer interviews by June 30. Spend up to 3,000 credits.”
2. On the card, check the result, steps, accounts and credit limit. On the web, change the limit there and choose **Approve and start**. In Slack or Teams, name your limit before you approve. In a Teams room, everyone can read the card, but only you can approve. For other changes, send a message. Nothing starts before you approve.
3. A goal from **New goal** then opens its page. Otherwise, follow Waka’s link. Later, open **Goals**. Those that wait for you come first, and the menu counts them. A Slack goal links to its thread.
4. Ask “Which steps are done?” or “Check again Monday.” Answer and approve in the conversation, even days later. A goal from Teams also sends a card for this to your private chat. A room only learns that it waits for you. In Teams, ask how your goals are going (in a room, only those you started there). On the web, writing anything else under a waiting card declines it, with your words as the reason.
5. On the goal page, change the limit, pause, resume or stop permanently. What a check asked on the web waits while the goal is paused, and is dropped if you write meanwhile. Waka posts the result in the conversation. An email can tell you when a web or Teams goal needs you, pauses or is done. If one from Teams pauses, you also get a private message there. Waka skips these and the card if you were just in the conversation. In Teams, the result arrives where you started, for everyone there, or in your private chat if a guest has joined.
6. To give a web or Teams goal to someone in it, choose **Hand over** on its page. They get an email and have 14 days. Until they accept, your goal goes on and you can take the offer back. Then it ends, and they start a new one, private at first, with its plan, progress and remaining credits.

## Limits and boundaries

- A web goal’s page shows **Who can see it**. With **Only me**, nobody else can open it while you are in the team. With **People I choose**, up to 20 teammates get an email and can read the whole conversation, with its files and what Waka read from your accounts. Check it first. With **Whole team**, everyone in it can read all of that, but only people you chose can write. Admins can change the limit of a goal the team sees.
- Whoever can open a Slack channel finds its goals under **Goals**, with plan, progress and result. Under **Team**, admins see what waits longest, and of other goals only numbers per person: open goals, credits used and how many wait over a day.
- While a goal is active, people you chose can write, answer what a check asks, attach files and ask for an earlier check. **Change** removes someone, **Only me** everyone. Work underway goes on, except what a removed person just asked for.
- With **Only me**, a new [Doc](online-docs.md) is for you and team admins unless you say who can open it. A Doc linked in a Teams room’s result is open to the team. With **People I choose**, it is for them, you and team admins. With **Whole team**, it is for the team. It belongs to whoever asked for it, or to the goal owner for automatic checks. If people change later, change the Doc’s access too. Only its creator or a team admin can have Waka update it here.
- Once others can read the conversation, Waka leaves personal files and private notes alone and asks before using your personal account for the group. Teammates can use team accounts. Automatic checks keep using the accounts you approved.
- If you leave, admins can read your unfinished web goals with the conversation and choose **Take over**. After that or a handover, the new owner approves, and Waka asks for their accounts. It does not remember the old conversation, so attach files again. Whoever was in it can open it (**Earlier conversation** on the new page). A Teams room gets the result only if the new owner is in it.
- Only the creator can approve, pause, resume, hand over or stop. In Slack channels, Waka can use permitted team accounts and personal ones the creator approved. A Slack thread can have one unfinished goal, even paused.
- Each email needs its own approval, unless sending is automatic for that account. If the creator leaves or loses channel access, Waka pauses. Others in the channel can ask for the goal again in a new thread. Slack goals have no handover.
- A goal you have not approved stays in your browser. Its waiting plan opens from [Activity](activity.md) on any device. **Start over** can be undone. Web goals keep the last 500 messages. Once a goal ends, they expire after 90 days without a new one.
- Reminders and other automations you ask for in a web goal report in your main web chat. Once others can read it, ask there for these, websites with sign-in, web browsing and new accounts.
- The limit covers all automatic work, tools and work billed later. A step underway can exceed it. Then Waka pauses, and you can raise it. If the team runs out of credits, Waka also pauses and says so once. After an admin adds some, the creator resumes. With billing off, no limit applies. One check often uses 300 credits or more: Waka rereads the thread.

## Common misconceptions

Messages you start are billed as usual, outside the goal’s limit. Without a reply, Waka still checks as planned.
