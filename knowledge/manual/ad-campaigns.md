---
id: ad-campaigns
title: Ad campaigns
summary: Team admins connect ad accounts on Meta, Google, TikTok and more, on the Integrations page or in chat; members get reports and build campaigns, created paused.
category: integrations
visibility: public
status: shipped
coversTools: [integration_search, integration_execute, integration_connect]
coversSkills: [client-report, ad-spend-audit, ad-performance-drop, ad-creative-fatigue, wasted-search-terms, ad-budget-reallocation, ad-landing-page-check, ad-creative-brief]
coversChannels: [web, whatsapp, telegram, imessage, slack]
ownerDoc: docs/integrations.md
---

## What it does

Waka can work with your team's ad accounts through AIsa Ads: Meta (Facebook and Instagram), Google, TikTok, LinkedIn, Pinterest, Reddit and Microsoft Advertising. It reads campaigns, ad sets, ads, budgets and performance reports, and it creates or changes them when you ask, for example "create a Meta campaign for our winter sale with $50 a day".

By default, Waka asks before a change that could spend money. New campaigns, ad sets and ads are created paused, so nothing is delivered or charged until someone turns them on.

Eight built-in [skills](skills.md) also guide read-only analysis on connected Meta or Google ad accounts (or spreadsheets you share): weekly/monthly client reports, spend and cap checks, performance drop diagnosis, creative fatigue, wasted Google search terms, budget reallocation, landing page match and next-batch creative briefs. They only recommend edits; live changes still wait for your approval.

To see the tool settings of one account, open it in Integrations and choose **Tools**, or ask Waka. A team admin can change or reset them there, or in chat after reviewing the card. Off blocks the action. Ask requires approval even for a read. With Auto, a change still needs a card if Waka cannot verify that you requested it. Admin-only changes always need an admin's card approval. Automations can only read.

## Availability and prerequisites

AIsa Ads works only if your installation has an AIsa key configured.

A team admin connects each ad account once, on the Integrations page, from a direct chat with Waka (web chat, a Slack DM, Telegram, WhatsApp or iMessage) or an internal Slack channel. After that every member of the team can use it in chats with team access, including Slack channels where team accounts are allowed. Ad accounts belong to the team, and one team never sees or uses another team's ad accounts.

## How to use it

- Connect: as a team admin, open the platform in Integrations and choose Add account, or ask "connect our Meta ad account". In chat, Waka shows a connect button that works only for you, also in a Slack channel. First check which account your browser is signed in to at the ad platform, because that is the one that gets connected. Approve access and you can close the page: usually within a minute, Waka confirms the connection and goes on with your request.
- See what is connected: open the platform in Integrations, or ask "which ad accounts do we have connected?"
- Report: "how did our Google campaigns do last week?" Reports and lookups run right away by default.
- Build or change: describe what you want in plain words, with the budget, dates and goal. By default, Waka prepares the change and shows an approval with the platform, the ad account, the action, the budget and currency, the schedule, the status, whether delivery starts and every other setting it changes. Approve to run it, or deny.
- Start delivery: say so explicitly, for example "create it and start it now". Otherwise Waka creates it paused, and you can ask later to turn it on, which asks for approval again by default.
- Disconnect: as a team admin, choose Disconnect in the account's settings in Integrations, or ask "disconnect our TikTok ad account". Waka asks you to confirm first.

## Limits and boundaries

- Only the person who requested a change can approve it. Changes that can spend money, such as a new campaign, a higher budget or turning delivery on, ask by default, however small. By default, only a new creative, image, video, label or list of excluded keywords you ask for is added [without a card](approval-modes.md), because no ad uses it yet.
- Budgets are in whole units of the ad account's currency: 50 means 50.00 in that currency, not cents. Dates without a time zone are read in the ad account's time zone.
- Automations can read ad data and send reports, but they cannot make changes. Ask for changes in chat. Those that run a [script](event-triggers.md) cannot read ad data.
- Only team admins connect or disconnect ad accounts: on the Integrations page, in a direct chat or in an internal Slack channel. In chat, the sign-in link goes only to the admin who asked. Only team admins can change who can use or manage an ad account or Page, such as inviting a person or linking a Google manager account, or create an ad account or change its settings, spend cap, billing or default conversion goals. Members can still change campaigns, ad sets, ads, creatives and audiences, with their own approval when required.
- Waka does not work with ads in Slack Connect channels, even for your own team members there. Use a direct chat or an internal channel. Ads are not available in Microsoft Teams.
- An approval must fit in one chat message. Waka never leaves details out: if a change has too many for the chat app, it gives you the link to web chat to do it there.
- Disconnecting removes Waka's access only. Campaigns keep running on the ad platform; pause them first if they should stop.
- If a change times out or the ad platform does not confirm it, Waka cannot tell whether it happened. It checks the current state before trying again and never repeats the change on its own.
- Waka can do only what AIsa Ads offers for each platform, and some actions exist on some platforms only.

## Common misconceptions

- "Waka starts spending as soon as it creates a campaign." New campaigns, ad sets and ads start paused unless you explicitly asked to start delivery.
- "I give Waka my ad platform password." You sign in at the ad platform through a private link; Waka never sees the password.
- "Any member can connect an ad account." Only team admins can; members use the accounts the team has connected.
- "A teammate can approve my budget change." Only the person who asked can approve it.
- "Disconnecting stops my ads." It only removes Waka's access. Pause the campaigns, on the platform or by asking Waka, before disconnecting.
