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

1. Say “Book ten customer interviews by January 15. Count only confirmed appointments. Spend up to 3,000 credits.”
2. Check the result, steps, accounts and total credit limit on the card. Work starts only after you approve.
3. In the main web chat, follow the link Waka gives you after approval. Open **Goals** to return later. A Slack goal links back to its original thread.
4. Ask “Which steps are done?” or “Check again next Monday.” Answer questions in the conversation and use the card buttons to approve actions, even days later. On the web, anything else you write while a card waits turns that action down, and Waka reads your words as the reason. You can keep chatting elsewhere while Waka waits.
5. On the goal page, change the credit limit, pause, resume or stop permanently. Waka posts the result in the conversation. For web goals, an email can take you back when Waka needs your input, pauses automatically or finishes. Waka skips that email if you just viewed or answered the conversation.

## Limits and boundaries

- **Whole team** shares the title, your name, status, plan, progress, next check, credits and result. **Only me** hides that summary from the team. Neither setting changes who can open the conversation. A team admin can change the limit on a team-visible web goal.
- You can add up to 20 teammates to a web goal, even after it ends. They can read the full conversation and open every file it shows, including earlier ones. That includes what Waka already read there from your accounts and files, so check it before you add anyone. They can write while the goal is active. Adding or removing people does not interrupt work that has started, except what the removed person just asked for. Someone you remove can no longer open the conversation or its files. You can add them again.
- In a web goal set to **Only me**, a new [Doc](online-docs.md) is private to you and team admins unless you say who can open it. In a shared web goal, a new Doc is for the people in the conversation and team admins. It belongs to whoever asked for it, or to the goal owner for automatic checks. Adding or removing people later does not change who can open existing Docs. Remove a reader in the Doc itself. Only the person who created a Doc or a team admin can have Waka update it here.
- While others are in the conversation, Waka leaves personal files and private notes alone. Teammates you add can use team accounts. Waka asks before using your personal account for the group. Automatic checks keep using the accounts you approved for the goal.
- Only the creator can approve, pause, resume or stop. On the web, teammates you add can answer a question from an automatic check, attach the file it needs, and ask Waka to check sooner. Web checks use the accounts approved for that goal. In a Slack channel, Waka can use permitted team accounts and personal accounts the creator approved. Everyone there can read the results. A Slack thread can have one unfinished goal, including a paused goal.
- An account approval alone does not authorize sending email. Each send needs approval unless it is automatic for that account. If the creator leaves or loses channel access, Waka pauses.
- Web goals keep the last 500 messages while open, including pauses. After completion or stopping, the history expires after 90 days without a new message. The main web chat keeps the last 100 messages for seven idle days.
- Reminders and other scheduled tasks you ask for in a web goal conversation report in your main web chat. Once you add people, ask for reminders, websites with sign-in, web browsing and new account connections in your own main chat instead.
- Automatic work counts toward one total, including tools and work billed later. A step already underway can take the total over the limit. Waka pauses before the next step. The creator can approve a higher limit to continue. If the team runs out of credits, Waka also pauses and says so once. After an admin adds credits, the creator says “Resume”. When billing is off, the limit does not apply. One check often uses 300 credits or more, because Waka rereads the thread each time, so set a total that covers the checks you expect.

## Common misconceptions

Messages you start are billed as usual and do not use the goal’s limit. An unrelated email does not start work on this goal. If you get no reply, Waka can still check at the time it planned.
