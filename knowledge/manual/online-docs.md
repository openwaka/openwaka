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

Waka publishes a Doc and replies with a link. Reports can include a table of contents, tables, highlighted code, Mermaid diagrams, charts, images and downloadable files. Interactive dashboards can have filters, tabs and charts that respond to clicks. A Doc with live data from a connected account is a [site](sites.md).

For long reports, research and analysis, Waka usually publishes a Doc with the data files attached unless you request a file. For team Docs, Waka also sends data files in chat if you have no web sign-in. For scheduled reports outside web chat, this applies if anyone on the team lacks web sign-in.

## Availability and prerequisites

Signed-in or linked members can publish Docs and export PDFs in web chat, Slack, WhatsApp, Telegram and iMessage. Microsoft Teams chats and tasks cannot use online Docs. Full members of a connected Slack workspace can join with Continue with Slack.

New Docs default to **Team members**, even in a private chat. The creator or a team admin can change access in **Share**.

- **Specific people** lets the creator, team admins and selected teammates open the Doc. Leave the list empty for just the creator and admins. Removing a reader blocks new visits at once.
- **Team members** lets any signed-in team member open it.
- **Public link** lets anyone with the link read and download the latest version without signing in, including future updates. Confirm before enabling or disabling public access. Copies already downloaded cannot be recalled.

On hosted OpenWaka, team links and Slack previews open on openwaka.com. Public links open on openwaka.ai without a session. Manage Docs and browse older versions from the Docs page on openwaka.com.

## How to use it

If **Custom domain** appears in **Share** for a public Doc, the creator or an admin can add a hostname like status.example.com. Copy the DNS records to your domain provider and select **Check again** within two hours or add it again. The certificate is automatic. **Live** opens the latest version. Each team can connect 20 domains, each to one Doc. Restricting access pauses all its domains until public again. **Remove** disconnects one domain and keeps the public link. Manage domains only on the web.

- “Build a private client dashboard with a client filter. Refresh this same link every weekday morning.” Ask in a direct chat. A personal task can update your Doc without changing who can read it. Approve the schedule when asked.
- “Share this new report only with the finance leads.” Give their names or team email addresses. If names match more than one person, use email.
- “Find the onboarding Doc and add a security section.” Waka edits a draft and publishes a new version at the same link. Only the creator or a team admin can do this. Updating a public Doc requires your approval.
- “Attach the CSV” or “Send the onboarding Doc as a PDF.” Name a Doc by title or link and optionally a version. If several titles match, paste the link.
- On the Docs page, search by title, filter by sharing or creator and sort by creation or update date. Open an accessible Doc to copy its link, download HTML or PDF, or browse history.
- “Rename the onboarding Doc”, “bring back version 3” or “delete it.” Creators and admins can ask in chat or use the Doc’s page. Restoring adds a new version and keeps history. Public readers see it immediately. Deleting permanently removes every version and disables the link. In chat, check the title and any public link warning. Only the requester can confirm.

## Limits and boundaries

- Use direct chat to find, read, update or export restricted Docs. Shared chats and team tasks cannot access them. Internal team tasks can read team Docs, export PDFs and publish team-only Docs. They can update team-only Docs without an owner, or a member’s team-only Doc if the task creator is still a member and owns it or is an admin. Scheduled tasks cannot rename, restore or delete Docs, or update public Docs.
- Markdown and self-contained HTML each allow up to 2 MB of source. Interactive HTML runs in an isolated frame with embedded styles, scripts and data. It cannot load external resources or submit forms. Its data stays as published until a task or an update changes it. PDF exports capture the initial view. Open downloaded HTML only if you trust its source.
- Markdown images can use HTTPS or up to 32 local static PNG, JPEG or WebP files (10 MB total, 20 million pixels each). Each version supports up to 16 attachments (10 MB total). Updates keep attachments unless replaced or cleared. Unchanged content creates no duplicate version.
- PDF exports arrive as files in messaging apps and download links in web chat. Chat exports use the current team. To download another team's public Doc, open its reader link.
- In Slack, existing team Docs require a verified DM, internal room or enabled Slack Connect channel. PDF export in Slack Connect requires automatic replies. Request a rename, restore or deletion in a verified DM or internal channel outside pending reviews.

## Common misconceptions

- Enabled Slack Connect channels can read team Docs. Authorized external participants can publish team Docs and revise Docs without a member creator. They receive no console access. In preview mode and in guest or unverified Slack rooms, Waka sends new Doc links by DM. Sign in with your team account to preview them. Approving the Slack review makes the Docs public to anyone with the link and shares them in the thread shown in the preview. Asking for a separate channel post does not publish a team-only Doc. If a Doc changes after the preview, Waka posts nothing and asks you privately for a fresh review. **Reject** deletes only unchanged drafts. When a review expires after 24 hours, Waka removes unchanged drafts on the next review or button press. Elsewhere, use the web app to make Docs public.
- Renaming a Doc does not change its link.
- A Doc is not a file in your team or private files. It lives on the Docs page.
