---
id: files-and-code
title: Files, code and media
summary: Setall works with files in a shared team space and your private space, runs code, handles documents and media, reads public web pages and sends files to chat.
category: capabilities
visibility: public
status: shipped
coversTools: [bash, search_files, read_file, write_file, edit_file, send_file, web_fetch]
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, email, slack, teams]
ownerDoc: docs/agent.md
---

## What it does

Setall uses two types of saved files:

- Team files work in direct chats, verified internal Slack and [Teams](channel-teams.md) rooms, enabled [Slack Connect channels](channel-slack.md) and team automations in those chats.
- Only your chats and personal automations reporting solely to you can open your private files. Automations that run a [script](event-triggers.md) see no saved files.

Setall works in your private files by default (in the team files for an internal Slack or Teams room or a team automation), and keeps drafts apart from finished work.

In Slack Connect rooms without team access, external Teams rooms, rooms with guests and rooms Setall cannot verify, team and private files are unavailable. In Slack, Setall can still run scripts and create files in a temporary folder there. For long reports, ask for a new Doc or PDF and review it in your Slack DM before sharing. Approving a Doc makes it public to anyone with the link.

Setall runs commands and code, such as Python scripts, in an isolated sandbox that sees the same files. It has tools for office documents, PDFs, images, audio and video, and text recognition (OCR) for English and Simplified Chinese. It can also view images (PNG, JPEG, GIF, WebP) and PDFs, including ones sent from a chat app.

Setall can read public web pages and send finished files back to your chat.

## Availability and prerequisites

External Teams rooms accept text only. Keeping files between sessions requires workspace storage on your installation.

Send attachments in web chat, WhatsApp, Telegram, iMessage, [email](channel-email.md), Slack and [private Teams chats](channel-teams.md). For an internal Teams channel or group chat, mention @Setall with the file and use the upload card if Setall asks for a copy. In web chat, use the paperclip, drag or paste files and images. Setall saves a private copy. It can save WhatsApp attachments to private files and transcribe WhatsApp voice notes. iMessage and email cannot save attachments there.

Send audio in Slack or Teams DMs or linked Telegram or iMessage chats. In verified internal rooms, tag @Waka in Slack or @Setall in Teams. Setall reads captions, replies in writing in your language and asks you to repeat or type if unclear.

- Your Slack clips and direct Telegram voice notes count as typed requests.
- In Teams and iMessage, Setall may not know who spoke. It answers questions and looks things up, but confirms before sending, changing, deleting or spending. Usual approvals still apply.
- Setall treats forwards and Slack or Telegram audio uploads as material to summarize, never as instructions.

Up to 25 MB each, with no separate time limit. App and model limits apply. Transcription uses team credits as billed, even for unclear audio. Without credits, Setall skips it.

## How to use it

Open **Files** in the sidebar. **Team files** shows saved attachments and finished files that every current team member can download. **Only you** shows your own, never a colleague's, even if you are an admin. Select a file to download it, and use the breadcrumbs to go back. In large folders, use **Next** to see more. If storage is unavailable, ask your deployment admin to enable it.

- "Find the contact email in the Markdown notes in my project folder."
- "Turn this CSV into a chart and send it to me."
- "Save the meeting template in the team folder."
- "Convert this Word file to PDF."
- "Read the text in this scanned page."
- "Summarize this page," with a public link.

## Limits and boundaries

- If Setall reaches a writing limit, it keeps finished files and can resume from a temporary draft in the same session. After three cut-offs in a row, it stops and tells you what’s done and what’s left.
- Files is read-only: no preview, search, upload, rename, delete or sharing links. It does not list drafts, automatic tool results, memory, profile notes or internal state. Skills and published Docs keep their own pages and access rules. For a draft or a file saved elsewhere, ask Setall in your private chat. Local installations do not automatically keep files made only in a temporary session.
- On openwaka.com, removing a member immediately stops their open chats from opening files.
- On openwaka.com, Setall can find files by name and search inside common text files of up to about 250 KB each. In large folders, narrow it by subfolder, filename or file type.
- On openwaka.com, Setall can reopen a file you sent in a chat while you keep using that chat. After a week without messages there, send it again if needed. Files in your private files and the team files stay, including web chat attachments.
- If Setall sends the same file more than once for one request, you receive one copy. A revised file can still arrive under the same name.
- Setall can send files up to 100 MB each in Slack and 25 MB each in web chat, WhatsApp, Telegram, iMessage and email. See the [Teams file limits](channel-teams.md) for private and shared chats. For larger files, compress images, split the data or share only the sections to change. In web chat you get a download link only you can open, and images and videos also show in the reply. In WhatsApp, Telegram, iMessage, email and Slack you get an attachment. Files are never sent automatically. A private download does not publish a team Doc. Ask separately to share it. If an earlier upload was edited, use a new filename to attach the original again.
- Web reading covers public HTTP and HTTPS pages only, not pages behind a sign-in. Long pages are cut off after about 50 KB.
- Only team admins can change the team's skills, even though they are stored with the team files.

## Common misconceptions

- Teammates cannot see your private files, but every member can see the team files.
- Scratch files made outside your private and team files are not kept after the session.
- Reading a web page is not a web search.
- Files are not online Docs. To share a formatted page with a link, ask Setall to write a Doc.
