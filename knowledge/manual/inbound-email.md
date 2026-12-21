---
id: inbound-email
title: Forward email to your workspace inbox
summary: Allow specific senders, forward or copy Waka on an email and get a private summary in Web chat without connecting a mailbox.
category: workspace
visibility: public
status: shipped
coversTools: [workspace_inbox_status, update_workspace_inbox_senders]
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack]
ownerDoc: docs/channels.md
---

## What it does

Forward a supplier’s quote or copy Waka on a delivery update. Waka summarizes the request, deadlines and suggested next steps. If you send from your verified team account address, look in your private Web chat. For other senders, the admin who allowed them gets the summary. If that person is no longer an admin, another team admin receives it.

## Availability and prerequisites

Open Settings, then Team and find Workspace inbox. If the address is missing, ask whoever runs your installation to set up incoming mail. Nobody can send to a new inbox until an admin allows a sender. Processing uses team credits where billing is enabled.

## How to use it

1. Under Inbox senders, an admin can choose **Allow my email** when the list is empty. To allow another sender, enter an address or a domain such as acme.com and choose **Allow**. Use **Remove** to withdraw a rule.
2. Choose **Copy** to use the inbox address in To or Cc. **Send a test email** opens a draft in your mail app. Send it from an allowed address.
3. In a private or verified internal chat, ask Waka who can send email. An admin can ask Waka to add or remove a sender and confirm the exact change on the card.

## Limits and boundaries

- A domain allows every address at that exact domain. It excludes subdomains. Removing one address still leaves any matching domain rule in force. Removing the last rule blocks everyone.
- Waka checks the sender of the forwarded message. It skips automatic replies and no-reply addresses. There is no rejection email.
- Waka reads up to 50,000 characters of the body and can see attachment names, types and sizes. It cannot open the attachments here.
- Email cannot approve actions, use connected tools or change team settings. Ask separately in chat for any follow-up. Inbox settings are unavailable to scheduled tasks and in external, guest or unverified rooms.

## Common misconceptions

Allowing a sender gives them no team membership or access to your files. Waka only sees the messages delivered to this address. It never replies to everyone copied on the email.
