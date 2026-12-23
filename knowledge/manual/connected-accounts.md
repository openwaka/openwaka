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

- **Only me** (private). Any member can add one. Nobody else can see it, admins included.
- **Specific teammates** (shared). The owner chooses up to 50 teammates, who can use it in their direct chats and personal scheduled tasks. Other members and admins cannot see it. The owner can change the list at any time, and access ends at once.
- **Whole team** (team). Every member and scheduled team tasks can use it. Admins can add one, and any member can turn their own account into one.

The owner manages a private or shared account: its access, name, sign-in and tool permissions. Admins manage team accounts, as does the member who added one until an admin reconnects it. Changing who can use an account keeps its tool permissions.

A service can have several accounts, for example two shops. Each has a name of 1 to 40 characters that is unique for that service in the team. Waka uses the name to pick the right one.

## Availability and prerequisites

On **Integrations**, the **All** and **Connected** tabs show one card per service. The card counts active **Team**, **Shared** and **Private** accounts separately. Open the service to see each account's status and who added or shared it. Totals here include accounts marked **Reconnecting** or **Sign-in expired**.

You can switch a team account you manage back to **Only me** or **Specific teammates**. It becomes yours, and its use in external channels ends. Where Slack Connect external permissions are enabled, only admins can turn on **Allow in external channels** (off by default) on a team account's **Access** tab. Such accounts show an **External** badge.

## How to use it

- Name the account when it matters: "post this on the EU shop account".
- To change who can use your account, open it and choose an option under **Access**. For **Specific teammates**, search by name or email, select people and save, or ask Waka in a direct chat to add them. For **Whole team**, confirm with **Share with whole team**. You and team admins can change it.
- An account shared with you shows whose it is. You can read its tool permissions. **Remove from my list**, or asking in a direct chat, ends your access.
- If more than one account matches and the choice matters, Waka asks which one to use.
- Direct chats can use all three kinds. Verified internal Slack rooms use only team accounts; if an admin turns off **Team accounts in Slack channels** in Chat apps, they use only the requester’s private accounts instead. Enabled [Slack Connect channels](channel-slack.md) use only team accounts marked **External**, and none when that setting is off. Unverified rooms have no access.
- Open an account in Integrations to rename, reconnect or disconnect it. Renaming keeps it working. In chat, ask Waka to rename up to 20 accounts you manage for one service or to disconnect one, then confirm. Disconnecting removes the account and its data on [sites](sites.md).

Check the service name in Integrations if Waka cannot find it. Reconnect accounts you manage there or in chat. For others, Waka tells you who can do it without sending a sign-in link. When the only account of the selected type has expired, Waka reconnects it under the same name with the same access unless you ask for another account. If several have expired, specify which one. Finish any sign-in in progress within an hour.

If a report needs a project ID, Waka can tell you which detail is missing before contacting the service. If access is denied because a permission is missing, choose an account with access or reconnect one you manage on Integrations. Otherwise ask its owner or, for a team account, an admin. If your team uses its own sign-in app for this service, first ask a team admin to enable the required permission in the service’s connection settings on Integrations.

## Limits and boundaries

- Shared accounts never work in Slack channels, group chats or scheduled team tasks, even for their owner. Your personal scheduled tasks can use your own accounts and those shared with you. Waka checks this at every run.
- In [Teams](channel-teams.md), internal rooms can use existing team accounts. Use private chat to sign in. No external or scheduled room access.
- Waka never switches to another kind of account on its own. If no account of the kind you asked for is available, it asks before using a different one.
- Open **Integrations**, choose an account and open **Tools**. Search for a tool, change one or set all listed tools together. **Reset to defaults** removes custom settings. By default, sending, inviting and destructive actions ask first. Calendar invitations can ask even when a private event runs automatically.
- **Off** blocks a tool everywhere. **Ask** requires approval even for reading. **Auto** lets a single action run without asking, including in scheduled tasks. Batches still need review.
- In a verified internal chat outside Teams, ask “Which tools can run on our shop account?” or “Turn off refunds on our team shop account.” Only people who manage the account can change settings. Review and approve each change in chat.
- Removing a member removes their private and shared accounts, and their access to other people's. Deleting the team removes all of its accounts.

## Common misconceptions

- "An admin can use my private or shared account." Only you and the teammates you choose can see or use it.
- "If my private account expired, Waka will use the team account instead." Waka does not switch to a different account type on its own; it asks first.
- "Teammates can change an account I share." They can only use it or remove it from their list.
- "An admin can turn my account into a team account." Only you can.
- "Sharing with the whole team hands my account to the admins." You keep managing it unless an admin reconnects it or makes it their own.
- "Any member can fix an expired team account." Only someone who manages it can reconnect it.
