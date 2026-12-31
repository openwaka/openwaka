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

Chats are private to you and your team’s Waka. They share skills, files and connections with your chat apps. Besides the main chat you can keep [several](several-chats.md), one per topic. Automations report in the chat where you created them. Until Waka writes, a line shows its step, such as “Checking Notion…”.

## Availability and prerequisites

- Runs, Activity cards and emails link to the chat where the work happened. Other members, including admins, cannot read your chats.
- Team members open Chat after sign-in, subject to [setup](getting-started.md). Creating a team may need [early-access approval](early-access.md).
- Each team has its own chats. A chat shows the latest 500 messages, which expire after 90 days without a new one.

## How to use it

Use the card buttons to approve or decline. A warning appears before you send a follow-up that would withdraw the card.

If unlocked, pick **Balanced** or **Smart** in the message box for your next message, or type `!` for [commands](model-selection.md). Click one or use arrows and Enter or Tab. Escape closes the menu.

- Open Chat and type your request. In an empty main chat, Waka first introduces itself in your language with a few examples from your team's skills and connections, plus available chat apps (counted as a normal request).
- Top right, the pen starts a [new chat](several-chats.md). **Recent** in the sidebar lists others.
- Waka may suggest text in grey in the chat’s language (Tab or arrow to insert, Esc or typing to dismiss) and, after a finished task, up to 3 follow-up buttons to keep going or save a repeating automation (schedule and destination on the button; paid data asks to confirm spend; buttons stay 7 days and clear on a new message). Goals have none. Both use credits; admins can turn them off in Members → Settings.
- Until your first message in the main chat, playbook cards sit above the message box. Click one to put its request in the box.
- Type / at the start of the message box to pick a skill by name. On the Skills page, Try in chat opens Chat with a sample request to send. Use in Slack copies it for your direct message.
- Approvals and questions appear as buttons under Waka's reply. Click one, type its number or label, or reply in your own words to a single action (see [Approvals](approvals.md)). In your main chat, a question or approval that still needs your answer stays available below newer messages, even after the original leaves the last 500 messages. Once you answer or the request ends, you can’t use its buttons again. Cards for [Google comments](google-comments.md) stay open and need a click. Requests to sign in to a connected service or connect WhatsApp, Telegram or Slack (for admins) appear as a link or button card in chat.
- When several emails wait for one approval, each keeps its paragraphs under its recipient and subject. Untick any you do not want to send.
- To send images or files, click the paperclip, drag them into the chat, or paste a screenshot. They upload right away; send once they are ready, with or without text. Your images and videos show in your message, and other files appear as links only you can open.
- While Waka works, a new message joins the current reply. The arrow beside Send offers **Add now** and **Send after this reply**, and your browser remembers the choice. Command+Shift+Enter or Ctrl+Shift+Enter uses the other one once.
- Edit (with an empty message box), remove or send waiting messages early. They also wait for answers and approvals. **Stop**, or Escape in an empty box, interrupts work and holds them. Leaving the Chat page clears them.
- A stopped or failed reply says so, with **Retry** where that can help.
- With space for another file, pasting 2,000 characters or 30 lines creates a text attachment. Choose **Keep inline** to put it back in your message. Completed uploads remain in your private files.
- You can close the page while Waka works; coming back on any device shows "Still working…" for up to 30 minutes (later answers still appear), or Waka's question/approval if waiting. Press **Stop** or send another message anytime. Requests stopped for credits [continue here](top-ups.md) after a top-up if noted.
- Files Waka sends arrive as private download links; images (PNG, JPEG, GIF, WebP) and videos (MP4, WebM, MOV) also display inline and expand on click. Other files (including SVG) and [Docs](online-docs.md) show an icon and one card at the end of the reply in first-mentioned order; click either to download or open.
- Click an email address to copy it. Links open in a new tab; the page asks first if the text names another site or the address carries a lot of text.
- Copy above a table fills spreadsheet cells. Beside it are Download (CSV or Markdown) and Full screen.
- Point at a message to copy it, with its formatting, or see its time. Touch screens have Copy below each reply. Replies that ask for an approval or a sign-in have none.
- A note above the message box can point to chat apps you have not linked yet.

## Limits and boundaries

- Attach up to 10 files per message, 100 MB each. Recordings are not transcribed. Send [voice notes](files-and-code.md) in Slack, Teams, Telegram, iMessage or WhatsApp.
- If an upload fails, retry it or remove the file before sending. Of more than 10, check which were skipped. Waka may shorten long names. If a saved copy changed, rename the original before attaching it again.
- If a send fails or you are offline, your text is back in the box, with **Retry** above it. If you are writing another one, the earlier text and files stay above the box. Send or clear the new draft, then choose Restore draft. Leaving the Chat page clears drafts.
- Files Waka sends are limited to 25 MB each.
- Stop targets the message you sent. If you click early, Waka briefly retries cancellation as work starts. A reply near completion can still arrive.

## Common misconceptions

- "My web chat and WhatsApp share one history." No. Each app and each web chat keeps its own conversation; files and memory carry across.
- "Two browser tabs give me two conversations." No. Start a [new chat](several-chats.md) for that.
