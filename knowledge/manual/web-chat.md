---
id: web-chat
title: Web chat
summary: Chat with Waka on the Chat page: one private conversation per team, streamed replies, clickable approvals, private downloads, and in-chat WhatsApp/Telegram/Slack connect cards.
category: chat-apps
visibility: public
status: shipped
coversTools: [read_other_chat]
coversSkills: []
coversChannels: [web]
ownerDoc: docs/channels.md
---

## What it does

The Chat page of the Waka web console is a private one-to-one conversation between you and your team's Waka. It uses the same skills, files and connections as WhatsApp, Telegram, iMessage and Slack. Replies stream in as Waka writes them, and results of automations you created here appear in the same conversation.

## Availability and prerequisites

- Web chat works as soon as you sign in, unless your installation has a new team's admin [finish two setup steps](getting-started.md) first. The console opens on the Chat page.
- You get one conversation per team. Switching team in the console opens that team's conversation.

## How to use it

Type `!` to see [reply commands](model-selection.md) and their models. Click one or use the arrow keys and Enter or Tab. Escape closes the menu. Waka highlights recognized commands while you type and in your sent message.

- Open Chat and type your request. In an empty conversation, Waka first introduces itself in your language: a few things it can do with your team's skills and connections, and which chat apps are available. That first reply counts as a normal request.
- Until your first message, a few playbook cards sit above the message box. Click one to put its request in the box, edit it if you like, and send. Browse all skills opens the Skills page.
- Type / at the start of the message box to pick a skill by name; your message highlights it. On the Skills page, Try in chat opens Chat with that skill's sample request filled in.
- Approvals and questions appear as buttons under Waka's reply. Click one, type its number or label, or reply in your own words to a single action (see [Approvals](approvals.md)). Buttons lock once you choose or once the conversation moves on. Cards for [Google comments](google-comments.md) stay open and need a click. Requests to sign in to a connected service or connect WhatsApp, Telegram or Slack (for admins) appear as a link or button card in chat.
- When several emails wait for one approval, each keeps its paragraphs under its recipient and subject. Untick any you do not want to send.
- To pick up a private chat from another app, say "continue the quote from Telegram". Waka reads it and answers here.
- To send Waka images or files, click the paperclip button, drag them onto the message box, or paste a screenshot. Each file uploads right away; send once they are ready, with or without text. Your images and videos show in your message, and other files appear as links only you can open.
- While Waka works, use **Steer** to add details now or **Queue** to send after the reply. Your browser remembers the mode. Press Command+Shift+Enter or Ctrl+Shift+Enter to switch for one message.
- Edit, remove or send queued messages early. Leave the composer empty to edit. The queue waits for answers and approvals. **Stop** interrupts work and pauses the queue. Leaving the page clears it.
- Drop files anywhere in chat. With space for another file, pasting 2,000 characters or 30 lines creates a text attachment. Choose **Keep inline** to put it back in your message. Completed uploads remain in your private files.
- You can close the page while Waka works. When you come back, on any device, or after a lost connection, it shows "Still working…" until the answer appears by itself, for up to 30 minutes. A later answer still appears. If Waka is waiting for you, you see its question or approval instead. You can press **Stop** or send another message meanwhile.
- Files Waka sends arrive as a download link that only you can open. Images (PNG, JPEG, GIF, WebP) and videos (MP4, WebM, MOV) also show in the reply: click an image, or a video's expand button, to view it larger. Other files, including SVG, have a type icon before the link and a card with the name and type at the end of the reply; click either to download.
- A linked [Doc](online-docs.md) has the Doc icon before the link and a card at the end of the reply; click either to open it in a new tab.
- Each file or Doc gets one card, in the order the reply first mentions them. Cards appear once the reply has finished.
- Clicking an email address in a reply copies it. It does not open your mail app.
- Below each finished reply, Copy copies it as Markdown. Replies that ask for an approval or a sign-in have no Copy button.
- Above the message box, a note can point to chat apps your team offers that you have not linked yet. You can dismiss it.

## Limits and boundaries

- A message can carry up to 10 files of at most 25 MB each. You can attach voice recordings, but Waka does not transcribe them here. To have a voice note transcribed, send it on WhatsApp, the only chat app where that works.
- If an upload fails, retry it or remove the file before sending. Remove oversized files. If you select more than 10 files, check which were skipped. Waka may shorten long names to fit storage limits. Retry uses the same upload. Removing an unfinished file releases its temporary space. If a saved copy changed, rename the original before attaching it again.
- If a send fails while you are writing another message, the earlier text and files stay together above the box. Send or clear the new draft, then choose Restore draft. Leaving the chat clears unsent drafts.
- Waka can pick up only your own one-to-one chats used in the last 30 days in linked apps, never groups or channels. Other apps cannot read web chat or each other. Approvals given there do not count here.
- Files Waka sends are limited to 25 MB each.
- Stop targets the message you sent. If you click early, Waka briefly retries cancellation as work starts. A reply near completion can still arrive.
- Replies render Markdown, including tables.

## Common misconceptions

- "My web chat and WhatsApp share one history." No. Each app keeps its own conversation; files and memory carry across.
- "Two browser tabs give me two conversations." Both tabs share one conversation. You can add details while Waka works. They can change the reply in progress.
