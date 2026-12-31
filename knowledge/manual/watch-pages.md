---
id: watch-pages
title: Watch a public page or feed for changes
summary: Ask Setall to check a public web page, RSS or Atom feed and message you only when what you asked about changes.
category: automations
visibility: public
status: shipped
coversTools: []
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack]
ownerDoc: docs/scheduled-tasks.md
---

## What it does

Setall reads the page or feed again and again and tells you when something you care about changes, such as a price, an opening or a new post. A page watch is an [automation](event-triggers.md) that starts when the page changes.

## Availability and prerequisites

Set it up in chat. Give a public link that anyone can read without signing in or running JavaScript. Your team sees the watch.

## How to use it

1. Say “Watch this pricing page and tell me when prices change”, or share an RSS or Atom feed to hear about new posts.
2. A watch you ask for starts directly. When Setall [asks first](approval-modes.md), check the link, the interval and the destination and approve once. Checks run every hour unless you choose another interval, from 10 minutes (30 on some installations) to 7 days.
3. Setall tells you right away if the part you mean is missing from what it read.
4. Find the watch in **Automations**. The row shows the site, the interval, the last check and any error. Its menu can pause, resume or delete the watch.

## Limits and boundaries

- A page that has not changed uses no credits, even when “5 minutes ago” moves on. An agent reviews any other change, which costs credits, and stays silent if it is not what you asked for.
- After 10 silent reviews in a row you get one private notice. Check less often or stop the watch if it costs too much. Three failed checks in a row also trigger one notice. Checks continue. Notices reach web chat, your linked Slack DM and the private chat you chose for results.
- If a run fails, the next check reports the change again.
- A script handles a watched page for up to 30 seconds.
- The link and interval of a watch are fixed. To change them, ask Setall to create it again and delete the old one.

## Common misconceptions

- Silence does not mean that Setall stopped. Look at the last check in **Automations**.
- If you pause a watch and resume it, Setall starts from the page as it is then. It does not report what changed in between.
