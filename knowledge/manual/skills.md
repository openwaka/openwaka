---
id: skills
title: Skills
summary: Skills are written procedures that teach Waka how to do one kind of work, from Office files and research reports to your team's own workflows.
category: capabilities
visibility: public
status: shipped
coversTools: []
coversSkills: [skill-creator, docx, pdf, pptx, xlsx, ad-library-spy, amazon-category-report, b2b-lead-finder, ai-visibility-check, competitor-site-intel, influencer-outreach, keyword-niche-research, social-trend-radar, demand-signal-finder, voice-of-customer-miner, account-tracker, cn-content-research]
coversChannels: [web, whatsapp, telegram, imessage, slack]
ownerDoc: docs/skills.md
---

## What it does

A skill gives Waka a procedure, sometimes with scripts and references. Waka loads matching skills first.

Built-in skills start on by default.

- Word documents: create, read and edit Word files and templates.
- [Brand kit](personalization-and-brand-kit.md) helps you set up reusable brand guidelines and assets from Team settings.
- PDF: read, merge, split, fill, watermark, create and OCR PDF files.
- PowerPoint: create, read and edit slide decks and templates.
- Excel: create, clean, fix and convert spreadsheets and CSV files.
- AI visibility check: ask ChatGPT, Gemini, Perplexity and Google AI Mode your buyers' questions and see whether your brand is recommended, in what order and from which sources, with an Excel answer grid and three fixes.
- Ad library teardown: audit competitors' active ads on Meta, TikTok and Google, with a document and Excel tracker.
- Amazon category report: research an Amazon category for product selection and deliver a report with CSV files.
- B2B lead finder: find distributors, dealers or target companies anywhere, or the founder or marketing lead at companies you name with a checked work email, and deliver an Excel prospect list.
- Competitor website comparison: compare up to three websites on visits, search traffic, links and keywords, with three next moves and an Excel workbook.
- Influencer outreach: find and vet creators on TikTok, Instagram or YouTube and deliver an Excel shortlist.
- Keyword and niche research: check a keyword's Google searches, click cost, difficulty, trend and top 10, then give a verdict with an Excel keyword and competitor sheet.
- Social trend radar: find the most-engaged posts about a topic on X, Reddit, YouTube, TikTok, Xiaohongshu or Douyin, or the latest posts from a list of X accounts, grouped into themes with next steps, and repeat it as a daily or weekly digest.
- Account tracker: watch a list of brand or creator accounts on Instagram, TikTok, YouTube, Xiaohongshu or Douyin, see what each posted, which posts got at least twice that account's usual engagement and how followers changed since the last run, with an Excel tracker, and repeat it as a weekly digest.
- Chinese social media research: search a topic on Xiaohongshu, WeChat official accounts, Zhihu, Weibo and Bilibili, read the comments under the top posts, and get the themes, the accounts behind them and an Excel workbook, weekly if you like.
- Demand and pain point radar: find buyer pains, requests, alternatives and prices on Reddit and X in Excel, once or weekly.
- Review miner: group feedback from stores, review sites and social media. See counts, priorities and links in Excel, once or on a schedule.
- [Ad account skills](ad-campaigns.md): weekly or monthly client reports and next-batch creative briefs from connected Meta/Google ad accounts or spreadsheets. Read-only.

## Availability and prerequisites

Research requires Waka's paid web data service. With email connected, the lead finder and influencer skills can draft outreach and send it after confirmation.

Anyone can browse and download ZIPs on Skills. Only admins can manage team skills or switch built-ins on or off there or [in chat](change-settings-in-chat.md). At the file limit, free a slot before turning a skill off.

## How to use it

Open a skill, including one you just imported. Under **Accounts for this skill**, choose **Connect** now or later. Only accounts you can use show as connected. Ask an admin for ad or social accounts. Unknown names have no link.

Admins see recent team skills and read counts under Skill usage. In web chat, /usage checks team credits. Waka may silently shorten long notes and active team skills overnight, using credits if billing is on.

Only you can see **Skills → My preferences** for your team. Ask Waka privately to forget a [personal memory](memory.md). Choose **Edit** to change profile notes in Profile → Personal context.

To choose a skill, start with its command, like "/xlsx clean up this sheet". In Slack, even in DMs, mention Waka first.

Admins can create, change, remove or install skills for everyone in chat (“Turn this into a team skill”) or import a ZIP, folder or public GitHub repository on Skills.

If your team has plugin previews, an admin can select a skill in the installation preview to read its instructions. Open **View the complete SKILL.md file** to see the original file. Closing the reader keeps your selection. Reading does not install or run the skill.

Teach Waka with a screen recording in web chat, a Slack DM or a channel thread mentioning Waka. Attach the video and say “Learn this and save it as a skill.” Review the draft in your private files, then ask Waka to [submit it](skill-submissions.md) for the team. Saying only that you do it weekly may suggest an automation instead. Hide passwords and private data before recording.

Admins customize built-ins by editing a renamed team copy. A same-name team skill overrides the built-in.

“Turn off our weekly-brief team skill.” An admin can ask for this in chat. If a built-in skill has the same name, specify which one.

## Limits and boundaries

- Members who are not admins cannot change team skills. They can [submit one](skill-submissions.md) for an admin to publish.
- Outside skills need an admin's preview and confirmation. Chat cards mark scripts, replacements, connections, personal data and removed invisible characters. Changed drafts or team skills need fresh approval. Cancel leaves team skills unchanged.
- The web preview lists every file. Open text as source, including instruction headers. Binary files and text beyond 2 MB show a notice. This is your review, not a safety certification.
- Import one skill at a time. Limits are 4 MB per ZIP, 100 files, 1 MB per file and 5 MB per skill.
- In `SKILL.md`, `allowed-tools` accepts space-separated names or an array of strings.
- Changes apply from Waka's next reply.
- A screen recording can be up to 100 MB. Waka may miss what you say, so write important spoken details in your message.

## Common misconceptions

- "Turning a skill off deletes it." Off only hides it from Waka; its files stay.
- "Editing a built-in skill changes it for everyone." Built-in skills cannot be edited; copy them first.
