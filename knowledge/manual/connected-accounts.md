---
id: connected-accounts
title: Private, shared and team accounts
summary: Use a connected account yourself, share it with specific teammates or open it to the whole team; a service can have several named accounts, and you can connect or disconnect them in chat.
category: integrations
visibility: public
status: shipped
coversTools: [integration_execute, integration_manage]
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack, teams]
ownerDoc: docs/integrations.md
---

## What it does

Your team owns each connection. Access:

- **Only me** (private). Any member can add one. Nobody else sees it, admins included.
- **Specific teammates** (shared). The owner selects up to 50 people. Nobody else, even admins, can see it. Removal takes effect immediately.
- **Whole team** (team). Every member and team automations can use it. Any member can add one or convert their own account.

The owner manages a private or shared account: its access, name, sign-in and tool permissions. Admins manage team accounts, as does the member who added one until an admin reconnects it. Changing access keeps its tool permissions.

Your team can have several accounts per service, each with a unique name (1–40 characters).

## Availability and prerequisites

Under **Integrations**, **All** and **Connected** count active accounts per service by type. Open a service for status and who added or shared each account. Group totals include **Reconnecting** and **Sign-in expired**. **Needs attention** lists [expired accounts](email-notifications.md).

You can switch a team account you manage back to **Only me** or **Specific teammates**. It becomes yours, and its use in external channels ends. With external permissions enabled, admins can switch **Allow in external channels** (off by default) in chat or on the team account's **Access** tab. Such accounts show an **External** badge.

## How to use it

- Before connecting or reconnecting, check the team. Switch accounts if prompted.
- Name the account to use. If several match and it matters, Setall asks which one.
- If Gmail might replace a requested sender with the mailbox address, Setall names that address and asks you to choose before approval. You can confirm a verified alias.
- You and team admins manage **Access**. For **Specific teammates**, search by name or email, select people and save, or ask Setall to add them in direct chat. For **Whole team**, confirm with **Share with whole team**.
- An account shared with you shows whose it is. You can read its tool permissions. **Remove from my list**, or asking in a direct chat, ends your access.
- Direct chats support all three types. In verified internal Slack channels and group DMs, say “my inbox” for your own account or one shared with you. Setall prefers a matching team account otherwise. If only your account matches, Setall uses it. Enabled [Slack Connect](channel-slack.md) rooms allow only **External** team accounts. Unverified rooms have no access.
- In Integrations, rename, reconnect or disconnect an account. In chat, rename up to 20 per service, or disconnect one and approve. Manage personal accounts and their permissions in direct chats. Renaming keeps access. Disconnecting removes the account and its [site](sites.md) data.

Check the name in Integrations. Reconnect accounts you manage there or in chat. For others, Setall names who can and links there. One expired account keeps its name and access unless you ask for another. Choose if several expired. Sign in within an hour. Setall finishes work it can do before offering to connect a missing account. [Old chat connections](old-chat-connections.md) cannot be renewed or added back. Chat apps cannot restore them.

Setall may ask for details such as a project ID. If a permission is missing, Setall may send a sign-in link or tell you who can help.

Signing in again can’t grant access the app doesn’t request. Ask Setall for the content to use yourself, or ask an admin to enable access in the team’s app. Then add the account as new.

In direct chat ask Setall to remove one person, share your account with everyone or take a team account you manage back for yourself. Admins can approve external use in chat too. First check who gets access. They see everything in it, even sign-in codes in a mailbox or all your [SharePoint](sharepoint.md) sites.

## Limits and boundaries

- In an internal Slack thread, approve the first use of each personal account, even a read. Connecting it from that thread covers reads. Everyone there sees results. Names stay hidden unless you must choose. A shared account’s card names its owner. Then your settings apply.
- Personal automations recheck access to private and shared accounts. Team ones use neither. Event ones posting to a channel only read the event's account.
- In [Teams](channel-teams.md), internal rooms can connect and use team accounts. Automations there can use them. External rooms use **External** accounts if an admin allows it.
- If the kind of account you asked for is missing, Setall asks before using another.
- Open **Integrations**, choose an account and open **Tools**. Search, change one or set all listed tools. **Reset to defaults** removes custom settings. For tools nobody set, Setall [decides when to ask](approval-modes.md): for a calendar invitation, not for a private event.
- **Off** blocks a tool. **Ask** always asks, except [steps approved ahead](automation-approvals.md). **Auto** runs what you ask for, also in automations. Batches, unapproved personal accounts in a Slack thread and [approve-first](approvals.md) actions still ask.
- In a verified internal chat, ask “Turn off refunds on our team shop account.” Only account managers can approve changes.
- Removing a member removes their own accounts and their access to other people's. Deleting the team removes all its accounts.

## Common misconceptions

- "An admin can use my private or shared account." Only you and the teammates you choose can see or use it.
- "If my private account expired, Setall will use the team account instead." Setall asks before switching account types.
- "Teammates can change an account I share." They can only use it or remove it from their list.
- "An admin can turn my account into a team account." Only you can.
- "Sharing with the whole team hands my account to the admins." You keep managing it unless an admin reconnects it or makes it their own.
- "Any member can fix an expired team account." Only those who manage it can.
