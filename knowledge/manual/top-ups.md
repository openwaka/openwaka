---
id: top-ups
title: Top-ups and auto top-up
summary: How team admins buy extra credits with a card or Pix, set up auto top-up or a Pix top-up reminder with a spending limit, get low-credit warnings, and find invoices. What continues after a top-up.
category: billing
visibility: public
status: shipped
coversTools: []
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack]
ownerDoc: docs/billing.md
---

## What it does

Top-ups add credits to the team's balance between plan renewals. Top-up credits never expire, and Waka spends them after rolled-over and plan credits.

There are three ways to add credits, all on the Billing page:

- Top up: buy one credit pack now.
- Auto top-up (teams paying by card): choose a balance threshold, a pack and a spending limit per billing period. Waka buys one pack when spending takes the balance from above the threshold to or below it.
- Top-up reminder (teams paying with Pix): instead of charging automatically, Waka emails the admins a Pix code for the chosen pack.

## Availability and prerequisites

- Only team admins can buy credits or change these settings. Members can use Ask an admin for more on the Billing page, which emails the admins.
- Top-ups and auto top-up come with the Team plan and need it to be active and paid. On Free, the Billing page offers Upgrade to Team instead, and Waka pauses when the free credits run out.
- The Top up button appears only where the installation offers one-time top-ups.
- Packs and their prices are shown on the Billing page, in US dollars or, for teams in Brazil, Brazilian reais. The top-up window also shows roughly what 1,000 credits cost as a top-up and as part of a plan.

## How to use it

- Top up: choose Top up on the Credits card (it also appears in the out-of-credits banner), pick a pack, check the credits you will have after the top-up, and pay. A saved card is charged right away and the credits are added. If your bank asks for extra confirmation, or the team pays with Pix, you go to a Stripe payment page; with Pix you pay with a QR code or a Pix code in your bank app. Retrying the same purchase in the open dialog reuses its invoice. If the pack price changes, review the new price and confirm again.
- Auto top-up: under Auto top-up, turn it on and choose when credits fall below which threshold, which pack to buy, and the most to spend on auto top-ups per billing period. The page shows how much of that limit this period has used and when it resets.
- Top-up reminder: Pix teams set the same threshold and pack. Admins get the Pix code by email, and the credits arrive a few seconds after one of them pays it. Pix allows one automatic charge a month and the plan uses it, so to top up without anyone paying by hand, add a card for auto top-up. Adding a card pauses the Pix reminder. Review the period limit on Billing and enable automatic card top-ups to authorize charges.
- Invoices: admins see an Invoices list with each Team plan, plan change, top-up and auto top-up, the credits it added and whether it is paid, unpaid or void. Pay an unpaid invoice from the list, or download any invoice as a PDF.

## Limits and boundaries

- A chat request that stopped without credits continues by itself in the same conversation if the balance rises above US$0.50 within 24 hours (22 in WhatsApp). Waka says so first, keeps finished steps and still asks for approvals. To cancel, send `!stop` or a new request there, or delete your message in Slack. If Waka’s notice says to ask it to continue, do that instead, for example if a step was still running or outsiders can read the chat. Automations and goals never continue this way.
- The threshold must be lower than the credits in the pack. Saving changed settings also buys one pack or sends one Pix invoice if the balance is already at or below the threshold. Further spending while the balance stays low does not repeat the purchase or reminder.
- The billing-period limit must cover at least one pack. Card admins get an email at 80% of the limit. When the next pack would exceed the limit, they get a pause notice instead. Automatic purchases can resume in the next period or if an admin raises the limit.
- Waka emails admins when the team has used 70% and 90% of the credits it had after the last top-up or renewal, and when credits run out. Adding credits starts the count over. A charge that crosses several levels alerts at the highest. With an available auto top-up or reminder pack configured, admins get the usage alert only when credits run out.
- Waka also sends these usage and budget alerts to admins by Slack DM, even without email delivery. Waka selects up to five admins with verified email addresses, earliest members first. Your email must match an active full account in the team’s connected Slack workspace. Members and channels never get these alerts.
- The usage email and DM start with what Waka did since credits were last added: how many requests it handled and for how many people, docs it wrote and automations it ran. This part is left out when there is little to report. Then they show the credits left and about how long those last. They name no members or automations.
- In the DM, See usage opens the full breakdown of what used the credits. The other buttons open Billing to add credits or manage auto top-up. Receiving the DM costs no credits.
- If any selected admin misses the DM at 70%, 90% or when auto top-up pauses at its limit, the next reply to an admin in web chat or a direct message (WhatsApp, Telegram, iMessage or Slack) includes the balance and a Billing link once. Adding credits first cancels the warning.
- The largest pack is not offered for auto top-up; buy it with Top up.
- If a card charge needs extra confirmation, auto top-up turns off and the admins get the invoice by email to pay it.
- Top-ups do not change the plan. Ending the Team plan keeps top-up credits, but new top-ups need an active plan.
- Emails to admins need email to be set up on the installation and an admin with a verified address.

## Common misconceptions

- "Top-up credits expire like plan credits." No. Top-up credits never expire.
- "Auto top-up has no ceiling." It never spends more than the billing-period limit an admin set.
- "Members can top up." Only admins can. Members can ask an admin from the Billing page.
- "Waka can buy credits when asked in chat." No. Credits are bought on the Billing page.
