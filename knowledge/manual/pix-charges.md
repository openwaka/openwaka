---
id: pix-charges
title: Pix charges with Asaas
summary: Connect your company's Asaas account, create a Pix charge from chat, check whether it is paid and cancel it. What needs approval and what Setall cannot do.
category: integrations
visibility: public
status: beta
coversTools: [integration_search, integration_describe, integration_execute, integration_connect]
coversSkills: []
coversChannels: [web, slack, whatsapp, telegram, imessage]
ownerDoc: docs/integrations.md
---

## What it does

Setall creates Pix charges in your company's own Asaas account in Brazil. You get a QR code image and a copy-and-paste code to send to your customer. You can also ask whether a charge is paid, list recent charges and cancel one that is not paid yet. The money goes straight to your Asaas account. Setall never holds it.

## Availability and prerequisites

This is a limited trial. If you do not see Asaas in Integrations, your installation does not offer it to your team yet.

- Your company needs its own approved Asaas account with a registered Pix key.
- A team admin connects it once. Everyone in the team can then use it in web chat, WhatsApp, Telegram, iMessage and internal Slack chats. It is not available by email, in Microsoft Teams or in Slack channels with people from outside.
- Asaas requires each payer's name and CPF or CNPJ.

## How to use it

1. An admin creates an API key in Asaas for Setall alone, with withdrawals through the API off. If Asaas lists permissions, the key needs to read and change customers and payments and read account information, without transfers, bill payments, Pix transactions or mobile phone recharges.
2. The admin opens **Integrations → Asaas → Connect Asaas**, chooses the environment and enters the key. Never paste a key in chat.
3. Ask in chat, for example “Charge Maria R$ 350 by Pix for order 1042, due Friday.” Give the CPF or CNPJ if she is a new payer.
4. Check the card and approve it. It shows the receiving account, payer, amount, due date and purpose. Setall then gives you the QR code and the copy-and-paste code.
5. Later, ask “Did Maria pay order 1042?” or “Cancel the charge for order 1042.”

## Limits and boundaries

- One charge can be at most R$ 5,000. An admin can raise or lower this maximum on the Asaas page, which always shows the one that applies. Setall refuses a larger charge and names the maximum.
- Adding a payer, creating a charge and cancelling a charge always need your approval. You cannot set them to run automatically, and automations can only look things up.
- Asking again for the same payer, amount, due date and order number returns the first charge. For a second one, give another order number.
- If Asaas has no usable Pix key for your account, it can create the charge but not its code. Setall tells you so. Register a Pix key in Asaas, then ask Setall for the code of the same charge.
- If Asaas does not answer, Setall says that the result is unknown and does not send the charge again. Ask it to check a few minutes later.
- Everyone on the team who can use Asaas in chat can see payers' names and charges. Setall shows only the last digits of a CPF or CNPJ.
- Setall does not tell you by itself when a payment arrives. Ask it to check.
- Setall cannot refund a payment, send or withdraw money, create card or boleto charges, split payments into installments or set up Pix Automático. Use Asaas for these.
- Disconnecting deletes the key from Setall. Charges you already created stay in Asaas and can still be paid. Delete the key in Asaas as well.

## Common misconceptions

A screenshot or a receipt is not proof of payment. Setall says that a charge is paid only when Asaas reports that the money was received. A payment that Asaas still holds for a check does not count yet. Cancelling a charge does not return money. It only stops an unpaid code from being paid.
