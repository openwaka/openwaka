# Product Truth · Setall

## Platform

Web (modern desktop and mobile browsers) for the console and the public pages. The agent itself is also reachable in WhatsApp, Telegram, iMessage and Slack. In the UI the product and the agent are called "Setall".

## Users

Teams that want an AI coworker. An admin sets up the team, connects integrations and invites people; members chat with Setall, link their own chat-app accounts and read what it produces. Visitors to the public pages are people evaluating the product.

## Product Purpose

Setall is a team AI coworker. People ask it for work in web chat or in a chat app. It pulls data from connected tools, writes reports, runs automations, and asks before anything hard to undo. The console is where a team sets that up and inspects the results: chat, chat-app links, automations, integrations, published Docs, skills, members and billing.

## Positioning

Setall is a coworker, not a tool.
- **Chat first**: the main surface is conversation. Web chat is built into the console; WhatsApp, Telegram, iMessage and Slack are chat apps an admin connects once and members then link to their own accounts.
- **Team-scoped**: everything the console shows belongs to the current team. A person can belong to several teams and switch between them.
- **Honest about state**: a chat app is "connected" only when a real link exists; the console does not present unconfigured or unavailable things as working.

## Navigation Modules

The console opens on Chat (`/chat`). The sidebar has the main modules as icons with their names below, and a line sets the daily ones apart. It stays the same on every page: Settings and Skills open their own list beside it. Below the modules, **Recent** opens the member's other conversations over any page, with the pinned ones on top, and **Archived** the same list at the ones they put away. Cmd+K or Ctrl+K searches them and the pages from anywhere. A member who wants the conversations always in view picks the wide sidebar under Profile → Appearance. It has them under the modules, and Settings and Skills put their list in its place, with "Back to Setall" on top of the settings. On a phone the sidebar is a drawer with the same content as the wide one.

Main modules:

1. **Chat** (`/chat`): the member's main chat with the current team's Setall, and any number of other conversations (`/chat?job=<id>`). The **+** beside Chat begins one, its first line becomes the title, and it is in the list from the first message on. Each can be renamed, pinned and archived. Deleting one also cancels the automations the member set up in it. Balanced or Smart for the next message and `!fast` and `!deep` for one reply.
2. **Activity** (`/activity`): what waits for the member, with a count of the unopened items in the menu: approval cards, goal questions and their own scheduled runs that failed, were missed or are blocked. Below it are 12 months of handled items and results, by day. Each item links to where it is handled. A waiting item can be dismissed, a handled one removed, and both undone. Filters by app, goals and automations. Shown while the `activity` flag is on.
3. **Goals** (`/goals`, `/goals/[goalId]`): the member’s own goals, with what Setall waits for, the plan, history, result and credits. Pause, resume, stop (final) or change the credit cap. An admin switches to the team’s goals, where private ones are only counted per person. When someone leaves the team, an admin can read and take over their unfinished web goals. Shown when the team can start goals or the member can see one. A goal starts here, in web chat, Slack or Microsoft Teams. Slack goals are answered in their thread, all others on their page.
4. **Chat apps** (`/channels`): WhatsApp, Telegram and iMessage as this deployment has configured them, with each member's own link; the team's own Slack and Microsoft Teams, which an admin connects here and manages on a page per app (connection, access, channels and their models). Every app has the same row, and everything beyond its status sits behind Manage. Unconfigured apps show an admin setup hint.
5. **Automations** (`/reminders`, `/reminders/[reminderId]`): work Setall starts on its own, on a schedule or when something happens, in one list. Scheduled ones also have a calendar, run now and run history. Create, edit, pause, resume, cancel or delete (final).
6. **Integrations** (`/connector`, `/connector/[service]`): catalog of connectors with accounts that are private, shared with specific teammates or open to the team, plus custom REST APIs (`/connector/api/[id]`) and custom MCP servers (`/connector/mcp/[id]`).
7. **Docs** (`/docs`): the team's published documents, with search, filters and sharing. `/docs/[docId]` is the reader, which has no sidebar.
8. **Skills** (`/skills`, `/skills/[name]`): the team's skills. Everyone reads the files; admins upload, edit text files and download.

Settings:

- **Team** (`/team`): all members can set their personal model and start brand kit setup in chat. Admins manage the name, avatar, agent display name, communication style, team instructions, workspace and command models, and team deletion.
- **Members** (`/members`): members and pending invitations. Admins invite by email or share an invitation link, change roles, remove members and choose whether Setall covers for out-of-office teammates; anyone can leave. Roles are admin and member.
- **Billing** (`/billing`): credits, personal or team usage, plan, top-ups. Exists only when billing is enabled on the deployment; otherwise the page is a 404 and the link is hidden.
- **Profile** (`/account`): name, email, language, time zone, private personal context for your requests in direct and internal team chats, teams, sign out, and your own usage when billing is on.

Standalone pages (no sidebar): sign-in, create team, pick team, accept invitation or join link, the live view of Setall's cloud browser for the person it works for, checkout (`/checkout`, when billing is enabled: a team admin starts a Team subscription, with an offer from an email link or a typed code), and the 404 page.

## Localization

- **Locales**: English (`en`), Simplified Chinese (`zh`), Brazilian Portuguese (`pt-BR`) and German (`de`).
- **Console and Docs reader**: the first paint is rendered in the right language on the server: cookie `waka_locale`, then the browser's `Accept-Language`, then English. A signed-in account's saved language is adopted once the session loads.
- **Switching**: the account menu, the Profile page and the sign-in pages switch without a reload. The choice is stored in the `waka_locale` cookie and in `localStorage` (`waka_locale_preference`), and, when signed in, on the account, which also picks the language of emails. `<html lang>` and the page title follow.
- **Public pages** (`/`, `/product…`, `/solutions…`, `/playbooks`; the old `/integrations/<channel>` pages redirect to the homepage): the address picks the language (English unprefixed, `/zh`, `/pt-br`). There is no redirect by cookie or browser language; a suggestion bar offers the browser's language instead. Visiting a page does not change the stored preference.
- **Strings**: console text lives in `lib/i18n.tsx` (English, Chinese) and `lib/locales/pt-BR.json`; public page copy lives in `messages/<locale>.json`.
- **User content stays as written**: names, task titles and skill files are never translated or truncated.

## Operating Context & State

- Data is stored per team in Postgres; the console reads and writes it through team-scoped APIs. Files and published Docs live in S3-compatible storage.
- Signed-out visitors to a console page are sent to `/login?next=<path>`. Signed-in users without a team are sent to `/onboarding/org`; after sign-in a user with no team gets one created automatically, unless they are following an invitation or join link.
- After sign-in with no `next`, a user with one team goes to `/chat`; a user with several teams goes to `/orgs` to pick one.
- Public pages are server-rendered per locale and indexable; console pages are not indexed.
- The language preference and the reminders list/calendar choice live in the browser, apart from team data.
