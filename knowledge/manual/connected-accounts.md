---
id: connected-accounts
title: Private, shared and team accounts
summary: Use a connected account yourself, share it with specific teammates or open it to the whole team; a service can have several named accounts, and you can connect or disconnect them in chat.
category: integrations
visibility: public
status: shipped
coversTools: [connector_execute_action, connector_execute_batch, connector_list_tool_permissions, connector_update_tool_permissions, connector_manage_account]
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack, teams]
ownerDoc: docs/integrations.md
---

## What it does

Every connected account belongs to your team. It can be used by:

- **Only me** (private). Any member can add one. Nobody else sees it, admins included.
- **Specific teammates** (shared). Up to 50 people chosen by the owner have access. Other members, including admins, cannot see it. Removing access works immediately.
- **Whole team** (team). Every member and team automations can use it. Any member can add one, or turn their own account into one.

The owner manages a private or shared account: its access, name, sign-in and tool permissions. Admins manage team accounts, as does the member who added one until an admin reconnects it. Changing who can use an account keeps its tool permissions.

A service can have several accounts, for example two shops. Each has a name of 1 to 40 characters, unique for that service in the team. Waka uses it to pick the right one.

## Availability and prerequisites

Under **Integrations**, **All** and **Connected** count active accounts per service by type. Open a service for status and who added or shared each account. Group totals include **Reconnecting** and **Sign-in expired**.

You can switch a team account you manage back to **Only me** or **Specific teammates**. It becomes yours, and its use in external channels ends. With external permissions enabled, admins can switch **Allow in external channels** on or off in chat or on the team account's **Access** tab. It starts off. Such accounts show an **External** badge.

## How to use it

- Name the account when it matters: "post this on the EU shop account".
- To change who can use your account, open it and choose an option under **Access**. For **Specific teammates**, search by name or email, select people and save, or ask Waka in a direct chat to add them. For **Whole team**, confirm with **Share with whole team**. You and team admins can change it.
- An account shared with you shows whose it is. You can read its tool permissions. **Remove from my list**, or asking in a direct chat, ends your access.
- If several accounts match and the choice matters, Waka asks which to use.
- Direct chats support all three types. In verified internal Slack channels and group DMs, say “my inbox” for your own account or one shared with you. Waka prefers a matching team account otherwise. If only your account matches, Waka uses it. With **Team accounts in Slack channels** off, only your unshared private accounts work. Enabled [Slack Connect](channel-slack.md) rooms require that setting and **External** team accounts. Unverified rooms have no access.
- In Integrations, rename, reconnect or disconnect an account. In chat you can confirm up to 20 renames per service or one disconnection. Manage personal accounts and their permissions in direct chats. Renaming keeps access. Disconnecting removes the account and its [site](sites.md) data.

Check the service name in Integrations. Reconnect accounts you manage there or in chat. For other accounts, Waka names who can and links to the page. A single expired account keeps its name and access unless you ask for another. Choose if several expired. Finish sign-in within an hour. If only some items of a request need an account that isn't connected, Waka delivers the others first and then offers to connect it.

Waka may ask for details, such as a project ID. If a permission is missing, Waka sends you a link to sign in again with it, or names who can. If it is still missing, an admin enables it for the team's sign-in app in service settings. Then add the account again.

In direct chat ask Waka to remove one person, share your account with everyone or take a team account you manage back for yourself. Admins can approve external use in chat too. First check who would get access. They can see what you can, for example in [SharePoint](sharepoint.md).

## Limits and boundaries

- In an internal Slack thread, approve the first use of each personal account, even a read. Connecting it from that thread covers reads. Everyone there sees results. Names stay hidden unless you must choose. A shared account’s card names its owner. Then your settings apply.
- Personal automations recheck access to private and shared accounts. Team ones use neither. Event ones posting to a channel only read the event's account.
- In [Teams](channel-teams.md), internal rooms can connect and use team accounts. Automations there can use them. External rooms use **External** accounts if an admin allows it.
- If the kind of account you asked for is missing, Waka asks before using another.
- Open **Integrations**, choose an account and open **Tools**. Search, change one or set all listed tools. **Reset to defaults** removes custom settings. Other tools follow the team’s [approval mode](approval-modes.md). Calendar invitations can ask even when a private event runs directly.
- **Off** blocks a tool. **Ask** always asks, except [steps approved ahead](automation-approvals.md). **Auto** allows single actions, also scheduled. Batches, unapproved personal accounts in a Slack thread and [approve-first](approvals.md) actions still ask.
- In a verified internal chat (private in Teams), ask “Turn off refunds on our team shop account.” Only account managers can approve changes.
- Removing a member removes their own accounts and their access to other people's. Deleting the team removes all its accounts.

## Common misconceptions

- "An admin can use my private or shared account." Only you and the teammates you choose can see or use it.
- "If my private account expired, Waka will use the team account instead." Waka asks before switching account types.
- "Teammates can change an account I share." They can only use it or remove it from their list.
- "An admin can turn my account into a team account." Only you can.
- "Sharing with the whole team hands my account to the admins." You keep managing it unless an admin reconnects it or makes it their own.
- "Any member can fix an expired team account." Only those who manage it can.
