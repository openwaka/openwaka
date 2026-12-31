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

Teams share Setall’s skills, files, connections and memory. Roles:

- Admins manage members, roles, settings, Slack, team skills, connections, REST APIs and MCP servers. With billing, they change plans and buy credits.
- A Setall admin who is a Microsoft Teams or Global admin can connect an enabled organization. Any Setall admin can disconnect it or manage [Teams auto-join](channel-teams.md).
- Members chat on the web or in linked apps, view members and team settings, add and [share](connected-accounts.md) accounts, add personal [MCP servers](custom-mcp-servers.md) and [REST APIs](custom-integrations.md) when allowed, and manage their automations.
- Members view team tool permissions; admins and the member who last connected the account set them. Only you manage your own personal accounts, MCP servers and REST APIs.
- Everyone checks the team balance and their own usage; only admins see the [team breakdown](credits-and-billing.md).
- Only admins toggle [out-of-office cover](proactive-updates.md), [using websites](use-websites.md), or **Members can add personal MCP servers and REST APIs** (Members → Settings).
- Everyone reads the [communication style and team instructions](personalization-and-brand-kit.md) and helps with the brand kit; only admins edit style or instructions.

In verified internal [Teams](channel-teams.md) rooms, find participants’ names and available emails by name or email. No lookup in private, external or unverified chats or automations.

The creator starts as admin. Every team needs one. To connect Slack or Teams, pay, or set up a service's OAuth app, the page names admins and has **Copy link**. In verified internal chats outside Teams, ask for your role, admins’ names and emails, or colleagues’ emails and Slack IDs. Automations there can look up colleagues.

Search by name, email or Slack handle, including full Slack members outside Setall. Large lists may be incomplete. Matches do not prove channel membership. No lookup in Slack Connect, guest or unverified chats.

## Availability and prerequisites

Manage your team in Settings (at the bottom of the sidebar). Use Members for people and roles, Team for settings and admin transfers, and Profile for your teams.

Setall emails invitations when email is set up. Otherwise, admins share links privately.

## How to use it

- Invite by email (admins): on Members, choose Invite people → Email, paste up to 20 addresses and pick Admin or Member, or ask Setall [in chat](change-settings-in-chat.md). Each address can have one pending invite.
- On the Invite link tab, admins create a link so anyone with a Setall account joins as a member. Reset or disable a leaked link, or ask Setall to turn it off; members stay. Removing someone turns the link off.
- Invites shows roles, senders and expiry dates. In a row’s menu, admins copy the link, revoke or resend. Pending invites lapse if the sender leaves or loses admin rights, or the recipient leaves or is removed.
- Accepting: open the link. If signed out, sign in or create an account there and you are added. An email invitation works only for the invited address; signed in with another account, you are asked to switch. You can decline. If expired, ask for a new one.
- Change a role (admins): pick Admin or Member in the person's row. Making someone an admin asks first. Confirm [departments](department-accounts.md) there too.
- Remove someone (admins): use the row's menu and confirm. They lose access and their WhatsApp, Telegram and iMessage links for this team. Admins can read and [take over](slack-goals.md) their unfinished web goals. You can invite them again.
- Step down: on the Team page, use Transfer admin to make another member an admin; you become a member.
- Leave a team: on Profile, choose Leave team. It works like removal; you need a new invitation to return.
- Switch teams in the sidebar menu or on Profile. Where multiple teams are enabled (including setall.com), use Create team in the menu to become its admin. It disappears at your admin limit (three teams by default). Other memberships do not count. Each team has separate chats, files, memory and settings.

## Limits and boundaries

- Limit: 100 members, excluding Slack-only and Teams-only users. Members labeled Teams cannot become admins.
- Own installations default to one team. [Early access](early-access.md) can gate creation, never invitations or eligible automatic joining.
- An invite link adds members; only an email invitation can add an admin.
- The last admin cannot leave, be removed or be made a member. Hand over first. Deleting your Setall account from Profile follows the same sole-admin rule when other console members remain; see [Data and privacy](data-and-privacy.md).
- On Members you cannot change your own role or remove yourself.
- With email set up, a team can send up to 50 invitation emails in any 24 hours, resends included. The invite link still works.
- Unmatched full Slack members join on first DM, mention, form reply or [eligible post](channel-slack.md). Labeled Slack, they lack console access and admin roles. Continue with Slack gives regular access. A matching verified account can join by invitation.
- After removal or departure, Slack messages and signing in with Slack cannot restore membership. Ask an admin for a new invitation and accept it with an account matching your Slack email.

## Common misconceptions

- "Admins can read my private files or use my private accounts." No. Admin rights cover team settings and shared resources, not your private files, unshared accounts, personal MCP servers, personal REST APIs or personal memory.
- “Only admins can use the Team page.” All can view settings and pick a [model](model-selection.md) if unlocked.
- "Leaving a team deletes the team." No. The team and its shared files stay for everyone else; only an admin can delete it on the Team page.
- "Disconnecting Slack removes Slack-only members at once." No. That takes up to 14 business days.
