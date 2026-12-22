---
id: connected-accounts
title: Private and team accounts
summary: Connected accounts are private to one member or shared with the team; a service can have several named accounts, and you can connect or disconnect them in chat.
category: integrations
visibility: public
status: shipped
coversTools: [connector_execute_action, connector_execute_batch, connector_list_tool_permissions, connector_update_tool_permissions]
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack, teams]
ownerDoc: docs/integrations.md
---

## What it does

Every connected account belongs to your team and is either private or shared:

- Private accounts. Any member can add one. Only that member can use it, and only that member can reconnect, rename or disconnect it. Nobody else on the team can see it, admins included.
- Team accounts. Only admins can add them. Every member can use them, and so can scheduled team tasks. Only admins reconnect, rename or disconnect them.

A service can have several accounts, for example two shops. Each has a name of 1 to 40 characters that is unique for that service in the team, across private and team accounts. Waka uses the name to pick the right one.

## Availability and prerequisites

On **Integrations**, the **All** and **Connected** tabs show one card per service. The card counts active **Team** and **Private** accounts separately. Open the service to see who added each account and its status. The **Team** and **Private** totals here also include accounts marked **Reconnecting** or **Sign-in expired**.

Admins can also switch an account they can see between private and team: an admin can turn their own private account into a team account, or turn a team account into their own private account. Switching a team account to private automatically turns off external-channel access for it. An admin cannot convert another member's private account, because admins cannot see it; to share the same service with the team, an admin adds a separate team account. Where Slack Connect external permissions are enabled for the team, admins can open a team account's **Access** tab on the Integrations page and turn on **Allow in external channels** (off by default); enabled accounts display an **External** badge.

## How to use it

- Name the account when it matters: "post this on the EU shop account".
- Waka uses your private accounts for your own work and team accounts for shared work. If more than one account matches and the choice matters, Waka asks which one to use.
- Direct chats can use personal and team accounts. Verified internal Slack rooms use only team accounts by default; if an admin turns off **Team accounts in Slack channels** in Chat apps, only the requester’s personal accounts are available in verified internal rooms. Enabled [Slack Connect channels](channel-slack.md) cannot use connected accounts unless an admin turns on **Allow in external channels** for a specific team account (off by default); they never use personal accounts, and turning off **Team accounts in Slack channels** also disables external-enabled team accounts there. External requesters and team tasks never use personal accounts. Unverified rooms have no access.
- To rename, reconnect or disconnect, open the account on the Integrations page. Renaming keeps the account working under its new name. You can also ask Waka in chat to disconnect a third-party account (Waka asks you to confirm first; members disconnect their own private accounts and admins disconnect team accounts). Disconnecting revokes access and removes the account and its [event handlers](event-triggers.md); to use it again, add it again.

Check the service name in Integrations if Waka cannot find it. Reconnect your own private accounts there or in chat. For a team account Waka directs members to an admin without sending a sign-in link. When the only account of the selected type has expired, Waka reconnects it under the same name with the same access unless you ask for another account. If several have expired, specify which one. Finish any sign-in in progress within an hour.

If a report needs a project ID, Waka can tell you which detail is missing before contacting the service. If access is denied because a permission is missing, choose an account with access or reconnect your private account on Integrations. For a team account, ask a team admin. If your team uses its own sign-in app for this service, first ask a team admin to enable the required permission in the service’s connection settings on Integrations.

## Limits and boundaries

- In [Teams](channel-teams.md), internal rooms can use existing team accounts. Use private chat to sign in. No external or scheduled room access.

- Scheduled team tasks only use team accounts, never anyone's private account. Your personal scheduled tasks can use your private accounts.
- Waka never switches to another kind of account on its own. If no account of the kind you asked for is available, it asks before using a different one.
- Open **Integrations**, choose an account and open **Tools**. Search for a tool, change one or set all listed tools together. **Reset to defaults** removes custom settings. By default, sending, inviting and destructive actions ask first. Calendar invitations can ask even when a private event runs automatically.
- **Off** blocks a tool everywhere. **Ask** requires approval even for reading. **Auto** lets a single action run without asking, including in scheduled tasks. Batches still need review.
- In a verified internal chat outside Teams, ask “Which tools can run on our shop account?” or “Turn off refunds on our team shop account.” Only the private owner or a team admin respectively can change settings. Review and approve each change in chat.
- Removing a member from the team removes their private accounts. Deleting the team removes all of its accounts.

## Common misconceptions

- "An admin can use my private account." Private accounts are visible and usable only by the member who added them.
- "If my private account expired, Waka will use the team account instead." Waka does not switch to a different account type on its own; it asks first.
- "An admin can turn my private account into a team account." Admins cannot see other members' private accounts, so they cannot convert them; an admin adds a separate team account instead.
- "A member can fix an expired team account." Only admins can reconnect team accounts. Members see "Only an admin can manage team connections."
