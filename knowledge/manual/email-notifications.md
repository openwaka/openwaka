---
id: email-notifications
title: Emails from Waka
summary: Which emails Waka sends (sign-in codes, invitations, team and account changes, billing, automations, expired accounts), who gets each one and in which language.
category: workspace
visibility: public
status: shipped
coversTools: []
coversSkills: []
coversChannels: [web]
ownerDoc: docs/auth-and-teams.md
---

## What it does

When email is set up on the installation, Waka sends short emails about your account, your team and your work. Each email has a heading, a few lines and usually a button that opens the right page in the web app, and says at the bottom why you received it.

Emails to you:

- Sign-in codes and secondary verification codes.
- When [email to Waka](channel-email.md) needs your confirmation, Waka sends a separate notice to your verified sign-in address. It contains no original content and only opens Chat apps. Ignore it if you didn’t send the message. Waka sends at most one notice per account every 24 hours. A successful confirmation resets the limit. If you confirm one message and leave, Waka won’t remind you about the others. You’ll get another notice only when a new email needs confirmation. The limit stays in place if you ignore the notice, choose **Not mine** or the confirmation fails.
- Where [early access](early-access.md) is enabled, approval in your application's language, with its expiry date. Activate your account and create the eligible team before that date to receive US$200. A resend replaces the link without extending approval. Declining sends no email.
- A welcome email when you create an account. Accounts created with Continue with Slack or Add to Slack do not get one.
- A confirmation after your account is deleted.
- An invitation when an admin invites you to a team.
- When an admin removes you from a team, when your role changes between Admin and Member, or when a team you belong to is deleted.
- When someone accepts an invitation you sent.
- For an automation of yours that runs on a schedule and sends to web chat: the start of each new result, a notice with a link to the run when one fails, and a question whether you still need it when nobody seems to read the results.
- When one of your own connected accounts expires, or one of your personal MCP servers needs a new sign-in.
- When a teammate asks to see a Doc you created and Waka cannot reach you in Slack, Teams, Telegram or iMessage. If the creator left the team, up to five admins get this email instead.
- When you get access to a Doc you asked for and Waka cannot reach you in those apps.

Emails to team admins:

- When someone joins the team with the invite link.
- When a team connected account expires, or a team custom MCP server needs a new sign-in.
- Billing: payment received (plan credits or a top-up), a failed renewal, a reminder about a day before an unpaid renewal's grace period ends, a subscription that ended, top-up invoices and reminders, budget and usage alerts, and members' requests for more credits.

When a connected account expires and your team uses Waka in Slack, Waka sends you a Slack direct message with a Reconnect link instead. You get the email only if that message cannot be delivered.

## Availability and prerequisites

Emails need email to be set up on the installation; on the hosted service at openwaka.com it is. Without it, Waka sends no email and everything else keeps working: invitations become links to copy, and the notices listed here are simply not sent, except expired accounts in Slack.

Billing emails go to up to five of the team's earliest admins with a verified email address. Emails go only to real addresses, never to placeholder accounts created for chat apps.

## How to use it

- Language: each email uses the language saved on your Profile. Sign-in codes use the language of the page you were on, and so does the welcome email when no language is saved yet.
- Links: buttons open the page you need, such as Members, Billing, Automations or Integrations. Sign in if asked.
- Pictures: the Waka logo and fonts load from the installation's website. If your email app blocks images, the text still reads in full.

## Limits and boundaries

- You cannot turn off individual emails. Sign-in codes, invitations and billing emails are needed to use Waka.
- The automation email contains about the first 400 characters of the result, so that part is stored in your mailbox. The full result stays in web chat.
- Emails are sent once, as things happen. If sending fails, Waka does not retry and the action itself still goes through.
- Waka does not send marketing email, onboarding sequences or reminders to come back.

## Common misconceptions

- A reply to one of these emails does not reach Waka or your team. To write to Waka by email, use the address in Chat apps, if your team has it. See [Email Waka](channel-email.md).
- An email does not grant access. A removed member stays removed even if they open an older invitation email.
- Results that go to WhatsApp, Telegram, iMessage or Slack arrive in that chat, not by email. Automations started by an event send no email.
