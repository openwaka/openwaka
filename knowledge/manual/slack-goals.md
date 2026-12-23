---
id: slack-goals
title: Ongoing goals in Slack
summary: Ask Waka to work toward a result over several days, check progress in the same thread, approve actions and set a total credit limit.
category: automations
visibility: public
status: beta
coversTools: [goal]
coversSkills: []
coversChannels: [slack]
ownerDoc: docs/scheduled-tasks.md
---

## What it does

Give Waka a result to work toward, such as ten confirmed customer interviews by January 15. Waka keeps the conversation in one Slack thread. It chooses when to check back and can also continue when a matching event arrives, such as a reply to an email or a change to an order.

## Availability and prerequisites

Use a thread in a direct message with Waka or an internal Slack channel. You need a linked team account. Channels shared with another company and group direct messages are excluded. Invite Waka to the channel first.

## How to use it

1. Say “Book ten customer interviews by January 15. Count only confirmed appointments. Spend up to 3,000 credits.”
2. Check the result, steps, accounts and total credit limit on the card. Work starts only after you approve.
3. Return to the same thread to ask “Which steps are done and what are you waiting for?” or say “Check again next Monday.” Waka can ask for a decision there. Use the buttons on the card even if you return hours later. Waka's updates follow the language you use in the thread, whatever the team's reply language is.
4. Say “Pause this goal” to put it on hold. Say “Resume” to continue, or “Stop this goal” to end it permanently. When it finishes, Waka posts the full result in the thread, or a link to it.
5. Open **Goals** in the console menu to see every goal you started, with its plan, history, next check, credits used and result. You can pause, resume or stop a goal there and change its credit cap. When a goal is marked “Waiting for you”, the page shows what Waka needs and opens the Slack thread where you answer.

## Limits and boundaries

- One unfinished goal per thread, including a paused one. Start goals, answer Waka and approve actions in Slack. The console cannot do that. The Goals page shows only goals you started, also if you are an admin. The follow-up limit of three changes in seven days applies only to ordinary tasks.
- Waka acts as the creator. In a channel it can use allowed team accounts and the personal accounts the creator approves for this goal. Everyone in the channel can read what Waka finds. Only the creator can approve another account or an action. Permission to use an account does not give permission to send mail. Unless sending is automatic for that account, each send needs approval.
- Other members can ask about progress. Only the creator or a team admin can change the credit limit. Only the creator can resume. If the creator leaves the team or loses access to the channel, Waka pauses and says so in the thread.
- Automatic work counts toward one total, including tools and work billed later. A step already underway can take the total over the limit. Waka pauses before the next step. The creator can approve a higher limit to continue. If the team runs out of credits, Waka also pauses and says so once. After an admin adds credits, the creator says “Resume”. When billing is off, the limit does not apply. One check often uses 300 credits or more, because Waka rereads the thread each time, so set a total that covers the checks you expect.

## Common misconceptions

Messages you start are billed as usual and do not use the goal’s limit. An unrelated email does not start work on this goal. If you get no reply, Waka can still check at the time it planned.
