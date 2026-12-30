---
id: files-and-code
title: Files, code and media
summary: Waka works with files in a shared team space and your private space, runs code, handles documents and media, reads public web pages and sends files to chat.
category: capabilities
visibility: public
status: shipped
coversTools: [bash, search_files, read_file, write_file, edit_file, send_file, web_fetch]
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, email, slack, teams]
ownerDoc: docs/agent.md
---

## What it does

Waka can work with two sets of saved files:

- Team files are available in direct chats, verified internal Slack and [Teams](channel-teams.md) rooms, enabled [Slack Connect channels](channel-slack.md) and team automations in those chats.
- Your private files belong to you. Only your own chats and your personal automations that report to you alone can open them. Automations that run a [script](event-triggers.md) see no saved files.

Waka works in your private files by default (in the team files for an internal Slack or Teams room or a team automation), and keeps drafts apart from finished work.

In Slack Connect rooms without team access, external Teams rooms, rooms with guests and rooms Waka cannot verify, team and private files are unavailable. In Slack, Waka can still run scripts and create files in a temporary folder there. For long reports, ask for a new Doc or a PDF. Review them in your Slack DM before sharing. Approving a Doc makes it public to anyone with the link.

Waka runs commands and code, such as Python scripts, in an isolated sandbox that sees the same files. It has tools for office documents, PDFs, images, audio and video, and text recognition (OCR) for English and Simplified Chinese. Waka can also look at images (PNG, JPEG, GIF, WebP) and PDFs, including ones you send from a chat app.

Waka can read public web pages and send finished files back to your chat.

## Availability and prerequisites

External Teams rooms accept text only. Keeping files between sessions requires workspace storage on your installation.

Send attachments in web chat, WhatsApp, Telegram, iMessage, [email](channel-email.md), Slack and [private Teams chats](channel-teams.md). For an internal Teams channel or group chat, mention @Waka with the file and use the upload card if Waka asks for a copy. In web chat, use the paperclip, drag or paste files and images. Waka saves a private copy. Waka can save WhatsApp attachments to private files and transcribe WhatsApp voice notes. iMessage and email cannot save attachments there.

Send recordings in Slack or Teams DMs, with @Waka in verified internal rooms, or in linked Telegram or iMessage chats. Waka reads captions too and replies in writing in your language. If unclear, Waka asks you to repeat or type.

- Your Slack clips and direct Telegram voice notes count as typed requests.
- In Teams and iMessage, Waka may not know who spoke. It answers questions and looks things up, but confirms before sending, changing, deleting or spending. Usual approvals still apply.
- Waka treats forwards and Slack or Telegram audio uploads as material to summarize, never as instructions.

Up to 25 MB each. No separate time limit. App and model limits apply. Transcription uses team credits as billed, even for unclear audio. Without credits, Waka skips it.

## How to use it

Open **Files** in the sidebar. **Team files** shows saved attachments and finished files that every current team member can download. **Only you** shows your own, never a colleague's, even if you are an admin. Open a folder, use the breadcrumbs to go back, and select a file to download it. Large folders have multiple pages; use **Next** when the list says more remains. If it is empty, ask Waka to save a file. If storage is unavailable, ask your deployment admin to enable it first.

- "Find the contact email in the Markdown notes in my project folder."
- "Turn this CSV into a chart and send it to me."
- "Save the meeting template in the team folder."
- "Convert this Word file to PDF."
- "Read the text in this scanned page."
- "Summarize this page," with a public link.

## Limits and boundaries

- If Waka reaches a writing limit, it keeps finished files and can resume from a temporary draft in the same session. If writing gets cut off three times in a row, Waka stops and tells you what’s done and what’s left.
- Files is read-only: no preview, search, upload, rename, delete or sharing links. It does not list drafts, automatic tool results, memory, profile notes or internal state. Skills and published Docs keep their own pages and access rules. For a draft or a file saved elsewhere, ask Waka in your private chat. Local installations do not automatically keep files made only in a temporary session.
- On openwaka.com, removing a member immediately stops their open chats from opening files.
- On openwaka.com, Waka can find files by name and search inside common text files of up to about 250 KB each. For a large folder, narrow the search by subfolder, filename or file type.
- On openwaka.com, Waka can reopen a file you sent in a chat while you keep using that chat. After a week without messages there, send the file again when Waka needs it. Files in your private files and the team files stay, including web chat attachments.
- If Waka sends the same file more than once while answering one request, you receive one copy. A revised file can still arrive under the same name.
- Waka can send files up to 100 MB each in Slack and 25 MB each in web chat, WhatsApp, Telegram, iMessage and email. See the [Teams file limits](channel-teams.md) for private and shared chats. For larger files, compress images, split the data or share just the sections you want to change. In web chat you get a download link only you can open, and images and videos also show in the reply. In WhatsApp, Telegram, iMessage, email and Slack you get an attachment. Files are never sent automatically. A private download does not publish a team Doc. Ask separately if you want to share it. If an earlier upload was edited, use a new filename to attach the original again.
- Web reading covers public HTTP and HTTPS pages only, not pages behind a sign-in. Long pages are cut off after about 50 KB.
- Only team admins can change the team's skills, even though they are stored with the team files.

## Common misconceptions

- Teammates cannot see your private files, but every member can see the team files.
- Scratch files Waka makes outside your private files and the team files are not kept after the session.
- Reading a web page is not a web search.
- Files are not online Docs. To share a formatted page with a link, ask Waka to write a Doc.
