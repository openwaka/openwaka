---
id: web-chat
title: Web chat
summary: Chat with Waka on the Chat page: a private main chat per team, streamed replies, clickable approvals, private downloads, and in-chat WhatsApp/Telegram/Slack connect cards.
category: chat-apps
visibility: public
status: shipped
coversTools: []
coversSkills: []
coversChannels: [web]
ownerDoc: docs/channels.md
---

## What it does

The console's Chat page is private between you and your team's Waka. It shares skills, files and connections with chat apps. Replies stream as Waka writes them; results of automations created here appear here too.

## Availability and prerequisites

- A job's run, Activity card or email links to its private conversation, titled with a way back to Chat. Other members, including admins, cannot read it. The console cannot start jobs yet.
- Team members open Chat after sign-in, subject to [setup](getting-started.md). Creating a team may need [early-access approval](early-access.md).
- Each team has its own main chat. Switching teams opens that team’s chat. It shows the latest 100 messages and expires after seven days without a message.

## How to use it

If unlocked, pick **Balanced** or **Smart** in the message box for your next message, or type `!` for [commands](model-selection.md). Click one or use arrows and Enter or Tab. Escape closes the menu. Commands are highlighted.

- Open Chat and type your request. In a new, empty conversation, Waka briefly introduces itself in your language: a few things it can do with your team's skills and connections, and which chat apps are available. This reply counts as a normal request.
- Main and private job chats may suggest a message in grey after a reply. Tab or the arrow inserts it without sending. Escape or typing dismisses it. Goals have none. Suggestions use credits; admins can turn them off in Members → Settings.
- Until you send your first message, a few playbook cards sit above the message box. Click one to put its request in the box, then edit or send it. Browse all skills opens the Skills page.
- Type / at the start of the message box to pick a skill by name; the skill name is highlighted in your message. On the Skills page, Try in chat opens Chat with a sample request to send. Use in Slack copies it for your direct message.
- Approvals and questions appear as buttons under Waka's reply. Click one, type its number or label, or reply in your own words to a single action (see [Approvals](approvals.md)). Buttons lock once you choose or once the conversation moves on. Cards for [Google comments](google-comments.md) stay open and need a click. Requests to sign in to a connected service or connect WhatsApp, Telegram or Slack (for admins) appear as a link or button card in chat.
- When several emails wait for one approval, each keeps its paragraphs under its recipient and subject. Untick any you do not want to send.
- To send Waka images or files, click the paperclip button, drag them onto the message box, or paste a screenshot. Each file uploads right away; send once they are ready, with or without text. Your images and videos show in your message, and other files appear as links only you can open.
- While Waka works, use **Steer** to add details now or **Queue** to send after the reply. Your browser remembers the mode. Command+Shift+Enter or Ctrl+Shift+Enter switches for one message.
- Edit, remove or send queued messages early. Leave the composer empty to edit. The queue waits for answers and approvals. **Stop** interrupts work and pauses the queue. Leaving the page clears it.
- Drop files anywhere in chat. With space for another file, pasting 2,000 characters or 30 lines creates a text attachment. Choose **Keep inline** to put it back in your message. Completed uploads remain in your private files.
- You can close the page while Waka works. When you come back, on any device, or after a lost connection, it shows "Still working…" until the answer appears by itself, for up to 30 minutes. A later answer still appears. If Waka waits for you, you see its question or approval. Meanwhile, press **Stop** or send another message. A request that ran out of credits [continues here](top-ups.md) after a top-up if its notice says so.
- Files Waka sends arrive as a download link that only you can open. Images (PNG, JPEG, GIF, WebP) and videos (MP4, WebM, MOV) also show in the reply: click an image, or the expand button on a video, to enlarge it. Other files, including SVG, show a type icon before the link, and get a card with the file name and type at the end of the reply; click either to download.
- A [Doc](online-docs.md) Waka links shows a Doc icon and gets a card at the end of the reply; click either to open it in a new tab.
- Each file or Doc gets one card after the reply, in first-mentioned order.
- Click an email address in a reply to copy it.
- Below each finished reply, Copy copies the whole reply as Markdown. Replies that ask for an approval or a sign-in have no Copy button.
- A note above the message box can point to chat apps you have not linked yet. You can dismiss it.

## Limits and boundaries

- A message can carry up to 10 files, up to 100 MB each. You can attach voice recordings, but Waka does not transcribe them in web chat. To have a voice note transcribed, send it on WhatsApp, the only chat app where Waka transcribes them.
- If an upload fails, retry it or remove the file before sending. Remove oversized files. If you select more than 10, check which were skipped. Waka may shorten long names to fit storage limits. Retry uses the same upload. Removing an unfinished file frees its space. If a saved copy changed, rename the original before attaching it again.
- If a send fails while you are writing another message, the earlier text and files stay together above the box. Send or clear the new draft, then choose Restore draft. Leaving the chat clears unsent drafts.
- Files Waka sends are limited to 25 MB each.
- Stop targets the message you sent. If you click early, Waka briefly retries cancellation as work starts. A reply near completion can still arrive.
- Replies render Markdown, including tables.

## Common misconceptions

- "My web chat and WhatsApp share one history." No. Each app keeps its own conversation; files and memory carry across.
- "Two browser tabs give me two conversations." Both show your team’s main chat.
