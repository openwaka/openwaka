---
id: who-can-use-waka
title: Who can use Waka
summary: Who can talk to Waka in each app, who can add it to Slack, what signing in with Slack gives you, and when Slack Connect permits external participants.
category: team-and-security
visibility: public
status: shipped
coversTools: []
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, email, slack, teams]
ownerDoc: docs/channels.md
---

## What it does

Waka checks the sender and team. Only members can ask unless an admin allows external requests in a verified Slack Connect channel.

Members have separate conversations. Direct chats can use personal accounts. For saved files, see [Files, code and media](files-and-code.md).

## Availability and prerequisites

Chat access depends on the app:

- Web chat: signed-in team members each have their own conversation per team.
- WhatsApp: link your account in Chat apps. Unlinked numbers receive a setup link instead of an answer.
- Telegram: link your account in Chat apps. Waka directs unlinked users there.
- iMessage: link your phone number in Chat apps and confirm the team with YES. An unlinked number gets at most one setup link an hour, and no request runs. Numbers an admin must add first get no reply until then.
- Email: write from your verified login address, if [email](channel-email.md) is on for your team. Unknown senders get one sign-in link a day.
- Slack: Waka uses your team account if its email matches your verified Slack email. Other full members join as Slack-only members on first DM, @mention, form response or [eligible channel post](channel-slack.md).

WhatsApp, Telegram, iMessage and email need installation setup. Slack requires a connected workspace.

In the [Microsoft Teams pilot](channel-teams.md), eligible employees can chat privately or in verified internal rooms. Waka uses your existing membership if your Teams email and Microsoft sign-in name both match exactly one member’s verified email, or you connected it in **Profile**. With auto-join enabled, eligible employees join on their first DM or internal mention. With it off, only current members, even Teams-only, have access. Auto-join cannot restore removed members. In **Chat apps → Microsoft Teams → Manage**, admins can limit Teams use to chosen people or block some by email. Admins can always use Waka. Others learn whom to ask. Only existing members can follow up without a mention after an internal reply or scheduled result. In the external-room preview, existing internal members must mention Waka in a verified room. Guests and people from other organizations cannot ask. Other unmentioned messages never enroll anyone or trigger a notice.

## How to use it

- Admins can invite colleagues by email or share the invite link from Members. Full members of a connected Slack workspace can DM or mention Waka. Choose Continue with Slack to join and open Docs and the console.
- Add to Slack creates a team without a prior account, subject to [early access](early-access.md) where required. You become admin.
- If Waka asks you to link WhatsApp, Telegram or iMessage, open Chat apps in the web console.
- To use personal memory and private accounts in Slack, choose Continue with Slack where available, or join by invitation or invite link with your matching verified email.

## Limits and boundaries

- Continue with Microsoft Teams, where offered, opens the console and room files with your work account. You keep your Teams chats and tasks. If you connected it in **Profile**, sign in this way once to add older Teams chats. With auto-join on, employees also join the team unless Teams access lists exclude them. Guests and removed members do not.
- Slack guests need an admin’s invitation and a verified Slack email matching their team account. Signing in with Slack alone cannot add them. Waka tells other guests which account they need.
- Joining through Slack sign-in requires a confirmed Slack email matching your Waka account. It cannot re-add former members or add someone to a team at its 100-member limit. Ask an admin.
- To install without a Waka account, you must be a full Slack member with a confirmed email. Your account uses your Slack name, email and time zone. If an unverified account already uses that email, sign in to it first.
- A Slack workspace connects to one team. Only its admins can reinstall Waka. Full workspace members can join by signing in with Slack.
- External participants must @mention Waka in an enabled channel. This gives them no team membership. Bots and deleted accounts cannot ask.
- Waka explains access restrictions privately by default. Teams with public notices enabled see the first refusal in the thread. For 10 minutes, only the sender sees further [notices](slack-notices.md) there.
- Shared channels use only channel memory by default. [Slack Connect permissions](channel-slack.md) can also allow reading and updating team memory.
- Personal memory is used only in one-to-one chats: web chat, email, linked WhatsApp, Telegram or iMessage, and Slack or pilot Teams DMs (for people with a full account). In channels, Waka uses team and channel memory as the channel allows.
- WhatsApp AI replies are limited by region. By default only numbers from the EU, Iceland, Liechtenstein, Norway, Brazil and Türkiye get replies. Other numbers can link but get an "unavailable for this number" notice. The operator can turn this off or exempt a team.
- WhatsApp, Telegram and iMessage are private chats only, not groups.
- One WhatsApp account, Telegram account or iMessage number belongs to one team member at a time. A move to another member requires confirmation in the linked chat.

## Common misconceptions

- "Anyone who finds the WhatsApp number, Telegram bot or iMessage number can use our Waka." No. Unlinked accounts get setup instructions, not answers.
- Joining a Slack channel does not give guests access to Waka.
- Slack-only members can chat and use team and channel memory. To gain console access, personal memory or eligibility for an admin role, join with Continue with Slack or a matching verified account.
- Full members of a connected Slack workspace can open team Docs by choosing Continue with Slack. In an unconnected workspace, Slack sign-in only creates a Waka account.
- Enabling external requests lets Waka use shared team knowledge in replies visible to outside participants. Review the channel audience first.
