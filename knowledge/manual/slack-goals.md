---
id: slack-goals
title: Ongoing goals in web chat and Slack
summary: Start a goal, review its plan and credit limit, answer questions and decide who can follow progress.
category: automations
visibility: public
status: beta
coversTools: [goal]
coversSkills: []
coversChannels: [web, slack]
ownerDoc: docs/scheduled-tasks.md
---

## What it does

Give Waka a result to work toward over several days. Each web goal starts with its own private conversation. Waka chooses when to check again and can also continue when an email reply arrives or an order changes.

## Availability and prerequisites

Your team needs access to this preview. Start on the web without connecting Slack. If Slack goals are enabled, use a linked account in a direct message or an internal channel where Waka is a member. Group direct messages and channels shared with another company are excluded.

## How to use it

1. Open **Goals** and choose **New goal**, or ask in the main web chat. Say “Book ten customer interviews by the end of next month. Count only confirmed appointments. Spend up to 3,000 credits.”
2. Check the result, steps, accounts and total credit limit on the card. On the web, change the limit right there and choose **Approve and start**. In Slack, say in the thread what limit you want before you approve. For any other change, send a message. Work starts only after you approve.
3. A goal you begin with **New goal** opens its page right away. In the main web chat, follow the link Waka gives you after approval. Open **Goals** to return later. Goals that wait for you come first, and the menu shows how many there are. A Slack goal links back to its original thread.
4. Ask “Which steps are done?” or “Check again next Monday.” Answer questions in the conversation and use the card buttons to approve actions, even days later. On the web, anything else you write while a card waits turns that action down, and Waka reads your words as the reason. If you were away for more than a day, the page starts with what happened since. You can keep chatting elsewhere while Waka waits.
5. On the goal page, change the credit limit, pause, resume or stop permanently. On the web, what Waka asked during a check cannot be answered while the goal is paused. It is there again after you resume, unless you sent a message in the meantime. When a goal reaches its limit, the page says so and lets you raise it there. Waka posts the result in the conversation. For web goals, an email can take you back when Waka needs your input, pauses automatically or finishes. Waka skips that email if you just viewed or answered the conversation.

## Limits and boundaries

- **Who can see it** on the page of a web goal has three choices. With **Only me**, nobody else sees the goal. With **People I choose**, up to 20 teammates get an email with a link, read the full conversation and open every file it shows, including earlier ones. That includes what Waka already read there from your accounts and files, so check it before you add anyone. With **Whole team**, everyone sees the title, your name, status, plan, progress, next check, credits and result, but not the conversation. People you chose before keep their access. An admin can change the limit of a goal the team sees.
- Teammates you chose can write while the goal is active. They can answer what Waka asks during a check, attach the file it needs and ask Waka to check sooner. Approvals wait for you. Remove someone with **Change**, or everyone with **Only me**. They can no longer open the conversation or its files. Work that has started goes on when you add or remove people, except what the removed person just asked for. You can add someone again, even after the goal ends.
- In a web goal set to **Only me**, a new [Doc](online-docs.md) is private to you and team admins unless you say who can open it. In a shared web goal, a new Doc is for the people in the conversation and team admins. It belongs to whoever asked for it, or to the goal owner for automatic checks. Adding or removing people later does not change who can open existing Docs. Remove a reader in the Doc itself. Only the person who created a Doc or a team admin can have Waka update it here.
- While others are in the conversation, Waka leaves personal files and private notes alone. Teammates you add can use team accounts. Waka asks before using your personal account for the group. Automatic checks keep using the accounts you approved for the goal.
- Only the creator can approve, pause, resume or stop. In a Slack channel, Waka can use permitted team accounts and personal accounts the creator approved. Everyone there can read the results. A Slack thread can have one unfinished goal, including a paused goal.
- An account approval alone does not authorize sending email. Each send needs approval unless it is automatic for that account. If the creator leaves or loses channel access, Waka pauses.
- A new goal you have not approved yet stays in the browser you used. Its waiting plan opens from [Activity](activity.md) on any device. **Start over** begins a new conversation, and you can undo that right away. Web goals keep the last 500 messages while open, including pauses. After completion or stopping, the history expires after 90 days without a new message. The main web chat keeps the last 100 messages for seven idle days.
- Reminders and other scheduled tasks you ask for in a web goal conversation report in your main web chat. Once you add people, ask for reminders, websites with sign-in, web browsing and new account connections in that chat instead.
- Automatic work counts toward one total, including tools and work billed later. A step already underway can take the total over the limit. Waka pauses before the next step. The creator can approve a higher limit to continue. If the team runs out of credits, Waka also pauses and says so once. After an admin adds credits, the creator says “Resume”. When billing is off, the limit does not apply. One check often uses 300 credits or more, because Waka rereads the thread each time, so set a total that covers the checks you expect.

## Common misconceptions

Messages you start are billed as usual and do not use the goal’s limit. An unrelated email does not start work on this goal. If you get no reply, Waka can still check at the time it planned.
