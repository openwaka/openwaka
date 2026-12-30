---
id: sites-with-sign-in
title: Sites with sign-in
summary: Ask for a site where your team or clients sign in by email and enter data that is kept. Learn who sees what, and how to add or remove a client, change, restore or delete the site.
category: workspace
visibility: public
status: shipped
coversTools: [publish_site, site_preview, site_data, site_domain, read_doc, manage_doc, delete_doc]
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack]
ownerDoc: docs/architecture.md
---

## What it does

Waka can build a site where people sign in and enter data, for example a client portal, a request form for the office or a list of orders that suppliers keep up to date. Waka builds and publishes the site and replies with a link. What people enter is stored, and it stays when you change the site later.

The site is on the Docs page, marked **Site**, and runs at its own web address.

To show figures from a connected account without letting people enter anything, ask for a [site with live data](sites.md).

## Availability and prerequisites

- Sites with sign-in are available automatically for eligible teams (all teams or paid Team plans, depending on the deployment). If Waka says it cannot build one, check your plan in [Billing](credits-and-billing.md) or ask the person who runs your installation. Hosting and the site database are included without extra credit charges beyond the chat turns that build or update the site; operators may set a per-team site limit.
- Ask in a direct chat with Waka or in a room only your team can read. Rooms with guests or other companies and automations cannot create or change these sites.
- The person who created the site and team admins can change, restore, share or delete it, and manage its clients and data in chat.

## How to use it

**Ask for a site.** “Build a site where clients see their projects, approve each delivery and leave comments. Studio A is ana@studio-a.example.” Say who will use it and what they should see and enter. Waka shows a card with the title, the clients and the chat that gets messages. Nothing is published until you approve.

**Sign in.** Open the address, enter your email and type the code you receive. There is no password. Teammates use the email of their Waka account. Clients use the email you gave Waka and need no Waka account.

**Who sees what.** Teammates who can open the site see and change all of its data. A client sees and changes only the data of their own account, usually their company. Several people can belong to one account.

**Add or remove a client.** “Give leo@studio-b.example access for Studio B.” “Remove Ana from the client portal.” Waka asks for your approval. A removed person loses access at once, even while signed in. If an email is not on the client list, Waka tells you.

**Choose teammates.** Use **Share** on the Docs page to open the site to the whole team or to specific people. Someone who leaves the team loses access.

**Show live data from a connected account.** Name the account and fields, e.g. “Show each client last week’s ad spend beside the approval form.” Waka checks the read once and lists the account, fields and client scoping on the approval card. Clients see only rows matching their own account; team members see all rows. If a refresh fails, the page shows when the data was last updated; if the account is disconnected, the page shows that updates have stopped without erroring. For spreadsheets, use one range with data in rows. In the first row, give each column you display or use to identify clients a unique, nonempty text heading without periods.

**Connect your own domain.** Use **Custom domain** in **Share** on the web, or ask Waka in chat (“Connect portal.example.com to the client portal”). Copy the DNS records to your domain provider and select **Check again** within two hours. The certificate and sign-in support are automatic. Removing a domain keeps the site’s own address. Each team shares a limit of 20 custom domains across Docs and sites.

**Change it (with preview).** “Add a due date to each delivery.” Waka previews changes at a separate address with a separate database. Only the site's creator and team admins can open the preview; clients and other teammates keep seeing the live version and real data is untouched. When ready, publish the preview live or discard it from the Docs page or in chat. You can also ask Waka to publish an update straight to live. Ask to rename the site with an update. Check both names on the approval card. A preview name goes live only when published.

**Use the data in chat.** “Which clients have not approved their delivery?” Waka looks it up. It asks for your approval before it changes any data.

**Match your brand.** “Use our green.” Sites start in Waka’s own clean look and follow your [brand kit](personalization-and-brand-kit.md) if you have one.

**Get messages.** The site can write to the chat where you asked for it, for example when a client approves a delivery. Tell Waka what you want to hear about. To stop the messages, delete its automation. The site keeps working.

**Restore an earlier version.** Open the site from the Docs page, choose one under **Version history**, then **Restore this version**. You can also ask Waka. Only the site itself goes back. Stored data stays as it is. This takes up to two minutes.

**Delete it.** Deleting removes the site, all its versions and all data people entered. This is permanent.

## Limits and boundaries

- Everyone signs in, including on a custom domain. These sites have no public link.
- They cannot be downloaded as PDF or HTML.
- Live data from connected accounts is read-only inside the site; visitors cannot edit the connected account from the portal.
- Only one preview exists per site at a time. A new preview replaces the previous one, and publishing or restoring a live version clears any pending preview. If publishing fails, the version before it stays live.
- Earlier versions cannot be opened. The address always runs the latest one.
- A teammate without a confirmed email address in Waka cannot sign in.

## Common misconceptions

- “Clients need a Waka account.” No. They only need the email you gave Waka.
- “Restoring an old version brings back old data.” No. Data that was changed or removed stays that way.
- “A change to the site deletes what people entered.” No. Only deleting the site does.
- “I add clients under Share.” Share is for teammates. Ask Waka in chat to add or remove a client.
