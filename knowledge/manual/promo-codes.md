---
id: promo-codes
title: Promo codes
summary: How team admins use a promo code when starting Team or on the Billing page, what a discount changes, and why a code can be refused.
category: billing
visibility: public
status: shipped
coversTools: []
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack]
ownerDoc: docs/billing.md
---

## What it does

A promo code lowers the price of the team's Team plan. The discount can apply once, for some months or for as long as the plan lasts, depending on the code. It changes the price only: the plan's monthly credits stay the same.

## Availability and prerequisites

- Promo codes need billing and online payments (Stripe) set up on the installation. On the hosted service at openwaka.com they are available.
- Only team admins can enter a code. Members don't see the field.
- Codes come from whoever runs the installation. Waka checks each code with Stripe.
- On the Billing page, the team needs an active Team plan with no discount yet.

## How to use it

- When starting Team: choose the plan size on Billing and continue to Stripe's payment page, which has a field for a promo code.
- On a team already on Team: on the Billing page, choose Add promo code on the plan card, type the code and choose Apply. Letter case doesn't matter. The discount applies from the next invoice; nothing is charged or refunded now.
- Once a code is applied, the plan card shows the code, the amount off and how long the discount lasts, for example until a date or on the next invoice only.

## Limits and boundaries

- A plan has one discount at a time. A code can't replace a discount the plan already has.
- A code can't be added on Billing while a plan change or a cancellation is pending.
- A code may be limited to first purchases, some plan sizes, a minimum price, a currency, an end date, a number of uses or one team. Billing says when a code is not valid or does not apply to the plan. Codes for first purchases work only on Stripe's payment page when starting Team.
- Each team can try 10 codes an hour.
- When the team moves to a smaller plan, the discount may not carry over to it.

## Common misconceptions

- "A promo code adds credits." No. It lowers the price of the plan; the monthly credits stay the same.
- "Members can enter a promo code." Only admins can.
- "A code added on Billing lowers this month's payment." No. It applies from the next invoice.
