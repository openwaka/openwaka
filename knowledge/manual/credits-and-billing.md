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

The team shares prepaid credits across chat apps. Model replies, tool steps, WhatsApp voice transcription, suggested messages, paid AIsa calls (data, images, video and [social posts](social-media.md) at cost), automations, [agent previews](event-triggers.md), [proactive checks](proactive-updates.md) and checks of [new Slack posts](channel-slack.md) use credits. [Script](event-triggers.md) runs and previews are free. Longer chats and larger files cost more.

Each account can claim starter credits once (Gmail dot and `+` aliases count as one account). Known alias, forwarding and disposable email domains are excluded. Up to two new teams per IP address can qualify in 24 hours. At a company or school email domain, only the first person to claim gets them. Colleagues can still join that team. Public mail such as Gmail or Outlook has no domain limit. Operators may also set a site-wide hourly cap that pauses new starter grants during bursts. You can still create a team. A team excluded by these checks stays ineligible, but your account keeps its chance to claim later.

Starter credits never expire. Self-hosted deployments unlock up to US$25 by default, in any order (on hosted openwaka.com, check Pricing or team Billing for the current offer):

- US$2.50 at sign-up.
- US$10 for Slack or Microsoft Teams (where available), once for both.
- US$2.50 when a member links WhatsApp, Telegram or iMessage.
- US$10 when two members have verified emails or the team subscribes. Chat-only accounts without a real email do not count.

Disconnecting an app or losing a member leaves earned credits intact. Each workspace, Teams organization or chat account counts once across teams. Setup shows all steps, Billing the remaining ones. Operators can change or disable rewards. Deleting a team or account never renews a claim.

## Availability and prerequisites

Where offered, [early access](early-access.md) grants US$200 after approval, account activation and the first eligible team creation. It replaces every starter stage for that team and later starter offers for its creator, not colleagues. Older accounts keep access without this offer.

Billing is on at openwaka.com. With billing off, usage is unmetered and Billing is hidden. Outside services may still charge. Plans, top-ups and invoices require Stripe. Without it, the operator adds credits.

Free teams use Claude Sonnet 5.6. Upgrading to Team unlocks [model choice](model-selection.md), including `!fast` and `!deep`.

Hosting for [sites with sign-in](sites-with-sign-in.md) (the site and its database) is covered by the operator and does not deduct credits—only the chat turns that build, update or query a site spend credits. Depending on the deployment, sites with sign-in may be open to all teams or to Team plans, and may have a per-team site limit.

## How to use it

- The account menu shows the balance. **Settings → Billing** shows credit types, expiry, the plan, renewal and an estimate based on the last 7 days. Admins manage plans, purchases, auto top-ups and invoices.
- **Usage** shows credits, runs and active days for 7, 30 or 90 days or this cycle (30 days without one). Overview groups by channel and model, Activity lists chats and automations, and Automations lists each one that spent credits. Admins see team totals and spend by member. Members see only their usage. Others’ private chat and automation names stay hidden. Older charges may lack a model or automation name.
- **Profile → Usage** includes your hours and models for this team.
- Ask Waka about balance, plan or usage in verified internal chats. The same permissions apply. Shared chats hide private automation names. Slack Connect, guest chats and automations cannot run these checks.
- Home and Pricing only preselect a monthly amount if available. Admins confirm plans in USD (BRL in Brazil). Email offers apply after sign-in. Enter codes on Pricing or in Billing. Check the team, first month and renewal before paying. Codes apply to new subscriptions only, some once per team across admins and resubscriptions.
- Team trials share the smallest allowance without a card or auto-renewal. Upgrading preserves the original expiry.
- Plan credits roll over for one month. Credits expiring soonest go first, then top-ups, then free credits.
- Larger plans start immediately, prorated. Smaller ones start at renewal. Manage cards or cancel in Stripe. Cancellation ends plan and rollover credits at cycle end. Top-ups stay.
- Choose **Ask an admin for more** or [ask in chat](change-settings-in-chat.md) and confirm. With email configured, Waka emails verified admins once per member per 10 minutes. See [Top-ups and Slack alerts](top-ups.md).

## Limits and boundaries

- At zero, Waka pauses even balance checks. Work stops at the next step. Admins see a Billing link (except in Teams), members see whom to ask. Chats [resume automatically](top-ups.md) after funding if the notice says so. **Stopped requests** lists yours and counts colleagues’. Scheduled runs are skipped permanently and the creator is notified. Resume paused event automations manually.
- At US$0.50 or less without automatic card top-up, one request runs at a time. Unfinished jobs such as videos, and scheduled posts, reserve credits.
- An unpaid renewal grants 10% of monthly credits (up to US$25) for up to 7 days. Billing shows the deadline. Payment restores the remainder and full validity. Otherwise unused temporary credits expire. Partial refunds or disputes cap remaining credits at the unaffected share. Full refunds or disputes, voids and uncollectible invoices remove them.
- A pending or active Stripe subscription or unpaid Pix upgrade invoice blocks team deletion, even through solo admin deletion. Cancel in Billing first. See [Data and privacy](data-and-privacy.md).
- Waka normally pauses at 25 minutes. Choose **Approve** to continue or **Stop**. Model spending limits per request and conversation are off by default. Operators can change these settings. [Approval](approvals.md) adds no credits or permission for paid lookups.

## Common misconceptions

Only admins can buy credits. Members can request them, and Waka can notify admins. Everyone spends from the same balance.
