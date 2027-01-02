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

Setall links to your **Site**, like a client portal. Open it from Docs. Only the site shows connected data. Setall gives each site an address automatically. Updates keep old links and data.

Setall uses the site’s language for sign-in and keeps your choice on updates. It follows the browser on request, when the language is unclear or unsupported, or when a restored version has no language set. English is the fallback.

For a read-only view of a connected account, ask for a [site with live data](sites.md).

## Availability and prerequisites

- Access depends on setup and [plan](credits-and-billing.md) (all teams or paid Team plans). Ask your operator about team limits. Hosting and the database use no credits beyond the chat turns.
- Ask in a direct chat with Setall or in a room only your team can read. Rooms with guests or other companies and automations cannot create or change these sites.
- The person who created the site and team admins can change, restore, share or delete it, and manage its clients and data in chat.

## How to use it

**Ask for a site.** “Build a portal for clients to approve deliveries and comment. Invite ana@studio-a.example for Studio A.” Describe who can see and enter what. Approve the title, clients and chat for messages on the card before publication.

**Sign in.** With site access and a verified Setall email, open the standard link in web chat to sign in. Republish older sites first. Each site and address has its own login. For a code, use your Setall email and check the site name in the subject. Clients use their invited email and need no Setall account.

**Who sees what.** Teammates who can open the site see and change all of its data. A client sees and changes only the data of their own account, usually their company. Several people can share one account.

**Upload files.** Ask Setall for an upload button. The limit is 20 MB, on the live site only. Clients can download files from their account, teammates with access all files. Teammates can delete files if you ask. One site can use a fifth of team storage.

**Add or remove a client.** “Give leo@studio-b.example access for Studio B.” “Remove Ana.” Setall asks for your approval. A removed person loses access at once, even while signed in. If an email is not on the client list, Setall tells you.

**Choose teammates.** Use **Share** on the Docs page to open the site to the whole team or specific people. People who leave the team lose access.

**Show live data.** Name the connected account and fields, like last week’s ad spend per client. Setall tests the read and shows the account, fields and client filters on the approval card. Clients see their own rows, teammates see all. Failed refreshes show the last update. Disconnected accounts show that updates stopped. For spreadsheets use one range with rows of data and unique, nonempty text headings without periods for displayed fields and client IDs.

**Connect your own domain.** Use **Custom domain** in **Share** on the web, or ask Setall in chat. Copy the DNS records to your provider and select **Check again** within two hours. Certificate and sign-in are automatic. Removing a domain keeps the site’s own address. Each team has up to 20 custom domains across Docs and sites.

**Preview a change.** “Add a due date.” Only the creator and team admins see the preview at a separate address with its own database. Everyone else keeps using the live site. Publish or discard the preview in Docs or chat, or ask to publish directly. To rename the site, check both names on the update card. The name changes on publication.

**Use the data in chat.** “Which clients have not approved their delivery?” Setall looks it up. It asks before changing any data.

**Match your brand.** “Use our green.” Sites start in Setall’s own clean look and follow your [brand kit](personalization-and-brand-kit.md) if you have one.

**Get messages.** Ask for alerts in the original chat, for example when a client approves a delivery. Delete the automation to stop alerts. The site keeps working.

**Wait for a form.** “Count new orders as they arrive and check again at noon.” Site creators and team admins can use a [goal](slack-goals.md) with a private chat and result to check all clients’ rows for missed submissions. Shared goals can finish on the alert alone but cannot read rows. Older sites still send alerts. Update and republish them to add form and record IDs only for one-time events like new submissions. Omit both for repeatable changes so each approval sends an alert. If an ID is missing or invalid, chat still gets the alert. A goal watching that form waits for its next scheduled check.

**Restore an earlier version.** Open the site from the Docs page, choose one under **Version history**, then **Restore this version**. You can also ask Setall. Only the site goes back. Stored data stays. This takes up to two minutes.

**Delete it.** Deleting removes the site, all its versions, data and files. This is permanent.

## Limits and boundaries

- Everyone signs in, including on a custom domain. These sites have no public link.
- They cannot be downloaded as PDF or HTML.
- Live data from connected accounts is read-only inside the site; visitors cannot edit the connected account from the portal.
- A new preview replaces the previous one, and publishing or restoring a live version clears it. If publishing fails, the version before it stays live.
- Earlier versions cannot be opened. The address always runs the latest one.
- A teammate without a confirmed email address in Setall cannot sign in.

## Common misconceptions

- “Clients need a Setall account.” No. They only need the email you gave Setall.
- “Restoring an old version brings back old data.” No. Data that was changed or removed stays that way.
- “A change to the site deletes what people entered.” No. Only deleting the site does.
- “I add clients under Share.” Share is for teammates. Ask Setall in chat to add or remove a client.
