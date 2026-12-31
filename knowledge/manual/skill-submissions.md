---
id: skill-submissions
title: Submit a skill for the whole team
summary: Members who are not admins can turn their work into a skill and submit it. Any admin can publish it or return it with a reason. What admins see and how you hear the result.
category: capabilities
visibility: public
status: shipped
coversTools: [workspace_settings]
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack, teams]
ownerDoc: docs/skills.md
---

## What it does

Only admins can add [team skills](skills.md). If you are not an admin, Setall can turn work you just did into a skill and send it to your team's admins. An admin reads it and publishes it for everyone, or returns it to you with a reason.

## Availability and prerequisites

Any member can submit a skill from a chat with Setall that only the team can read. Admins do not need to submit. Setall adds the skill for them once they agree. If Setall sends you to an admin instead of submitting, your installation does not offer this yet.

Admins decide on the card Setall sends them, in a direct chat with Setall, or on the Skills page under **Waiting to publish**. In internal channels, Setall can list submitted skill names, status and Skills page links without showing draft contents or return reasons.

## How to use it

1. Ask Setall, for example “Turn this refund report into a skill and submit it for the team.” Or say how everyone should do it from now on, for example “Always leave tax out of the sales report. Save this for the team.” If the team already has a skill for that work, Setall submits a new version of it.
2. If you clearly asked to submit it, Setall sends it. Otherwise it [asks first](approval-modes.md). The card shows the name, the purpose, the files, the admins who will receive it, and any email address or phone number Setall found in the text. Nothing is sent before you approve. Publishing a skill always shows the admin a card.
3. Every admin gets a card in web chat, and in Slack or Teams where Setall can reach them. An admin Setall cannot reach there gets an email.
4. An admin reads the skill exactly as Setall will read it, including the settings at the top of the file, and chooses **Publish** or **Return**. A return needs a reason. If the team already has a skill with that name, the admin sees what would change and can replace it.
5. Setall tells you the result privately, in the app you asked from. If you asked in a Slack channel, the thread also gets a short note that the skill was published or returned, without the reason. After a return, say what to change and submit it again.

If your team uses the plugin preview, open **Skills → Your submissions** and choose **View draft**. You can read the text files you submitted while they await a decision. If the team already has a skill with the same name, opening it under **Team skills** shows the published version. A new submission replaces the previous draft. Published and returned drafts leave the list.

## Limits and boundaries

- The team cannot use a submitted skill until an admin publishes it.
- The first decision counts. The other admins then see who decided.
- All admins of your team can read everything in the skill you submit.
- Setall looks for email addresses and phone numbers, but not names. Remove customer details yourself.
- If you submit a newer version of the same skill, it replaces the one that is waiting.
- If the team has switched off its skill of that name, a new version stays off until an admin turns it on.
- If your skill has the name of one that Setall provides, the team uses yours instead once it is published. The admin sees this before deciding.
- Setall removes invisible characters and characters that reverse the reading direction before it submits, and the card says how many. Arabic, Hebrew and emoji stay as they are.
- A long skill or a long list of files is shortened on the card. Admins can read all of it on the Skills page.
- A skill can have up to 100 files, 1 MB per file and 5 MB in total.

## Common misconceptions

- “My skill is live as soon as I submit it.” An admin has to publish it first.
- “An admin can change my skill while publishing it.” They publish exactly what you submitted. If something should change, they return it.
