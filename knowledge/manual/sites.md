---
id: sites
title: Sites with live data
summary: Ask for a site or a dashboard with live data from a connected account, choose the fields people see, share it, and learn when its data updates or stops.
category: workspace
visibility: public
status: shipped
coversTools: [publish_doc, read_doc, manage_doc]
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack]
ownerDoc: docs/architecture.md
---

## What it does

A site with live data is an [online Doc](online-docs.md) whose current version shows data from a connected account. Ask Setall for a site, a dashboard or a tracker, for example with orders from your shop or open deals from your CRM. The page updates its data while people look at it.

People who open a site need no account for that service. They see only the fields you approved, never the account itself or its sign-in.

To let people sign in and enter data that is kept, ask for a [site with sign-in](sites-with-sign-in.md) instead.

## Availability and prerequisites

You can publish sites wherever you can publish Docs. The data must come from a connected account, a [custom API](custom-integrations.md) or a [custom MCP server](custom-mcp-servers.md).

- In any verified internal chat, a site can use the team's accounts. In a direct chat it can also use your own. An account a teammate shared with you cannot be shown on a site.
- A new site with data from your own account starts with only you and the team admins. You can share it afterwards.
- External and guest rooms in Slack and automations cannot add or change live data. A scheduled automation can update the rest of the page.

## How to use it

- “Make a site with the latest orders from our shop.” “Build a dashboard with live data from our CRM.” Setall reads the account once and shows a card with the account, what it reads, the fields and who can open the page. Nothing is published until you approve. For spreadsheets, use one range with data in rows. In the first row, give each column you display or use to identify clients a unique, nonempty text heading without periods.
- “Update the data every 30 minutes.” The default is every hour. You can choose from 5 minutes to a day.
- “Make the chart bigger” changes only the page. “Add the customer's city” changes what people see, so Setall asks again.
- Find your site on the Docs page, where it is marked **Site**. The line under its title says when the data was last updated.
- To let more people open it, use **Share**. You see the fields and up to three rows of what they will see, then choose **Share live data**. In a direct chat, you can add named teammates. The card shows the fields first.
- Download it as PDF to keep the data from that moment.

## Limits and boundaries

- Sites with live data only read. They cannot submit forms or change anything in the connected service. Tools set to Ask or Off and paid lookups cannot be used.
- Data updates when someone opens the page or has it open, not in the background. Each update repeats the same request, so a period with fixed dates does not move forward. More visitors do not mean more requests to the service.
- If the service does not answer, the last data stays and the page says it is out of date. After seven days without an update, the data is deleted.
- The data disappears when the tool is set to Ask or Off, or the API or server is turned off. It comes back when that is undone. If the account is disconnected, someone else reconnects it, an admin enters new credentials for the API or server, or the person who approved the data leaves the team, ask Setall to set up the data again. Until then the page says that live data is unavailable.
- If you reconnect an account yourself, its sites keep updating. Sign in to the same outside account, or the sites show the data of the other one.
- Only the owner of a personal account can share a site that uses it with more people.
- Everyone who can open a site can get all approved fields, even those the page does not show. Leave out anything they should not have.
- A link on a site opens only after you confirm its full address. A downloaded PDF keeps its data after you stop sharing.
- Earlier versions show the page without data. Restoring one asks you to confirm its data and reads it again.
- A site can combine up to 10 lists of data, each with up to 40 fields. To see a site, use a current browser. Chrome, Edge and other Chromium browsers need version 152 or later.

## Common misconceptions

- “My customers need a login for our shop to see the site.” They need only access to the page.
- “A page that is already open keeps updating after I stop sharing.” No. The next update is refused and the page closes for that person.
- “A site with live data has its own web address.” It has the same kind of link as any Doc. A public site can also use your [own domain](online-docs.md).
- “A dashboard always has live data.” Only if you ask for it. Otherwise it shows the numbers from when it was published.
