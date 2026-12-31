---
id: slack-goals
title: Ongoing goals in web chat, Slack and Microsoft Teams
summary: Start a goal, review its plan and credit limit, answer questions and decide who can follow progress.
category: automations
visibility: public
status: shipped
coversTools: [goal, reply_to_slack_goal_message]
coversSkills: []
coversChannels: [web, slack, teams]
ownerDoc: docs/scheduled-tasks.md
---

## What it does

Web and Teams goals start in private web chats.

## Availability and prerequisites

Web needs no chat app. Teams needs a web login. Use a private chat or a room without guests. In Slack, use a linked account in a DM or internal channel with Waka. Group DMs, guests and external channels are excluded.

## How to use it

1. Choose **Goals** → **New goal** or ask in main chat. Say “Book ten customer interviews by June 30, up to 3,000 credits.”
2. Check the plan and accounts. Edit the limit on the web before **Approve and start** or state it in Slack or Teams. Your Teams room sees the card. Only you approve. Ask for edits in chat. Work starts immediately on the goal page or in Slack. Checks default to hourly. Main chat and Teams start work in the new goal chat. The page shows progress and costs.
3. Follow Waka’s link. If **Goals** includes automations, ask privately “What’s running?” to see your goals across apps, pause, complete or resume them.
4. Ask “Which steps are done?” or “Check again Monday.” Answer and approve in chat, even days later. Teams also sends a private card. Rooms see only that you’re needed. Ask Teams for progress (in rooms, only for goals you started there). On the web, other words under a waiting card decline it and give the reason.
5. On the goal page, change the limit, pause, resume or stop. Pause stops checks immediately. Marking complete lets a running check finish without question or credit alerts. Blocked checks stay stopped. Reopening keeps approvals and restores watches. Raise the limit above spending as you reopen. Web questions wait unless you write. Waka posts results once. Web and Teams can email you for answers, pauses or results. Teams sends pause notices privately. Recent visitors skip alerts and cards. Teams posts results where you started, privately if a guest joined.
6. Choose **Hand over** to offer a web or Teams goal to a participant by email for 14 days. Work continues; you can withdraw the offer. Acceptance ends your goal and starts theirs privately with the plan, progress and remaining credits.

## Limits and boundaries

- When a watched Slack message triggers a goal, Waka can reply once in its thread, mentioning only the creator. It can’t see or filter message content. Both must be in the channel.
- **Who can see it** on the web shows who can read your entire chat, files and account results. Check before sharing. **Only me** keeps it private while you’re a member. **People I choose** invites up to 20 teammates by email. **Whole team** lets everyone read and admins adjust the limit. Only invitees and you can write.
- Whoever can open a Slack channel finds its goals under **Goals**, with plan, progress and result. Under **Team**, admins see what waits longest, and of other goals only numbers per person: open goals, credits used and how many wait over a day.
- While a goal is active, people you chose can write, answer Waka’s questions, attach files and ask for an earlier check. **Change** removes someone, **Only me** everyone. Work underway goes on, except what a removed person just asked for.
- New [Docs](online-docs.md) include you and team admins. **Only me** adds nobody unless requested. **People I choose** adds invitees. **Whole team** or a link in a Teams room’s result gives everyone access. Update access separately if people change. The requester (goal owner for checks) owns the Doc. Only they and admins can ask Waka to edit it here.
- Once others can read the conversation, Waka leaves personal files and private notes alone and asks before using your account for the group. Teammates and automatic checks can use team accounts. Checks also use yours, but ask once for each if others can read the goal or result.
- If you leave, admins can read your unfinished web goals with the conversation and choose **Take over**. After that or a handover, the new owner approves. Waka uses their accounts, those shared with them while the goal is private, and team accounts. Connect missing ones in **Integrations**. Waka does not remember the old conversation, so attach files again. Whoever was in it can open it (**Earlier conversation** on the new page). A Teams room gets the result only if the new owner is in it.
- Only the owner can approve, pause, resume, reopen, hand over or stop. In Slack channels, Waka can use permitted team accounts and personal ones the creator approved. A Slack thread can have one unfinished goal, even paused.
- Checks can send internally and delete recoverable items under your plan or later instructions. Waka [asks](approval-modes.md) before sending outside or to 10 or more people, spending, refunding, publishing, sharing or deleting for good, and when unsure. Tool settings still apply.
- If the creator leaves or loses channel access, Waka pauses. Others in the channel can ask for the goal again in a new thread. Slack goals have no handover.
- A goal you have not approved stays in your browser. Its waiting plan opens from [Activity](activity.md) on any device. **Start over** can be undone. Web goals keep the last 500 messages. They expire 90 days after a goal ends without a new one. On the web, the owner can still answer a pending question or approval below newer messages, even if the original has left the chat history. A paused check waits until you resume the goal.
- Reminders and automations from a web goal report in your main web chat. Once others can read it, ask there for these, websites with sign-in, web browsing and new accounts.
- Work after approval, checks, tools and late charges count. Checks often cost 300+ credits. Checks left are estimates. Work can exceed the cap. Raise it to resume. Your messages are billed separately. At zero credits, active goals pause with one alert. Top up to resume. No billing, no cap.

## Common misconceptions

Set one Gmail deadline. Waka checks now and on resume, then waits for free. A failed watch keeps its deadline. Alerts may lag. At the deadline it checks once and follows your plan or asks you. A reply then can cost an extra turn. Active watches still catch late replies.
