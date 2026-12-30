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

Setall sends a link to your **Site**, such as a client portal. Open it from Docs to see connected data. Only the site shows it. Each site has its own address. Old links still work and updates keep your data.

Setall uses the site’s language for sign-in and keeps your choice on updates. It follows the browser on request, when the language is unclear or unsupported, or when a restored version has no language set. English is the fallback.

For a read-only view of a connected account, ask for a [site with live data](sites.md).

## Availability and prerequisites

- Availability depends on your installation and [plan](credits-and-billing.md) (all teams or paid Team plans). Ask your operator about team limits. Hosting and the database use no credits beyond the chat turns.
- Ask in a direct chat with Setall or in a room only your team can read. Rooms with guests or other companies and automations cannot create or change these sites.
- The person who created the site and team admins can change, restore, share or delete it, and manage its clients and data in chat.

## How to use it

**Ask for a site.** “Build a site where clients see their projects, approve each delivery and leave comments. Studio A is ana@studio-a.example.” Say who will use it and what they should see and enter. Setall shows a card with the title, the clients and the chat that gets messages. Nothing is published until you approve.

**Sign in.** If you're signed in to Setall with a verified email and have access, open the site's standard link in web chat to go straight in. Each site and address keeps its own sign-in. Publish older sites again first. If asked for a code, use your Setall email. When Setall sends the code, the subject names the site. Clients enter the code sent to their invited email and need no Setall account.

**Who sees what.** Teammates who can open the site see and change all of its data. A client sees and changes only the data of their own account, usually their company. Several people can share one account.

**Upload files.** Ask Setall for an upload button. The limit is 20 MB, on the live site only. Clients can download files from their account, teammates with access all files. Teammates can delete files if you ask. One site can use a fifth of team storage.

**Add or remove a client.** “Give leo@studio-b.example access for Studio B.” “Remove Ana.” Setall asks for your approval. A removed person loses access at once, even while signed in. If an email is not on the client list, Setall tells you.

**Choose teammates.** Use **Share** on the Docs page to open the site to the whole team or specific people. People who leave the team lose access.

**Show live data from a connected account.** Name the account and fields, e.g. “Show each client last week’s ad spend.” Setall checks the read once and lists the account, fields and client scoping on the approval card. Clients see only rows matching their own account; team members see all rows. If a refresh fails, the page shows when the data was last updated. If the account is disconnected, it says updates have stopped. For spreadsheets, use one range with data in rows. In the first row, give each column you display or use to identify clients a unique, nonempty text heading without periods.

**Connect your own domain.** Use **Custom domain** in **Share** on the web, or ask Setall in chat. Copy the DNS records to your provider and select **Check again** within two hours. Certificate and sign-in are automatic. Removing a domain keeps the site’s own address. Each team has up to 20 custom domains across Docs and sites.

**Change it (with preview).** “Add a due date to each delivery.” Setall previews changes at a separate address with a separate database. Only the site's creator and team admins can open the preview; clients and other teammates keep seeing the live version and real data is untouched. When ready, publish the preview live or discard it from the Docs page or in chat. You can also ask Setall to publish an update straight to live. Ask to rename the site with an update. Check both names on the approval card. A preview name goes live only when published.

**Use the data in chat.** “Which clients have not approved their delivery?” Setall looks it up. It asks before changing any data.

**Match your brand.** “Use our green.” Sites start in Setall’s own clean look and follow your [brand kit](personalization-and-brand-kit.md) if you have one.

**Get messages.** The site can write to the chat where you asked for it, for example when a client approves a delivery. Tell Setall what you want to hear about. To stop the messages, delete its automation. The site keeps working.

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
