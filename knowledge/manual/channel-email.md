---
id: channel-email
title: Email Waka
summary: Send, forward or Cc an email to Waka from your login address, get the answer in the same thread, and approve actions by reply or on a web page.
category: chat-apps
visibility: public
status: shipped
coversTools: []
coversSkills: []
coversChannels: [email]
ownerDoc: docs/channels.md
---

## What it does

You can write to Waka by email, as you would to a colleague. Send a request, forward a customer's message, or add Waka in Cc. Waka works on it as you, in your team, and answers in the same email thread. It uses the same skills, files and connections as web chat, and can attach finished files.

There is nothing to link. Waka knows you by the email address you sign in with.

## Availability and prerequisites

- Email has to be set up for your installation and turned on for your team. If Chat apps does not list Email, it is not available to you yet. Ask your admin.
- Write from the address you sign in to Waka with. Chat apps shows it as “Sending from”. Aliases and other addresses do not count.
- That address must be verified. If it is not, sign out and sign in again with the code sent to it.
- With Google Workspace, put Waka in To or Cc. For addresses like `you@example.org`, Google’s default settings may be enough. If your company requires unverified mail to be quarantined or rejected, or the policy check fails, Waka asks you to confirm each message it can’t verify another way. You may also need to confirm if the part after @ has a hyphen or multiple dots, or your company uses Microsoft 365’s default settings.
- If Waka cannot verify a message, sign in to the team that handles your email and open **Chat apps → Email → Manage** within 24 hours. Compare the preview with your Sent folder. Choose **I sent this** only if you sent the entire message, including attachments, or **Not mine** to dismiss it. Until you confirm, Waka does no work and sends no reply. If Waka cannot fetch the email or an attachment, you can try confirming again before it expires.
- Waka sends a [separate notice](email-notifications.md) to your verified sign-in address. The link opens Chat apps. Ignore it if you didn’t send the message. Waka sends at most one notice per account every 24 hours. A successful confirmation resets the limit. If you confirm one message and leave, Waka won’t remind you about the others. You’ll get another notice only when a new email needs confirmation. The limit stays in place if you ignore the notice, choose **Not mine** or the confirmation fails.

## How to use it

1. Open **Chat apps** and choose **Manage** next to Email.
2. Choose **Copy address**, or **Write an email** to open your email app. Save the address as a contact.
3. Say what you need, for example “Summarize this thread and draft a reply” above a forwarded message.
4. Read the answer in the same thread. Reply there to continue. A new email starts a new conversation.

**More than one team.** If several of your teams have email, choose which one handles it under **Which team handles your emails**, or ask Waka in a one-to-one chat to change your default email team. Until you choose, Waka uses the team you last worked in on the web.

**Attachments.** Send up to 10 files, 25 MB in total. Waka reads them in that conversation and mentions files it had to skip.

**Approvals.** When Waka needs your approval, you get an email with numbered options and a **Review online** link. Answer in one of two ways:

- Reply with just the number, such as 1, without a signature (or use the link instead). For a list of items, reply with the numbers to approve, such as 1,3, or ALL or NONE.
- Open the link and choose **Approve** or **Deny**. For a list, the button approves all items. To approve only some, reply to the email.

The first answer counts. Open requests are also listed in [Activity](activity.md). See [Approvals](approvals.md) for what Waka asks about.

## Limits and boundaries

- Waka replies only to you, even if other people are in To or Cc. They do not see its answer unless you forward it. To have Waka email someone else, connect your mail account and ask. See [Connect your tools](connect-your-tools.md).
- Colleagues in the thread can write to Waka themselves, each from their own login address. Each gets a separate conversation.
- Waka ignores automatic replies, newsletters and mailing lists. Only authenticated mail from an unknown address gets a sign-in link, at most once a day. No request runs.
- Approval links work for 24 hours, and only for you while signed in to Waka. For anyone else the page says that the link has expired or belongs to another account.
- You cannot create automations by email, and their results do not arrive there. Use web chat or another chat app. See [Automations](scheduled-tasks.md).
- You cannot connect an account from an email. Waka points you to Integrations. After you connect it, ask again.
- Published Docs come as a link to the PDF, not as an attachment.
- Attachments you send are not saved to your private files.
- Files Waka sends are limited to 25 MB each.
- Waka sends its reply when it is complete. A long task can take several minutes.

## Common misconceptions

- “Anyone in Cc can approve.” No. Only the person who asked can.
- “If I forward an email, Waka does what it says.” Waka treats forwarded text as information. Your own words above it are the request.
- “I can answer any email from Waka.” Only emails from the address in Chat apps reach it. Sign-in codes, invitations and billing emails do not take replies. See [Emails from Waka](email-notifications.md).
- “Email and web chat share one history.” No. Each keeps its own conversation. Files and memory carry across.
