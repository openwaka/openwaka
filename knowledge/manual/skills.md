---
id: skills
title: Skills
summary: Skills are written procedures that teach Setall how to do one kind of work, from Office files and research reports to your team's own workflows.
category: capabilities
visibility: public
status: shipped
coversTools: []
coversSkills: [skill-creator, docx, pdf, pptx, xlsx, ad-library-spy, amazon-category-report, b2b-lead-finder, ai-visibility-check, competitor-site-intel, influencer-outreach, keyword-niche-research, social-trend-radar, demand-signal-finder, voice-of-customer-miner, account-tracker, cn-content-research]
coversChannels: [web, whatsapp, telegram, imessage, slack]
ownerDoc: docs/skills.md
---

## What it does

Setall first loads matching skills: procedures that may include scripts and references.

Built-in skills start enabled.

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

Research requires Setall's paid web data service. With email connected, the lead finder and influencer skills can draft outreach and send it after confirmation.

Browse and download ZIPs in Skills. Only admins manage team skills or toggle built-ins here or [in chat](change-settings-in-chat.md). Turning a skill off needs a free file slot.

## How to use it

Choose **Accounts for this skill → Connect** after import or later. Only usable accounts show as connected. Ask admins for ad or social accounts. Unknown names have no link.

In plugin preview, filter by source or file path. Plugin skills open their plugin. Find drafts in **Your submissions**. Admins teach or upload via **Add skill**. Admins see recent reads here or, outside preview, in Skill usage.

In web chat /usage shows team credits. Setall may silently shorten long notes and active team skills overnight, using credits if billing is on.

**Skills → My preferences** is private. Ask Setall privately to forget a [memory](memory.md). **Edit** opens Profile → Personal context.

Try “/xlsx clean up this sheet”. In Slack, even in DMs, mention Setall first.

Admins manage team skills only in verified internal chats. Automated tasks cannot edit them. Import ZIPs, folders or public GitHub repos in Skills.

Admins can preview SKILL.md. Sign in after installing or later on the plugin page. Plugin details list each app once per account type (social or ad). Examples open unsent drafts.

Teach Setall with a screen recording in web chat, a Slack DM or a channel thread mentioning Setall. Attach the video and say “Learn this and save it as a skill.” Review the draft in your private files, then ask Setall to [submit it](skill-submissions.md) for the team. Saying only that you do it weekly may suggest an automation instead. Hide passwords and private data before recording.

Admins edit renamed copies of built-ins. A same-name team skill overrides the built-in.

Admins can ask “Turn off our weekly-brief team skill.” Specify team or built-in for duplicates.

## Limits and boundaries

- Only admins change team skills. Others can [submit one](skill-submissions.md) for publication.
- Admins review and confirm outside skills. Chat cards flag scripts, replacements, connections, personal data and removed invisible characters. Draft or skill edits require fresh approval. Cancel changes nothing.
- Web previews list all files. Read source with headers. Binary files and text beyond 2 MB show a notice. Review does not certify safety.
- Preview a standalone skill and choose **Add to Skills**. Confirm replacements.
- Import one skill at a time. Limits are 4 MB per ZIP, 100 files, 1 MB each and 5 MB total.
- In `SKILL.md`, `allowed-tools` accepts space-separated names or an array of strings.
- Changes apply from Setall's next reply.
- Recordings can be up to 100 MB. Setall may miss speech, so write key details in your message.

## Common misconceptions

- "Turning a skill off deletes it." Off only hides it from Setall; its files stay.
- "Editing a built-in skill changes it for everyone." Built-in skills cannot be edited; copy them first.
