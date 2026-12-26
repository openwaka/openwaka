---
id: credits-and-billing
title: Credits and billing
summary: Check the team balance, plan and credit usage in Billing or chat. Learn who can see the breakdown, what costs credits and what happens at zero.
category: billing
visibility: public
status: shipped
coversTools: [usage_balance]
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack]
ownerDoc: docs/billing.md
---

## What it does

The team shares prepaid credits across chat apps. Model work, tool steps, paid AIsa calls (data, images, video at actual cost), automation runs and Waka’s [own checks](proactive-updates.md) use credits. Automations that run a [script](event-triggers.md) do not. Long chats and large files cost more.

Only your first team gets starter credits. They never expire and unlock in four steps, by default up to US$25:

- US$2.50 when you start.
- US$10 for Slack or Microsoft Teams (if enabled), not both.
- US$2.50 when a member links WhatsApp, Telegram or iMessage.
- US$10 when a second member joins, or the team gets a paid plan.

Unlock steps in any order. Earned credits stay if you disconnect an app or a member leaves. Each Slack workspace, Teams organization or chat account counts once across all teams. Setup shows each step, Billing those left. Operators can change or disable rewards. Later teams start at zero, even after team or account deletion.

## Availability and prerequisites

Billing is on at openwaka.com. With billing off, usage is unmetered, and credits and Billing are hidden. Outside services may still charge. Plans, top-ups and invoices require Stripe. Without it, you can check usage and the operator adds credits.

The account menu shows the team balance. In Settings, open Billing. Overview shows rolled-over, monthly plan, top-up and free credits, expiry or reset dates and an estimate based on the last 7 days. Everyone sees the plan, monthly credits and renewal or end date. Admins manage plans, purchases, auto top-ups and invoices.

## How to use it

- Open **Usage** for credits, runs and active days over 7, 30 or 90 days or the current cycle (30 days without an active cycle). Overview splits spend by channel and model, Activity lists recent chats and automations, and Automations lists each one that used credits. Admins see the whole team, plus Team for spend by member. Other members’ private chats and automations never show a name. Members see only their own activity. Older charges may lack an automation or model name.
- For your own usage in the current team, open **Usage** in Profile. It also shows the hours you work and the models used.
- In a verified internal chat, ask Waka for the balance, plan or usage breakdown. The same access rules apply. Shared chats hide the names of all private automations. These checks are unavailable in Slack Connect, guest chats and automations.
- Teams start on Free. Choosing monthly credits on Home or Pricing only preselects a Team size in Billing, if available. Admins confirm upgrades in USD (BRL in Brazil).
- Email links apply offers automatically after sign-in. With a code, choose **Have a promotion code?** on Pricing or paste it in Billing, which checks it. Admins can switch plans and review the team, first month and renewal before paying on Stripe.
- Codes are for new subscriptions only. Some work once per team, even across admins and resubscriptions.
- Team trials share the smallest allowance without a card or auto-renewal. Billing shows the balance and expiry, which an upgrade does not change.
- Unused plan credits roll over for one month, then expire.
- Credits expiring soonest are used first, followed by top-ups and then free credits.
- Changing size: a larger plan starts at once, prorated for the days left in the cycle. A smaller size starts at the next renewal.
- Cancelling: the Team plan continues to the end of the period. Plan and rolled-over credits stop then; top-up credits stay. Changing the card or payment method and cancelling go through Stripe's billing portal.
- Members who run low choose Ask an admin for more, or [ask Waka in chat](change-settings-in-chat.md) and confirm. Waka emails team admins with a verified email address. Each member can ask once every 10 minutes.
- See [Top-ups and Slack alerts for admins](top-ups.md).

## Limits and boundaries

- At zero credits Waka pauses, including balance checks. Work stops at the next step with a notice. Once credits arrive, a chat request [continues by itself](top-ups.md) if its notice says so. **Stopped requests** in Billing lists yours and counts colleagues’. New requests point admins to Billing and members to an admin, by name in most chat apps.
- At US$0.50 or less without automatic card top-up, the team runs one request at a time. Retry after it finishes or add credits.
- At zero, Waka skips scheduled runs permanently and notifies the creator.
- After a top-up, resume paused event automations.
- Unfinished videos and similar jobs hold credits. Billing shows what is left.
- While a Team renewal invoice is unpaid, Waka grants only 10% of the plan's monthly credits (at most US$25) for up to 7 days. Billing shows the deadline. Paying adds the rest of the plan credits and restores the full validity period; if it goes unpaid, the unused part expires. A partial refund or dispute limits that invoice's remaining credits to its unrefunded, undisputed share. A full refund, full dispute, void or uncollectible invoice removes the remaining credits.
- Asking an admin for credits needs email set up on the installation.
- A team with a pending or active Stripe subscription or an unpaid Pix upgrade invoice cannot be deleted (including via solo-admin account deletion) until the subscription is cancelled on Billing; see [Data and privacy](data-and-privacy.md).
- Waka normally pauses after 25 minutes per request. Choose **Approve** to continue or **Stop** to end the request. Model spending limits per request and per conversation are off by default. Your installation can change these settings. Approving does not add credits or authorize paid lookups. See [Approvals](approvals.md).

## Common misconceptions

- "Each member has their own credits." No. The whole team shares one balance.
- "Only chat messages cost credits." Most automations and paid AIsa calls do too.
- "Members can buy credits." Only admins can.
- "Waka can add credits for me." Ask an admin to add credits in Billing.
