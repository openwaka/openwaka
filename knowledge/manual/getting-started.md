---
id: getting-started
title: Getting started
summary: From sign-up to your first result: sign in, create or join a team, chat in the console or a linked chat app, optionally connect a service, and ask Waka for something.
category: getting-started
visibility: public
status: shipped
coversTools: []
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack]
ownerDoc: docs/auth-and-teams.md
---

## What it does

Waka is an AI teammate in the web console and, once set up, in WhatsApp, Telegram, iMessage and Slack.

## Availability and prerequisites

- You need an email address. On the hosted service, sign up at openwaka.com; if your organization runs its own Waka installation, use the address its admin gives you.
- On openwaka.com, Slack, connected services, live web data and billing are set up; the Chat apps page shows which other chat apps you can link. On your own installation, its admin decides which of these are available, and anything not set up shows as not set up in the console.
- Everything you do happens inside a team. Your chats, team files, connections and credits belong to the team you are working in.

## How to use it

Starting from Slack? Choose Add to Slack on Waka's Slack page and approve it in Slack. You need no account first: Waka signs you in with your Slack email, sets up a team named after your workspace and connects Slack in one step. If you manage one team without Slack, it uses that team. Then send Waka a direct message. Where [early access](early-access.md) is required, this works only after your application is approved. Invitations and automatic joining need no approval.

From an approval email, verify your application email, create your company-named team, then receive credits. Existing members choose first. Chat opens with Waka's free greeting about your task; setup is optional. See [Early access](early-access.md).

1. Sign in. On the sign-in page, either enter your email and a password (choose Create account the first time; passwords have at least 12 characters), or, where email sign-in is available, enter your email and type the 6-digit code it sends you. You may also see Continue with Google, Slack, Microsoft Teams or AIsa. Slack and Teams also add full members to their team.
2. Get a team. If someone sent you an invitation or a team join link, open it and sign in there to join their team. Otherwise, name your team. On an installation without Slack, also choose where to talk to Waka: your own WhatsApp, Telegram or iMessage, or web chat. You become the team's admin. If you signed in from a link Waka sent you, such as the link in an unlinked Telegram chat, Waka creates a team named Default instead and opens that link. Where your installation allows several teams (openwaka.com does), you can create more later with Create team in the sidebar’s team menu. Your own installation defaults to one team. The first account creates it. Others join by invitation, invite link or eligible Slack or Teams sign-in.
3. Setup shows three steps and their rewards: add Waka to Slack or, in the [pilot](channel-teams.md), Microsoft Teams, connect a tool, and invite your teammates. Without either, the first step links the chat app you chose. Use an active account you can access, an enabled MCP server or an enabled custom API with saved credentials; expired accounts and unfinished sign-ins do not count. Some installations require the first two: Chat, Automations, Docs, Skills, Members and personal chat apps stay locked for a new team's admins, not teammates, until both are done. Elsewhere all are optional. Below, Let Waka do it sends what you typed as a one-off task; the result arrives in your linked chat app or web chat.
4. Invite your teammates (admins). On the Members page, choose Invite people to invite by email or share the team join link.
5. Start chatting. The Chat page opens after setup and every time you sign in. In a new conversation Waka opens with a short self-introduction and a few things it can do for your team.
6. On Chat apps, choose **Connect** next to WhatsApp, Telegram or iMessage for yourself. Admins can choose **Add to Slack** to connect the team workspace.
7. Optionally, connect a service. On the Integrations page, connect an account at an outside service so Waka can read and act in it.
8. Ask for something. Write your request in plain words, for example "Summarize this page for me" with a link, or "Every Monday at 9, send me a list of open tasks". Before it does something that needs your OK, Waka asks you to approve.
9. Find your result. Waka answers in the chat where you asked. Files it sends arrive as a private download link in web chat and as attachments in chat apps. Scheduled results return there by default. In [Slack](channel-slack.md), you can have Waka message a teammate or move your team report to a channel. Send `!stop` to stop a reply or `!mute` to pause automatic replies in a channel thread.

## Limits and boundaries

- WhatsApp, Telegram, iMessage and Slack appear only once they are set up for your installation.
- If email codes are enabled and mail is unavailable, retry when delivery resumes. Linking a sign-in provider or adding an email requires signing in within the last 15 minutes. The first time an existing account verifies its email, reconnect its WhatsApp, Telegram and iMessage accounts in Chat apps.
- Passwords cannot be reset, so keep yours safe.
- A team join link always makes you a member; only an invitation can make you an admin. An invitation works only for the email address it was sent to.
- On a single-team installation, if sign-in does not add you to the team, you see Ask for an invitation. Ask an admin or use a join link.
- A team can have up to 100 members, not counting people who use Waka only through Slack or Microsoft Teams.
- With billing on, eligible accounts can receive [starter credits](credits-and-billing.md) once. The team reward requires two members with verified emails or a paid plan.

## Common misconceptions

- "I need a chat app to use Waka." Usually not. Web chat works right after sign-in, unless your installation requires the first two setup steps.
- "Joining a colleague's team means I have to sign up first." No. Open their invitation or join link and sign in or create your account on that page.
- "Each chat app is a separate Waka." No. Web chat, WhatsApp, Telegram, iMessage and Slack all reach the same team's Waka; each app keeps its own conversation, while files and memory carry across.
