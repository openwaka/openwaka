---
id: department-accounts
title: Share an account with your department
summary: Let everyone whom an admin confirmed in your department read data with an account you connected, in their private chats only.
category: integrations
visibility: public
status: shipped
coversTools: [integration_execute]
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack, teams]
ownerDoc: docs/integrations.md
---

## What it does

You can share an account you connected with your own department, for example a bookkeeping account with Finance. Everyone in that department can ask Setall to read data with it, once a team admin has confirmed them. The account stays yours, and an account can be shared with one department at a time.

## Availability and prerequisites

You choose your department in **Profile** or by telling Setall in a one-to-one chat. It counts for accounts only after a team admin has confirmed it. Until then, Profile says that it is waiting, **My department** does not appear under **Access**, and you cannot use accounts shared with it. "Other" does not count as a department. You can only share with the department you are in. If you are an admin, your own choice is confirmed at once.

## How to use it

- Confirm people (admins): on **Members**, the **Department** column shows what each person chose. Choose **Confirm** beside it. To take that back, open the row's menu and choose **Undo department confirmation**.
- Open your account in **Integrations**, choose **My department** under **Access** and save. This replaces any teammates you had chosen.
- To stop sharing, choose **Only me** and save. Your colleagues lose access at their next request.
- Colleagues see the account under **Shared**, with your name. They ask Setall in a private chat, for example "Which invoices are overdue in our bookkeeping account?"
- To let a colleague change things too, choose **Specific teammates** instead.

## Limits and boundaries

- Your department can only read. Actions that change, send or delete something are off, and so are actions Setall cannot tell apart from a change. A tool you set to **Off** or **Ask** stays that way.
- It works in one-to-one chats and in each person's own web chats. [Email](channel-email.md), channels, group chats, shared goals, automations, event triggers and live data in Docs and Sites cannot use it.
- Only you can rename, reconnect or disconnect the account, or change its tool permissions. Admins who are not in the department cannot see it.
- When you share an account this way, your team's admins get an [email](email-notifications.md) with your name, the app and the department. It does not include the account's name or its data. The page tells you so before you save. If you are an admin yourself, no email is sent.
- An admin confirms a person for every account shared with that department, now or later. Setall does not tell you when someone is confirmed, and does not remind admins of people who are waiting. For sensitive data, choose **Specific teammates**.
- Whoever changes department loses access at their next request, and needs a new confirmation even after changing back. If you change yours, the account stays with the earlier one until you change its access.
- If you leave the team, your account is removed.

## Common misconceptions

- "The whole team can use it." Only people in that one department can.
- "My colleagues can remove it from their list." It is listed for as long as they are in the department and you share it.
- "Choosing a department gives me its accounts." Not until an admin confirms it.
- "An admin can choose my department." Everyone chooses their own. Admins only confirm it.
