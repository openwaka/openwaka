---
id: slack-goals
title: Ongoing goals in web chat and Microsoft Teams
summary: Start a goal, review its plan and credit limit, answer questions and decide who can follow progress.
category: automations
visibility: public
status: shipped
coversTools: [goal]
coversSkills: []
coversChannels: [web, slack, teams]
ownerDoc: docs/scheduled-tasks.md
---

## What it does

Web and Teams goals start in private web chats. Waka can act on replies or order changes.

## Availability and prerequisites

The web needs no chat app. Teams requires a web login. Use a private chat or a room without guests. If Slack goals are enabled, use a linked account in a direct message or internal channel with Waka. Group messages and shared external channels are excluded.

## How to use it

1. Open **Goals** and choose **New goal**, or ask in the main web chat. Say “Book ten customer interviews by June 30. Spend up to 3,000 credits.”
2. Review the result, steps, accounts and credit limit. On the web, edit the limit and choose **Approve and start**. In Slack or Teams, state the limit before approval. Everyone in a Teams room sees the card. Only you can approve and start. Request other changes by message. On the goal page, work starts immediately. Here and in Slack, Waka checks again about an hour after approval by default, unless it sets another time. From main chat or Teams, Waka starts in the new goal chat. The open page updates steps, credits and messages.
3. **New goal** opens the goal page. Otherwise follow Waka’s link. Waiting goals come first and count toward the menu badge. Slack links open the thread.
4. Ask “Which steps are done?” or “Check again Monday.” Answer and approve in chat, even days later. Teams also sends a private card. Rooms see only that you’re needed. Ask Teams for progress (in rooms, only for goals you started there). On the web, other words under a waiting card decline it and give the reason.
5. Change the limit, pause, resume or stop on the goal page. Pending web questions wait through a pause unless you write. Waka posts the full result once in chat. If a Slack post is missing, open Goals for the saved result. Web and Teams goals can email you when waiting, paused or done. Teams sends a private pause notice too. Recent visitors skip alerts and cards. Teams posts results where you started, privately if a guest joined.
6. Choose **Hand over** to offer a web or Teams goal to a participant by email for 14 days. Work continues and you can withdraw the offer. Acceptance ends your goal and starts theirs privately with the plan, progress and remaining credits.

## Limits and boundaries

- **Who can see it** on the web shows who can read your entire chat, files and account results. Check before sharing. **Only me** keeps it private while you’re a member. **People I choose** invites up to 20 teammates by email. **Whole team** lets everyone read and admins adjust the limit. Only invitees and you can write.
- Whoever can open a Slack channel finds its goals under **Goals**, with plan, progress and result. Under **Team**, admins see what waits longest, and of other goals only numbers per person: open goals, credits used and how many wait over a day.
- While a goal is active, people you chose can write, answer Waka’s questions, attach files and ask for an earlier check. **Change** removes someone, **Only me** everyone. Work underway goes on, except what a removed person just asked for.
- New [Docs](online-docs.md) include you and team admins. **Only me** adds nobody unless requested. **People I choose** adds invitees. **Whole team** or a link in a Teams room’s result gives everyone access. Update access separately if people change. The requester (goal owner for checks) owns the Doc. Only they and admins can ask Waka to edit it here.
- Once others can read the conversation, Waka leaves personal files and private notes alone and asks before using your account for the group. Teammates and automatic checks can use team accounts. Checks also use yours, but ask once for each if others can read the goal or result.
- If you leave, admins can read your unfinished web goals with the conversation and choose **Take over**. After that or a handover, the new owner approves. Waka uses their accounts, those shared with them while the goal is private, and team accounts. If one is missing, they connect it in **Integrations** first. Waka does not remember the old conversation, so attach files again. Whoever was in it can open it (**Earlier conversation** on the new page). A Teams room gets the result only if the new owner is in it.
- Only the creator can approve, pause, resume, hand over or stop. In Slack channels, Waka can use permitted team accounts and personal ones the creator approved. A Slack thread can have one unfinished goal, even paused.
- Checks can send internally and delete recoverable items under your plan or later instructions. Waka [asks](approval-modes.md) before sending outside or to 10 or more people, spending, refunding, publishing, sharing or deleting for good, and when unsure. Tool settings still apply.
- If the creator leaves or loses channel access, Waka pauses. Others in the channel can ask for the goal again in a new thread. Slack goals have no handover.
- A goal you have not approved stays in your browser. Its waiting plan opens from [Activity](activity.md) on any device. **Start over** can be undone. Web goals keep the last 500 messages. Once a goal ends, they expire after 90 days without a new one.
- Reminders and other automations you ask for in a web goal report in your main web chat. Once others can read it, ask there for these, websites with sign-in, web browsing and new accounts.
- The limit includes initial work, checks, tools and late charges. Initial work and steps underway can exceed it. Waka then pauses until you raise it. Your messages are billed separately on the web. If team credits run out, Waka pauses and tells you once. The creator can resume after an admin adds credits. With billing off, no limit applies. Rereading the thread often costs 300 credits or more per check.

## Common misconceptions

Set one Gmail deadline. Waka checks now and on resume, then waits at no cost. It warns if setup fails. Alerts may lag. At the deadline it checks once and follows your plan or asks you. Replies during that check can cost an extra turn. Active watches still catch late replies.
