---
id: team-members-and-roles
title: Team members and roles
summary: How to find colleagues and their email or Slack ID, join a team, invite or remove people, manage roles and switch teams.
category: team-and-security
visibility: public
status: shipped
coversTools: [list_team_members]
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack, teams]
ownerDoc: docs/auth-and-teams.md
---

## What it does

A team shares Waka’s skills, files, connections and memory. It has two roles:

- Admins manage members, roles, settings, Slack, team skills, team connections, REST APIs and MCP servers. With billing, they change plans and buy credits.
- A Waka admin who is a Microsoft Teams or Global admin can connect an enabled organization. Any Waka admin can disconnect it or manage [Teams auto-join](channel-teams.md) in Chat apps.
- Members chat on the web or in linked apps, view members and team settings, add and [share](connected-accounts.md) their own accounts, and manage their automations.
- Members can view team tool permissions. Admins and whoever last connected the account set them. Only you can set your own account’s.
- Everyone can check the team balance and their own usage. Only admins see the [team breakdown](credits-and-billing.md).
- Only admins let Waka [cover for others](proactive-updates.md) or [use websites](use-websites.md) (Members → Settings).
- Everyone can read the [communication style and workspace instructions](personalization-and-brand-kit.md) and help set up the brand kit. Only admins can change the style or instructions.

In verified internal [Teams](channel-teams.md) rooms, find participants’ names and available emails by name or email. Private, external or unverified chats and automations cannot use this lookup.

The creator starts as admin. Every team needs one. In verified internal chats outside Teams, ask for your role, admins’ names and emails, or colleagues’ emails and Slack IDs. Automations there can also look up colleagues.

Search by name, email or Slack handle, including full Slack members outside Waka. Large lists may be incomplete. Matches do not verify channel membership. No lookup in Slack Connect, guest or unverified chats.

## Availability and prerequisites

Manage your team in Settings (the gear beside your name). Use Members for people and roles, Team for settings and admin transfers, and Profile for your teams.

Waka emails invitations when email is set up. Otherwise, admins share the links privately.

## How to use it

- Invite by email (admins): on Members, choose Invite people. On the Email tab, paste up to 20 addresses and pick Admin or Member. Or ask Waka [in chat](change-settings-in-chat.md) to invite members or manage invitations. Each address can have one pending invitation.
- On the Invite link tab, admins can create a link that lets anyone with a Waka account join as a member. Reset or disable a leaked link, or ask Waka to turn it off. The old link stops at once and members stay. When someone leaves or is removed, the link turns off automatically.
- The Invites tab shows roles, senders and expiration dates. Admins can copy links, revoke invitations or resend by email if configured. Pending invitations lapse when the sender loses admin rights or leaves, or when the recipient leaves or is removed.
- Accepting: open the link. If you are signed out, sign in or create an account on that page and you are added when you return. An email invitation works only for the invited address; signed in with another account, you are asked to switch. You can also decline an invitation.
- Change a role (admins): pick Admin or Member in the person's row on Members.
- Remove someone (admins): use the row's menu and confirm. They lose access, and the WhatsApp, Telegram or iMessage accounts they linked for this team are unlinked. You can invite them again.
- Step down as admin: on the Team page, use Transfer admin to make another member an admin; you become a member.
- Leave a team: on Profile, choose Leave team. You need a new invitation to come back, and your WhatsApp, Telegram or iMessage links for that team are removed.
- Switch teams in the sidebar menu or on Profile. Where multiple teams are enabled (including openwaka.com), use Create team in the menu to become its admin. This option disappears at your admin limit (three teams by default). Other memberships do not count. Each team has separate chats, files, memory and settings.

## Limits and boundaries

- Limit: 100 members, excluding Slack-only and Teams-only users. Members labeled Teams cannot become admins.
- An installation your organization runs has one team unless its operator turns on several. People join by invitation, invite link, or Slack or Teams sign-in.
- An invite link always adds people as members. Only an email invitation can make someone an admin directly.
- The last admin cannot leave, be removed or be made a member. Hand over admin first. Deleting your Waka account from Profile follows the same sole-admin rule when other console members remain; see [Data and privacy](data-and-privacy.md).
- You cannot change your own role or remove yourself on the Members page; use Transfer admin or Leave team.
- When email is set up, a team can send up to 50 invitation emails in any 24 hours, resends included. The invite link keeps working past that.
- Unmatched full Slack members join on first DM, mention, form reply, [eligible post](channel-slack.md) or [connected tool](connect-your-tools.md). Labeled Slack, they lack console access and admin roles. Continue with Slack gives regular access. A matching verified account can join by invitation.
- After removal or departure, Slack messages and signing in with Slack cannot restore membership. Ask an admin for an invitation and accept it with your Slack email.

## Common misconceptions

- "Admins can read my private files or use my private accounts." No. Admin rights cover team settings and shared resources, not your files, accounts you have not shared with them or personal memory.
- “Only admins can use the Team page.” All members can view settings and choose their [personal model](model-selection.md).
- "Leaving a team deletes the team." No. The team and its shared files stay for everyone else; only an admin can delete a team, from the Team page.
- "Disconnecting Slack removes Slack-only members at once." No. That takes up to 14 business days.
