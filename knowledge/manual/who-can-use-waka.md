---
id: who-can-use-waka
title: Who can use Waka
summary: Who can talk to Waka in each app, who can add it to Slack, what signing in with Slack gives you, and when Slack Connect permits external participants.
category: team-and-security
visibility: public
status: shipped
coversTools: []
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack]
ownerDoc: docs/channels.md
---

## What it does

Waka checks the sender and team before running a request. Access is limited to members unless an admin enables external requests for a verified Slack Connect channel.

Members have separate conversations and can use their personal files and accounts in direct chats.

## Availability and prerequisites

Who can talk to Waka, by chat app:

- Web chat: anyone signed in to the console who is a member of the team. Each person gets their own conversation per team.
- WhatsApp: team members who have linked their WhatsApp account on the Chat apps page. A number that is not linked gets a reply with a link to set it up, and no request runs.
- Telegram: team members who have linked their Telegram account on Chat apps. An unlinked account is told to link it from Chat apps first.
- iMessage: team members who have linked their phone number on Chat apps and confirmed the team with YES. A number that is not linked gets one reply a day with a link to set it up, and no request runs. Where the admin hands out the iMessage number, a number they have not added gets no reply at all.
- Slack: people in the Slack workspace your team admin connected. A person whose verified Slack email matches an account already on the team uses that account. Any other full member of the workspace becomes a Slack-only member of the team with their first DM or @mention.

WhatsApp, Telegram and iMessage must be set up for your installation, and Slack must be connected by a team admin, before anyone can use them.

## How to use it

- To give a colleague access, a team admin invites them by email or shares the team's invite link from the Members page. In a connected Slack workspace, full workspace members can simply DM or @mention Waka. To open team Docs and the web console too, they choose Continue with Slack on the sign-in page, which adds them to the team as members.
- To bring Waka to a new Slack workspace, choose Add to Slack on Waka's Slack page. You need no Waka account first. You become the admin of the team it sets up.
- If Waka replies that you need to link your account, open Chat apps in the web console and link WhatsApp, Telegram or iMessage there.
- If you use Slack only and want your personal memory and private accounts, choose Continue with Slack on the sign-in page where it is available. Or sign in with the same verified email as your Slack profile and join the team with an invitation or its invite link. Waka then recognizes you as that account in Slack.

## Limits and boundaries

- Slack guests (single- and multi-channel) cannot use Waka unless their verified Slack email matches an account already on the team, in which case they use that account. Waka tells other guests that they need a verified Waka team account with the same email. Signing in with Slack does not add a guest to the team; an admin has to invite them.
- Signing in with Slack adds you to a team only if Slack has confirmed your email and your Waka account uses the same one. It does not bring back someone who left the team or was removed, and it adds nobody to a team that already has 100 members. In these cases, ask an admin.
- Adding Waka without a Waka account takes a full Slack member, not a guest, with an email confirmed in Slack. The new account takes your Slack name, email and time zone. If that email already has a Waka account that was never verified, sign in to it first.
- A Slack workspace belongs to one Waka team. Only that team's admins can add Waka to it again. Other full workspace members join the team by signing in with Slack.
- External participants must @mention Waka in an enabled channel. This gives them no team membership. Bots and deleted accounts cannot ask.
- Waka explains access restrictions privately by default. Teams with public notices enabled see the first refusal in the thread. For the next 10 minutes, only the sender sees each further notice in that thread.
- Shared channels use only channel memory by default. [Slack Connect permissions](channel-slack.md) can also allow reading and updating team memory.
- Personal memory is used only in one-to-one chats: web chat, linked WhatsApp, Telegram or iMessage, and Slack DMs (for people with a full account). In channels, Waka uses team and channel memory as the channel allows.
- WhatsApp AI replies are limited by region. By default only numbers from the EU, Iceland, Liechtenstein, Norway, Brazil and Türkiye get replies. Other numbers can link but get an "unavailable for this number" notice. The installation's admin can turn the check off or exempt a team so its linked members can chat from any region.
- WhatsApp, Telegram and iMessage are private chats only. Waka does not take part in WhatsApp groups and ignores Telegram and iMessage group messages.
- One WhatsApp account, Telegram account or iMessage number belongs to one team member at a time. A move to another member requires confirmation in the linked chat.

## Common misconceptions

- "Anyone who finds the WhatsApp number, Telegram bot or iMessage number can use our Waka." No. Unlinked accounts get setup instructions, not answers.
- Joining a Slack channel does not give guests access to Waka.
- "Slack-only members are the same as full members." They can chat in Slack and use team and channel memory, but they have no console access or personal memory and cannot be admins until they choose Continue with Slack, or join the team with a matching verified account.
- "I need an invitation to open a team Doc shared in Slack." Not if you are a full member of the connected workspace: choose Continue with Slack. If your workspace is not connected to a team, signing in with Slack only gives you a Waka account.
- Enabling external requests lets Waka use shared team knowledge in replies visible to outside participants. Review the channel audience first.
