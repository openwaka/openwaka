---
id: online-docs
title: Online Docs
summary: Publish reports, dashboards and sites, choose who can read them, refresh the same link on a schedule, download files, restore versions or delete a Doc.
category: workspace
visibility: public
status: shipped
coversTools: [publish_doc, list_docs, read_doc, export_doc_pdf, delete_doc, manage_doc]
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack]
ownerDoc: docs/architecture.md
---

## What it does

Waka shares a link to your Doc. Reports support a table of contents, tables, highlighted code, diagrams, charts, images and downloads. Dashboards support filters, tabs and clickable charts. A Doc with [live data](sites.md) or [sign-in](sites-with-sign-in.md) is called a site.

For long reports, research and analysis, Waka usually publishes a Doc with the data files attached unless you request a file. For team Docs, Waka also sends data files in chat if you have no web sign-in, or for scheduled reports outside web chat, if anyone on the team lacks it.

## Availability and prerequisites

Signed-in or linked members can publish Docs and export PDFs in web chat, Slack, WhatsApp, Telegram, iMessage and private or internal [Teams chats](channel-teams.md). Full members of a connected Slack workspace can join with Continue with Slack. From a team Doc link, it opens the right workspace.

New Docs default to **Team members**, even in a private chat. The creator or a team admin can change access in **Share**, or limit it in a direct chat with Waka.

- **Specific people** lets the creator, team admins and selected teammates open the Doc. Leave the list empty for just the creator and admins. Removed readers lose access at once. A blocked teammate can press **Request access**; the creator (or admins if they left) decides in chat or on **Activity**.
- **Team members** lets any signed-in team member open it.
- **Public link** lets anyone with the link read and download the latest version without signing in, including future updates. It works once you choose **Enable and copy**. Downloaded copies cannot be recalled.

On hosted OpenWaka, team links and Slack previews open on openwaka.com, public links on openwaka.ai without a session. Manage Docs and older versions from the Docs page on openwaka.com.

## How to use it

If **Custom domain** appears in **Share** for a public Doc, the creator or an admin can add a domain like status.example.com. Copy the DNS records to your domain provider and select **Check again** within two hours. The certificate is automatic. **Live** opens the latest version. Each team can connect 20 domains, each to one Doc. Restricting access pauses them. **Remove** keeps the public link. Manage domains only on the web.

- “Build a private client dashboard with a client filter. Refresh this same link every weekday morning.” Ask in a direct chat. Updates keep who can read it.
- “Share this new report only with the finance leads.” Give their names, or team email addresses if names match.
- “Only let Ana and Leo open the onboarding Doc.” Restrict a Doc or widen a private one to the team in direct chat; toggle a team Doc’s public link in direct chat or internal rooms. Review live data.
- “Find the onboarding Doc and add a security section.” Waka edits a draft and publishes a new version at the same link. Only the creator or an admin can do this. Updating a public Doc needs your approval.
- “Attach the CSV” or “Send the onboarding Doc as a PDF.” Name a Doc by title or link and optionally a version. Paste the link if titles match.
- In Docs, search titles, filter by sharing or creator and sort by date. Open a Doc to copy its link or see history. Use the link to interact. Downloads save HTML or PDF. Live data is PDF only. Sites with sign-in cannot be saved as files.
- Creators and admins can rename, restore or delete a Doc in chat or on its page. Restoring adds a version public readers see immediately. Deletion permanently removes all versions and the link. Only the requester can confirm in chat.

## Limits and boundaries

- Use direct chat to find, read, update or export restricted Docs. Shared chats and team automations cannot read them. Internal scheduled team automations can read team Docs, export PDFs and publish team-only Docs. They can update ones without an owner, or a member’s if the automation’s creator is still a member and owns it or is an admin. Event ones for the team or Slack channels only publish new team Docs. Automations cannot rename, restore, share or delete Docs, or update public ones.
- If Markdown takes over 10 seconds to render, Waka keeps the previous version. Simplify or split the report.
- Markdown and HTML allow 2 MB each. Interactive HTML embeds styles, scripts and data. It cannot load external resources or submit forms. Data changes only on update. PDFs show the initial view. Open downloaded HTML only from trusted sources.
- Markdown images can use HTTPS or up to 32 local static PNG, JPEG or WebP files (10 MB total, 20 million pixels each). Each version supports up to 16 attachments (10 MB total). Waka names the files it makes in the Doc's language. Updates keep attachments unless replaced or cleared.
- PDF exports arrive as files in messaging apps, cards in Teams and download links in web chat. Chat exports use the current team. To download another team's public Doc, open its link.
- In Slack, existing team Docs need a verified DM, internal room or enabled Slack Connect channel. PDF export in Slack Connect needs automatic replies. Request a rename, restore, deletion or a team Doc’s public link change in a verified DM or internal room outside reviews. In Teams, ask in a private chat or internal room.

## Common misconceptions

- In Slack Connect, guests can create Docs and read, edit or export their own in the same channel for 180 days. They can’t list Docs or open restricted ones. Public links are read-only. An unidentified task can only create. In preview mode or unverified Slack rooms, Waka DMs members new Doc links. Sign in to review. Approval shares them in the previewed thread and lets anyone with the link view them. If a Doc changes after the preview, Waka posts nothing and asks you privately for a new review. **Reject** deletes only unchanged drafts. Reviews expire after 24 hours, and Waka later removes their unchanged drafts.
- Renaming a Doc keeps its link.
- A Doc is not one of your team or private files. It lives on the Docs page.
