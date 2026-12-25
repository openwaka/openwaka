---
id: ad-campaigns
title: Ad campaigns
summary: Members connect ad accounts on Meta, Google, TikTok and more from chat, get reports and build campaigns, created paused, with approval before every change. Admins disconnect accounts.
category: integrations
visibility: public
status: shipped
coversTools: [ads_list_connections, ads_search_operations, ads_get_operation, ads_execute, ads_connect, ads_disconnect]
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack]
ownerDoc: docs/integrations.md
---

## What it does

Waka can work with your team's ad accounts through AIsa Ads: Meta (Facebook and Instagram), Google, TikTok, LinkedIn, Pinterest, Reddit and Microsoft Advertising. It reads campaigns, ad sets, ads, budgets and performance reports, and it creates or changes them when you ask, for example "create a Meta campaign for our winter sale with $50 a day".

Nothing that can spend money happens without your approval. New campaigns, ad sets and ads are created paused, so nothing is delivered or charged until someone turns them on.

## Availability and prerequisites

AIsa Ads works only if your installation has an AIsa key configured. It is not set up on the Integrations page.

Any full member of the company can connect an ad account they have access to, whatever their job, in a direct chat with Waka: web chat, a Slack DM, Telegram, WhatsApp or iMessage. Guests in your Slack workspace and people from other companies cannot. After that every member of the team can use it in chats with team access, including Slack channels where team accounts are allowed. Ad accounts belong to the team, and one team never sees or uses another team's ad accounts.

## How to use it

- Connect: ask "connect our Meta ad account". Waka sends you a private sign-in link. Sign in at the ad platform and approve access, then tell Waka you are done so it can confirm the connection. The team can use the account right away. Waka tells the other team admins who connected which account, in web chat and by Slack DM or email, and they can disconnect it there with one click.
- See what is connected: "which ad accounts do we have connected?"
- Report: "how did our Google campaigns do last week?" Reports and lookups run right away.
- Build or change: describe what you want in plain words, with the budget, dates and goal. Waka prepares the change and shows an approval with the platform, the ad account, the action, the budget and currency, the schedule, the status, whether delivery starts and every other setting it changes. Approve to run it, or deny.
- Start delivery: say so explicitly, for example "create it and start it now". Otherwise Waka creates it paused, and you can ask later to turn it on, which asks for approval again.
- Disconnect: as a team admin, ask "disconnect our TikTok ad account". Waka asks you to confirm first.

## Limits and boundaries

- Every change asks the person who requested it, and only that person can approve. Changes that can spend money, such as a new campaign, a higher budget or turning delivery on, always ask, however small.
- Budgets are in whole units of the ad account's currency: 50 means 50.00 in that currency, not cents. Dates without a time zone are read in the ad account's time zone.
- Automations can read ad data and send reports, but they cannot make changes. Ask for changes in chat. Those that run a [script](event-triggers.md) cannot read ad data.
- Connecting works only in a direct chat, because the sign-in link is private. If your team uses Slack and Waka cannot check there that you are a full member, it asks you to try again later.
- Only team admins disconnect ad accounts, in a direct chat or with the button in the message about a new account. Only they can also change, in a direct chat, who can use or manage an ad account or Page, such as inviting a person or linking a Google manager account, create an ad account, or change its settings, spend cap, billing or default conversion goals. Members can still change campaigns, ad sets, ads, creatives and audiences, with their own approval.
- Waka does not work with ads in Slack Connect channels, even for your own team members there. Use a direct chat or an internal channel. Ads are not available in Microsoft Teams.
- An approval must fit in one chat message. Waka never leaves details out: if a change has too many for the chat app, it asks you to review it in web chat.
- Disconnecting removes Waka's access only. Campaigns keep running on the ad platform; pause them first if they should stop.
- If a change times out or the ad platform does not confirm it, Waka cannot tell whether it happened. It checks the current state before trying again and never repeats the change on its own.
- Waka can do only what AIsa Ads offers for each platform, and some actions exist on some platforms only.

## Common misconceptions

- "Waka starts spending as soon as it creates a campaign." New campaigns, ad sets and ads start paused unless you explicitly asked to start delivery.
- "I give Waka my ad platform password." You sign in at the ad platform through a private link; Waka never sees the password.
- "Only an admin or a marketing person can connect an ad account." Any full member can. What the account can do depends on your own access at the ad platform.
- "A teammate can approve my budget change." Only the person who asked can approve it.
- "Disconnecting stops my ads." It only removes Waka's access. Pause the campaigns, on the platform or by asking Waka, before disconnecting.
