---
id: link-imessage
title: Link iMessage
summary: Link your phone number from Chat apps to chat with Waka privately in Messages, answer approvals by typing and get files back.
category: chat-apps
visibility: public
status: shipped
coversTools: []
coversSkills: []
coversChannels: [imessage]
ownerDoc: docs/channels.md
---

## What it does

Linking iMessage gives you a private one-to-one chat with your team's Waka in the Messages app. You text your installation's Waka number, and Waka answers in the same chat. It uses the same skills, files and connections as web chat, and Waka can send files back. On some installations the same number also works over RCS or SMS, so Android phones can use it too. On others Waka answers only iMessage, the blue bubbles. Ask your admin.

## Availability and prerequisites

- If your Waka account uses an email address, verify it before linking.
- iMessage is available once it is set up for your installation. If not, Chat apps lists it as not set up.
- On some installations, a new team's admins can link it only after adding Waka to Slack or Microsoft Teams and connecting a tool. See [Getting started](getting-started.md).
- On some installations Chat apps shows no Waka number. Your admin gives you the number to text and has to add you on their side first; until then Waka cannot reply to you.
- You need a phone that can text the Waka number. Waka links whatever sends the code: your phone number, or your Apple ID email if Messages sends from it.

## How to use it

- Link: on Chat apps, choose Connect next to iMessage. You get a code like IMSG-7K2M-Q9XD-4T6W-8HPN. It works once and expires after 10 minutes. Send it to the Waka number: choose Open Messages, scan the QR code with your phone, or type the code into a new message to the number shown. If Chat apps shows only the code, text it from iMessage to the number your admin gave you.
- Waka names the team and asks you to confirm. Reply YES to link the number, or NO to cancel. Nothing is linked until you reply YES. Then Waka welcomes you with your team's name, a few things to try, and any tools already connected for you or your team, in your team's reply language or, if none is set, your account language.
- If you ask something before linking, Waka keeps the text of your last question for one hour. After you link, it shows the question and asks before doing it. Files and long messages are not kept.
- Once linked, Chat apps shows the linked number or email and Open chat, which opens Messages with the Waka number. Open chat is missing when your admin gave you the number.
- Messages run in the team of the member that requested the link code.
- Connect an account, such as email or a CRM: say “connect Gmail”, or just ask for something that needs it. Waka texts you a private link that works for one hour, and continues your request once the account is connected.
- Approvals and questions arrive as numbered options, because iMessage has no buttons. Type the number or label. For one action, you can also reply in your own words. For a list of items, reply with numbers such as 1,3, or ALL or NONE.
- If the recipients or other details of an approval for a connected app do not fit on one card, Waka first sends everything in up to six numbered messages. Then a short card asks. Check the messages, then answer the card. An answer sent before the card does not count. If a message cannot be sent, Waka cancels the request and gives you a link to web chat. Longer lists also go to web chat.
- If only the text of a message is too long, the card shows the beginning of it and Waka sends nothing ahead. Ask Waka for the full text before you approve.
- Send photos and files like any other message. Waka reads them in the same chat.
- Files Waka sends, and PDFs of published Docs, arrive as attachments.
- Ask Waka to schedule an automation in this chat, and its results come back here.
- Disconnect: on Chat apps, choose Manage next to iMessage, then Disconnect, and confirm. This deletes this chat's history with Waka.

Ask Waka in web chat or a private Slack, WhatsApp or Telegram chat to start linking. It shows a connect button and goes on once iMessage is linked. You can also ask in a direct chat to disconnect your own account. After approval, Waka stops replying there for this team.

## Limits and boundaries

- One-to-one chats only. Waka ignores group chats.
- One number belongs to one member at a time. Linking it for another team moves it there after you reply YES, and the old conversation history is not carried over.
- A number that is not linked gets at most one reply an hour with a link to Chat apps, and no request runs. Where your admin hands out the number, a number they have not added gets no reply at all.
- If your installation changes its Waka number or iMessage setup, Chat apps shows iMessage as not connected until you text Waka through the new setup. That message reconnects you without a new code. Automations scheduled in the old chat stop; ask for them again.
- A wrong or expired link code gets a reply with a link to get a new one. After five wrong codes in an hour, Waka stops accepting codes from that number for an hour.
- Attachments you send are not saved to your private files, and voice notes are not transcribed.
- You cannot sign in to the web console with iMessage.
- Waka can't open HEIC photos yet, the format an iPhone camera usually saves. Send a screenshot or a JPEG instead.
- Files Waka sends are limited to 25 MB each.
- Waka sends the reply when it’s complete. You can add details while Waka works. They can change the reply in progress.
- Replies are short and avoid tables. Bold and italic show in iMessage; over SMS a reply is plain text. SMS is not end-to-end encrypted.

## Common misconceptions

- "Texting the code links my number." Not on its own. Waka asks you to confirm the team, and only YES links it.
- "I need an iPhone." It depends on your installation. On some, phones without iMessage reach the same number over RCS or SMS; ask your admin.
- "Linking iMessage gives me a new team." No. Messages run in the team of the member that requested the link code.
- "My web chat and iMessage share one history." No. Each app keeps its own conversation; files and memory carry across.
