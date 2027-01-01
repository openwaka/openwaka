---
id: sharepoint
title: Work with SharePoint
summary: Connect a Microsoft work account so Setall can find and read SharePoint files, fill lists and Excel tables, and create sharing links. What asks for approval and what Setall cannot do.
category: integrations
visibility: public
status: shipped
coversTools: [integration_execute]
coversSkills: []
coversChannels: [web, whatsapp, telegram, imessage, slack, teams]
ownerDoc: docs/integrations.md
---

## What it does

With a connected SharePoint account, Setall can work in your organization’s sites, document libraries and lists:

- **Find.** Search for sites, open a site from its address and list the sites you follow. Search files by name or content, in one library or everywhere. The wide search also covers OneDrive files you can open.
- **Read.** Open files, or get Office documents as PDF. Read lists, and worksheets and tables in Excel workbooks stored in a library.
- **Add.** Save new files, create folders, add or change list items and add rows to an Excel table.
- **Overwrite.** Replace the content of a file or change cells in a workbook.
- **Share.** Create a link to view or edit a file or folder. It can work for your organization, only for people the item is already shared with, or for anyone who has it, if your organization allows public links.

## Availability and prerequisites

You need a Microsoft work or school account that can open SharePoint in Microsoft 365. Personal Microsoft accounts and SharePoint servers that your company runs itself do not work.

A Microsoft administrator may have to approve Setall once for your organization. After that, everyone there can connect. [Connect your tools](connect-your-tools.md) explains the approval link.

Creating lists needs an extra permission that is off by default. It has to be enabled in the app used for signing in, and you then reconnect.

## How to use it

1. In **Integrations**, search for SharePoint and choose Add account. Keep it for **Only me** unless others should use it.
2. Sign in with your work account and approve access.
3. Ask in chat. You can paste the address of a site or a link to a file or folder.
   - “Find the Q3 plan on the Marketing site and summarize it.”
   - “Which items in the Risks list are still open?”
   - “Set the March forecast in the budget workbook to 1,200.”
   - “Create a view-only link to this folder for our organization.”

By default, reading, saving new files, creating folders and lists, changing list items and adding table rows run directly. Replacing a file or changing cells runs when you asked for exactly that and it can be undone. Otherwise Setall asks. Creating a sharing link always asks. To change this, open the account’s **Tools** in Integrations. See [Approvals](approvals.md).

The approval card for a sharing link shows whether people can view or edit and who can use the link. Cards for sharing links and cell changes show the file as an ID, not a name. If you are unsure, ask Setall which file it is before you approve.

## Limits and boundaries

- Setall sees what the connected person can see, and no more. If you [share the account](connected-accounts.md) with teammates or the whole team, they reach the same sites and files through Setall, including ones they cannot open themselves.
- Setall cannot delete, move, copy or rename anything in SharePoint. It cannot change or remove permissions, or withdraw a sharing link. Do this in SharePoint.
- It cannot create sites or pages, change the columns of an existing list or restore an earlier version of a file.
- In Word and PowerPoint files, Setall cannot change a single passage in place. It can only replace the whole file.
- Saving to SharePoint suits small files, mainly text such as notes or CSV. For Office documents and larger files, ask Setall to send you the file and upload it yourself.
- A new file never replaces one with the same name. Setall stops or saves it under a new name. After a file is replaced, the earlier content can only be restored if the library keeps versions.
- Changes to an Excel workbook are saved at once. They fail while someone else has locked it.
- Setall cannot watch SharePoint for new or changed files. A [scheduled automation](scheduled-tasks.md) can check at set times. It cannot create sharing links, replace files or change cells without your approval or tools set to **Auto**. You can [approve in advance](automation-approvals.md) that it updates one named file or workbook, or creates a sharing link. In your private chat, a run can also ask you.

## Common misconceptions

- “With the administrator’s approval, Setall can open every site.” The approval lets people connect. Each account still opens only what its owner can.
- “Setall can tidy up old files.” It can list them, but you delete them in SharePoint.
- “The SharePoint account is the same as reading files in Teams.” [Teams](channel-teams.md) reads files shared in a chat with its own permission.
