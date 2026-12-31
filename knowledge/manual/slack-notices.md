---
id: slack-notices
title: Cards, drafts and notices in Slack
summary: Where approval cards, drafts and private notes from Setall appear in Slack, what a pressed button did, and why Setall did not answer or post.
category: chat-apps
visibility: public
status: shipped
coversTools: [post_to_slack_channel]
coversSkills: []
coversChannels: [slack]
ownerDoc: docs/channels.md
---

## What it does

Setall answers where you asked. If your next step is somewhere else, or Setall cannot do what you asked, you get a short note in the same place. Usually only you can see it.

## Availability and prerequisites

You do not need to set anything up. In a channel that only your team can read, approval cards and drafts stay in the thread. If people outside your team can read the channel, or Setall cannot check who can, they come to your DM with Setall. The exception is a Slack Connect channel where an admin turned on automatic replies. There, cards and replies appear in the thread, where everyone can see them.

## How to use it

- **Ask a follow-up.** After a task, Setall may offer up to three buttons. In a verified internal channel, each member can ask each question once. The thread shows who asked and the button text. Setall answers with that person's access. The buttons stay until the original requester writes again, sets the schedule on that card or seven days pass. Only the requester can set a schedule or use buttons in direct messages. Approval cards keep their own rules. If Setall is still waiting for you in the thread, finish that step first, then click. Admins can turn suggestions off in Members → Settings.
- **Open a card that is in your DM.** Follow the link in the note that Setall leaves in the thread where you asked. Other people see neither the note nor the card.
- **Post in a channel with people from outside.** Ask in an internal channel: “Post this summary in #partner-launch.” The card with the text appears in the same thread, and only you can approve it. **View all** shows the rest of a long text. Setall then replies there with a link to the post.
- **See what a button did.** One line replaces the draft in your DM: posted, with a link, or discarded. If Setall could not post, it tells you why and the draft stays. Fix the cause, for example invite @Setall to the channel, and press the button again.
- **Continue while Setall waits for a colleague.** If you mention Setall in a thread where someone else still has to finish a step, Setall says who. If it cannot wait, mention Setall in a new thread.
- **Stop or mute.** If there is no reply to stop, or Setall does not follow the thread, `!stop` and `!mute` tell you so. Automations and goals keep running. Pause them on their own pages.
- **Find out why an automation did not post.** If an [automation](scheduled-tasks.md) cannot run or post in its Slack channel, its creator gets a DM with the reason and a link to the run. To get the results in that DM from now on, reply as the message suggests. If a draft did not reach the DM, **Send again** on the run sends a new one. Its attachments are not saved, so run the automation again if you need them.

## Limits and boundaries

- A draft in your DM is valid for 24 hours. Then Setall says that it expired and was not posted. Ask again for a new one.
- Slack may remove private notes, for example when you reopen the app. The card stays in your DM with Setall.
- If you cannot use Setall in a channel, the note says what helps, such as an invitation from an admin.
- If Setall lacks a Slack permission, it names the admins to ask and links to Chat apps, where an admin can reconnect Slack.
- Setall reports the same problem with an automation once, until a run succeeds. If you choose Run now, it tells you every time. A draft from an automation comes only to its creator’s DM, without a note in the channel.
- If Slack does not accept the DM either, the automation’s run history shows the problem.

## Common misconceptions

- "Setall ignored me." Look for a note in the thread that only you can see, and check your DM with Setall. In a thread that Setall does not follow, mention @Setall.
- "Setall posts the draft if I do nothing." No. Without your approval, it is never posted.
