---
id: use-websites
title: Let Setall use a website
summary: Once a team admin turns it on, Setall can open a website without an integration, search it and fill in forms. You sign in there yourself, and Setall asks before it sends or changes anything.
category: capabilities
visibility: public
status: shipped
coversTools: [use_browser]
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack, teams]
ownerDoc: docs/agent.md
---

## What it does

Some services have no integration with Setall. Setall can use their website for you in a browser that runs in the cloud, not on your computer. It can open pages, search, follow links, choose from lists and fill in forms, then tell you what it found.

If the site needs you to sign in, Setall sends you a link to its browser. You sign in there yourself, and Setall goes on with the task.

Before it sends a form, places an order, makes a booking or changes anything on the site, Setall shows you the site and the step and waits for your [approval](approvals.md).

## Availability and prerequisites

Using websites is off by default. A team admin turns it on for the whole team: in **Settings → Members**, open the **Settings** tab and switch on **Use websites in a cloud browser**. Admins can also ask Setall [in chat](change-settings-in-chat.md). Other members see whether it is on. If the switch is missing, your installation does not offer this to your team.

It uses more credits than an integration, because a website takes more steps. There is no separate charge.

It works in one-to-one chats and in Slack or Teams rooms that only your team can read. It is not available in rooms with guests or people from other companies.

Setall uses a [connected account](connected-accounts.md) when one covers the task, and reads simple public pages directly. It opens the browser only when neither is enough.

## How to use it

Ask in chat and give every detail the site will need. For example:

- “Go to our supplier's site, search for A4 paper and list the three cheapest offers.”
- “Fill in the contact form on this page with my name and work email, and ask for a quote for 200 mugs.”

The approval request shows the site, the step in Setall's words, what the website itself calls the button, and what is filled in there. Passwords are never shown. If something does not match, decline. Only you can answer. If you decline, nothing is sent and Setall tells you what it left out.

If you answer much later, the website may have been closed in the meantime. Then nothing is sent, and Setall offers to start again.

When a site asks for a password, a code or a check that you are human:

1. Setall sends you a message with the reason and a link to open the browser. It works on a computer and on a phone.
2. Sign in on the website shown there, then choose **Done**. If you do not want to, choose **Skip**. You can also answer in the chat. Setall waits 14 minutes. Unsent text in a form field is removed. Text you leave in an editor, such as a mail draft, stays, and Setall can read it. Afterwards you can close the page. The result comes to the chat where you asked.
3. Setall asks for your approval before its first step on each site you signed in to, and tells you what it plans to do there. After that it asks only before it sends or changes something.

To stay signed in for later tasks, tick **Stay signed in to** with the site's name before you choose **Done** on that page. You see the box only when you asked in your one-to-one chat with Setall. Setall then uses this sign-in only in your private chats and in scheduled automations that you created and that report to you alone. In a chat, each new task still asks you before its first step there. To take it back, tell Setall there, or open **Profile**, find the website under **Signed-in websites** and choose **Remove**.

In web chat, choose **Watch the browser** to see Setall work. It appears under the message while Setall uses a website. On that page you can also choose **Take control** to use the website yourself. Setall waits until you choose **Done**.

## Limits and boundaries

- Setall never asks for your password. Type it only on the website in Setall's browser, never in chat. Setall cannot see what you type there, but it can read what the website shows after you sign in.
- Only the person who asked can open the browser, not even an admin. You need to be signed in to the web console.
- Every task starts with an empty browser and ends with it deleted. Only the websites you chose to stay signed in to carry over. Setall keeps that sign-in encrypted, without your password, and deletes it after 30 days without use or when you leave the team.
- A website can sign you out at any time. Setall then asks you to sign in again. Removing a website in your profile deletes Setall's copy. To end the session everywhere, sign out on the website too.
- After you sign in, Setall can open only the sites you used in its browser. For another one, it asks you to open it.
- Passkeys and security keys do not work in Setall's browser. Choose a password or a code instead.
- Some installations cannot show Setall's browser. Setall then tells you that the site needs a sign-in, and stops.
- Automations can read websites. On a site you stay signed in to, your own scheduled automation can open pages there and follow links. Automations cannot sign in, send or change anything, because nobody is present.
- Setall does not download files from a website or upload files to it.
- Some sites block automated browsers.
- When an admin turns it off, Setall stops using websites, also in a task that is running. Websites you stay signed in to are kept but not used. You can still see and remove them, and they are deleted after 30 days without use.

## Common misconceptions

- “Setall uses my own browser.” It uses a separate one and cannot see your tabs, history or saved passwords. That is why a site you are signed in to on your computer asks you again.
- “What a page says is an order for Setall.” Setall treats page text as information. A page cannot approve a step for you.
