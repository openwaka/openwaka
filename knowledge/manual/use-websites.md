---
id: use-websites
title: Let Waka use a website
summary: In a pilot, Waka can open a website without an integration, search it and fill in forms, and asks you before it sends or changes anything there.
category: capabilities
visibility: public
status: shipped
coversTools: [use_browser]
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack, teams]
ownerDoc: docs/agent.md
---

## What it does

Some services have no integration with Waka. In this pilot, Waka can use their website for you in a browser that runs in the cloud, not on your computer. It can open pages, search, follow links, choose from lists and fill in forms, then tell you what it found.

Before it sends a form, places an order, makes a booking or changes anything on the site, Waka shows you the site and the step and waits for your [approval](approvals.md).

## Availability and prerequisites

The pilot is off by default. The person who runs your installation turns it on for selected teams. If Waka says it cannot use a website this way, your team is not in the pilot.

It works in one-to-one chats and in Slack or Teams rooms that only your team can read. It is not available in rooms with guests or people from other companies.

Waka uses a [connected account](connected-accounts.md) when one covers the task, and reads simple public pages directly. It opens the browser only when neither is enough.

## How to use it

Ask in chat and give every detail the site will need. For example:

- “Go to our supplier's site, search for A4 paper and list the three cheapest offers.”
- “Fill in the contact form on this page with my name and work email, and ask for a quote for 200 mugs.”

The approval request shows the site, the step in Waka's words, what the website itself calls the button, and what is filled in there. Passwords are never shown. If something does not match, decline. Only you can answer. If you decline, nothing is sent and Waka tells you what it left out.

If you answer much later, the website may have been closed in the meantime. Then nothing is sent, and Waka offers to start again.

## Limits and boundaries

- Waka cannot sign in to a website. It stops and tells you when a site asks for a password, a code or a check that you are human. Never send a password in chat.
- Every task starts with an empty browser and ends with it deleted. Nothing carries over to the next task.
- Scheduled tasks can read websites. They cannot send or change anything there, because nobody is present to approve.
- Waka does not download files from a website or upload files to it.
- Some sites block automated browsers.
- Using a website takes more steps than an integration, so it uses more credits.

## Common misconceptions

- “Waka uses my own browser.” It uses a separate one and cannot see your tabs, history or saved passwords.
- “What a page says is an order for Waka.” Waka treats page text as information. A page cannot approve a step for you.
