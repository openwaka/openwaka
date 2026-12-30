---
id: web-chat
title: Web chat
summary: Chat with Waka on the Chat page: a private main chat and other chats per team, streamed replies, clickable approvals, private downloads, and WhatsApp/Telegram/Slack connect cards.
category: chat-apps
visibility: public
status: shipped
coversTools: []
coversSkills: []
coversChannels: [web]
ownerDoc: docs/channels.md
---

## What it does

Chats are private to you and your team’s Waka. They share skills, files and connections with your chat apps. Besides the main chat you can keep [several](several-chats.md), one per topic. Automations report in the chat where you created them. A temporary line shows the current step until Waka starts writing.

## Availability and prerequisites

- Runs, Activity cards and emails link to the chat where the work happened. Other members, including admins, cannot read your chats.
- Team members open Chat after sign-in, subject to [setup](getting-started.md). Creating a team may need [early-access approval](early-access.md).
- Each team has its own chats. A chat shows the latest 100 messages, which expire after seven days without a new one.

## How to use it

Use the card buttons to approve or decline. A warning appears before you send a follow-up that would withdraw the card.

If unlocked, pick **Balanced** or **Smart** in the message box for your next message, or type `!` for [commands](model-selection.md). Click one or use arrows and Enter or Tab. Escape closes the menu. Commands are highlighted.

- Open Chat and type your request. In an empty main chat, Waka first introduces itself in your language with a few examples from your team's skills and connections, plus available chat apps (counted as a normal request).
- **+** next to Chat starts a [new chat](several-chats.md), and **Recent** in the sidebar lists your others.
- Waka may suggest text in grey in the chat’s language (Tab or arrow to insert, Esc or typing to dismiss) and, after a finished task, up to 3 follow-up buttons to keep going or save a repeating automation (schedule and destination on the button; paid data asks to confirm spend; buttons stay 7 days and clear on a new message). Goals have none. Both use credits; admins can turn them off in Members → Settings.
- Until your first message in the main chat, a few playbook cards sit above the message box. Click one to put its request in the box, then edit or send it.
- Type / at the start of the message box to pick a skill by name; the skill name is highlighted in your message. On the Skills page, Try in chat opens Chat with a sample request to send. Use in Slack copies it for your direct message.
- Approvals and questions appear as buttons under Waka's reply. Click one, type its number or label, or reply in your own words to a single action (see [Approvals](approvals.md)). Buttons lock once you choose or once the conversation moves on. Cards for [Google comments](google-comments.md) stay open and need a click. Requests to sign in to a connected service or connect WhatsApp, Telegram or Slack (for admins) appear as a link or button card in chat.
- When several emails wait for one approval, each keeps its paragraphs under its recipient and subject. Untick any you do not want to send.
- To send Waka images or files, click the paperclip button, drag them onto the message box, or paste a screenshot. Each file uploads right away; send once they are ready, with or without text. Your images and videos show in your message, and other files appear as links only you can open.
- While Waka works, use **Steer** to add details now or **Queue** to send after the reply. Your browser remembers the mode. Command+Shift+Enter or Ctrl+Shift+Enter switches for one message.
- Edit, remove or send queued messages early. Leave the composer empty to edit. The queue waits for answers and approvals. **Stop** interrupts work and pauses the queue. Leaving the Chat page clears it.
- Drop files anywhere in chat. With space for another file, pasting 2,000 characters or 30 lines creates a text attachment. Choose **Keep inline** to put it back in your message. Completed uploads remain in your private files.
- You can close the page while Waka works; coming back on any device shows "Still working…" for up to 30 minutes (later answers still appear), or Waka's question/approval if waiting. Press **Stop** or send another message anytime. Requests stopped for credits [continue here](top-ups.md) after a top-up if noted.
- Files Waka sends arrive as private download links; images (PNG, JPEG, GIF, WebP) and videos (MP4, WebM, MOV) also display inline and expand on click. Other files (including SVG) and [Docs](online-docs.md) show an icon and one card at the end of the reply in first-mentioned order; click either to download or open.
- Click an email address in a reply to copy it.
- Point at a message to copy it or see its time. Touch screens have Copy below each reply. Replies that ask for an approval or a sign-in have none.
- A note above the message box can point to chat apps you have not linked yet. You can dismiss it.

## Limits and boundaries

- A message can carry up to 10 files, up to 100 MB each. You can attach voice recordings, but Waka does not transcribe them in web chat. To have a voice note transcribed, send it on WhatsApp, the only chat app where Waka transcribes them.
- If an upload fails, retry it or remove the file before sending. Remove oversized files. If you select more than 10, check which were skipped. Waka may shorten long names to fit storage limits. If a saved copy changed, rename the original before attaching it again.
- If a send fails, your text is back in the box with **Retry**. If you are writing another message, the earlier text and files stay together above the box. Send or clear the new draft, then choose Restore draft. Leaving the Chat page clears unsent drafts.
- Files Waka sends are limited to 25 MB each.
- Stop targets the message you sent. If you click early, Waka briefly retries cancellation as work starts. A reply near completion can still arrive.
- Replies render Markdown, including tables.

## Common misconceptions

- "My web chat and WhatsApp share one history." No. Each app and each web chat keeps its own conversation; files and memory carry across.
- "Two browser tabs give me two conversations." No. Start a [new chat](several-chats.md) for that.
