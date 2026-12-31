---
id: ad-campaigns
title: Ad campaigns
summary: Members connect ad accounts on Meta, Google, TikTok and more, on the Integrations page or in chat, get reports and build campaigns, created paused. Admins disconnect accounts.
category: integrations
visibility: public
status: shipped
coversTools: [integration_search, integration_execute, integration_connect]
coversSkills: [client-report, ad-creative-brief]
coversChannels: [web, whatsapp, telegram, imessage, slack]
ownerDoc: docs/integrations.md
---

## What it does

Setall can work with your team's ad accounts through AIsa Ads: Meta (Facebook and Instagram), Google, TikTok, LinkedIn, Pinterest, Reddit and Microsoft Advertising. It reads campaigns, ad sets, ads, budgets and performance reports, and it creates or changes them when you ask, for example "create a Meta campaign for our winter sale with $50 a day".

By default, Setall asks before a change that could spend money. New campaigns, ad sets and ads are created paused, so nothing is delivered or charged until someone turns them on.

Two built-in [skills](skills.md) also work read-only from connected Meta or Google ad accounts (or spreadsheets you share): weekly or monthly client reports, and creative briefs for your designer's next batch of ads. They only recommend edits; live changes still wait for your approval.

To see the tool settings of one account, open it in Integrations and choose **Tools**, or ask Setall. A team admin can change or reset them there, or in chat after reviewing the card. Off blocks the action. Ask requires approval even for a read. With Auto, a change still needs a card if Setall cannot verify that you requested it. Admin-only changes always need an admin's card approval. Automations can only read.

## Availability and prerequisites

AIsa Ads works only if your installation has an AIsa key configured.

Any full member of the company can connect an ad account: on the Integrations page, from a direct chat with Setall (web chat, a Slack DM, Telegram, WhatsApp or iMessage) or in an internal Slack channel. Slack guests and people from other companies cannot. After that every member of the team can use it in chats with team access, including Slack channels where team accounts are allowed. Ad accounts belong to the team, and one team never sees or uses another team's ad accounts.

## How to use it

- Connect: open the platform in Integrations and choose Add account, or ask "connect our Meta ad account". Only you can use the chat button, even in Slack. Check which account your browser is signed in to first, because that one gets connected. Approve access and close the page: usually within a minute, Setall confirms the connection and goes on with your request. Setall tells the other admins, who can disconnect the account with one click.
- See what is connected: open the platform in Integrations, or ask "which ad accounts do we have connected?"
- Report: "how did our Google campaigns do last week?" Reports and lookups run right away by default.
- Build or change: describe what you want in plain words, with the budget, dates and goal. By default, Setall prepares the change and shows an approval with the platform, the ad account, the action, the budget and currency, the schedule, the status, whether delivery starts and every other setting it changes. Approve to run it, or deny.
- Start delivery: say so explicitly, for example "create it and start it now". Otherwise Setall creates it paused, and you can ask later to turn it on, which asks for approval again by default.
- Disconnect: as a team admin, choose Disconnect in the account's settings in Integrations, or ask "disconnect our TikTok ad account". Setall asks you to confirm first.

## Limits and boundaries

- Only the person who requested a change can approve it. Changes that can spend money, such as a new campaign, a higher budget or turning delivery on, ask by default, however small. By default, only a new creative, image, video, label or list of excluded keywords you ask for is added [without a card](approval-modes.md), because no ad uses it yet.
- Budgets are in whole units of the ad account's currency: 50 means 50.00 in that currency, not cents. Dates without a time zone are read in the ad account's time zone.
- Automations can read ad data and send reports, but they cannot make changes. Ask for changes in chat. Those that run a [script](event-triggers.md) cannot read ad data.
- If your team uses Slack and Setall cannot check there that you are a full member, it asks you to try again later.
- Only team admins disconnect ad accounts: on the Integrations page, in a direct chat, in an internal Slack channel or with the button in the message about a new account. Only they can change who can use or manage an ad account or Page, such as inviting a person or linking a Google manager account, or create an ad account or change its settings, spend cap, billing or default conversion goals. Members can still change campaigns, ad sets, ads, creatives and audiences, with their own approval when required.
- Setall does not work with ads in Slack Connect channels, even for your own team members there. Use a direct chat or an internal channel. Ads are not available in Microsoft Teams.
- An approval must fit in one chat message. Setall never leaves details out: if a change has too many for the chat app, it gives you the link to web chat to do it there.
- Disconnecting removes Setall's access only. Campaigns keep running on the ad platform; pause them first if they should stop.
- If a change times out or the ad platform does not confirm it, Setall cannot tell whether it happened. It checks the current state before trying again and never repeats the change on its own.
- Setall can do only what AIsa Ads offers for each platform, and some actions exist on some platforms only.

## Common misconceptions

- "Setall starts spending as soon as it creates a campaign." New campaigns, ad sets and ads start paused unless you explicitly asked to start delivery.
- "I give Setall my ad platform password." You sign in at the ad platform through a private link; Setall never sees the password.
- "Only an admin or a marketing person can connect an ad account." Any full member can. What the account can do depends on your own access at the ad platform.
- "A teammate can approve my budget change." Only the person who asked can approve it.
- "Disconnecting stops my ads." It only removes Setall's access. Pause the campaigns, on the platform or by asking Setall, before disconnecting.
