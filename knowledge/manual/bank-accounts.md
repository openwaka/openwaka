---
id: bank-accounts
title: Connect US bank accounts
summary: Connect a US bank so Setall can tell you balances and look up transactions. It only reads and cannot move money. Who can use a bank, what happens to the data, and how to disconnect.
category: integrations
visibility: public
status: beta
coversTools: [integration_execute]
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack, teams]
ownerDoc: docs/integrations.md
---

## What it does

With a connected US bank, Setall can:

- **List accounts.** Name, type, currency and the last digits of each account you picked.
- **Read balances.** The current balance and, where the bank gives it, the available amount. For a credit card or loan, it shows what is owed.
- **Read transactions.** Date, name, amount, whether money came in or went out, a category, and whether the payment is still pending.

Setall only reads. It cannot send money, pay a bill or change anything at your bank.

## Availability and prerequisites

This is in beta and offered to selected teams. If **Integrations** does not show Plaid, your team does not have it yet.

You need online banking at a bank in the United States. The connection runs through Plaid, a service many finance apps use. You sign in on Plaid’s page or your bank’s page, so Setall never sees your bank login.

## How to use it

1. In **Integrations**, open Plaid and choose Add account, or ask in chat: “Connect my bank.”
2. Give it a name. Keep it for **Only me** unless the whole team should use it.
3. Read what Setall can see, continue to Plaid, sign in to your bank and pick the accounts. Plaid’s page is in English.
4. Ask in chat:
   - “What is the balance of our checking account?”
   - “What did we spend on software in November?”
   - “Which payments are still pending?”

Reading runs without asking. To be asked every time or to turn a tool off, open the account’s **Tools** in Integrations.

If the bank wants you to sign in again, Setall sends you a link. Your settings stay as they are.

To stop, open the account in **Integrations** and choose Disconnect. This also ends the connection at Plaid. It ends as well when the person who owns a private account leaves the team, or when the team is deleted.

## Limits and boundaries

- **Who can use it.** A new bank is private unless you choose the team. If you [share it](connected-accounts.md), those people can ask about every account you picked, including its transactions. If you ask in a group or channel, everyone there can read the answer.
- **Where the data goes.** When someone asks, the balances and transactions needed for the answer go to the AI model provider and stay in that conversation. Setall keeps no other copy of them. See [Data and privacy](data-and-privacy.md).
- Setall never gets full account or routing numbers.
- Transactions go back two years at most. Some banks give less. Right after connecting, they can take a few minutes to appear.
- Balances can be read only a few times an hour for each bank. If the limit is reached, try again later.
- A pending payment can still change or disappear.
- Setall does not watch your bank. A [scheduled automation](scheduled-tasks.md) can check at set times.
- Bank data cannot be shown as live data in a Doc or Site.

## Common misconceptions

- “Setall could move money by mistake.” It has no way to do that. The connection does not include payments or transfers.
- “My admins can see my bank.” A private account is visible only to the person who connected it.
- “It works with any bank.” Only US banks that Plaid supports can be connected.
- “This replaces accounting software.” Setall answers questions about what the bank shows. It does not keep books.
