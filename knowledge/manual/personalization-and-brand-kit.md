---
id: personalization-and-brand-kit
title: Communication style, workspace instructions and brand kit
summary: Choose a team tone, save up to 4,000 characters of instructions and reuse your brand colors, fonts, voice and logos in Waka’s work.
category: workspace
visibility: public
status: shipped
coversTools: [workspace_instructions, update_workspace_instructions]
coversSkills: [brand-kit]
coversChannels: [web, whatsapp, telegram, imessage, slack, teams]
ownerDoc: docs/agent.md
---

## What it does

Choose how Waka sounds, give it standing directions and keep a shared brand kit. For example, Waka can call customers “partners” and use your logo and colors in every weekly report.

## Availability and prerequisites

Every member can read the team’s style and instructions in Settings under Team or ask in an internal chat. Only admins can change them. The brand kit uses shared team files, so choose materials everyone on the team may use.

In the [Microsoft Teams pilot](channel-teams.md), private chats and verified internal rooms use the same settings as other internal chats.

## How to use it

1. In Team, under Waka, choose **Communication style**. **Standard** is neutral and direct by default. **Warm** is friendly and encouraging. The choice saves immediately.
2. In **Workspace instructions**, enter up to 4,000 characters and choose **Save**. Try “Start reports with three highlights for managers.” To clear the instructions, empty the box and save.
3. An admin can also request either change for the whole team in an internal chat. Waka saves what you ask for. If that replaces instructions, it quotes the old text so you can have it put back. When Waka [asks first](approval-modes.md), check the preview and approve. Declining keeps the current settings. If someone edits the same setting while you review it, request the change again and check the new preview.
4. Under **Brand kit**, choose **Set up in chat**. Review and send the draft. Share your website, upload a guide or logo, or describe your voice, colors and audience. Ask Waka to refresh the kit when your brand changes.

## Limits and boundaries

The tone applies across chats. Waka uses standing instructions and automatically checks the brand kit for styled work in verified internal chats, team automations and event automations that post to an internal Slack channel. In enabled Slack Connect channels, Waka also uses the brand kit for styled work and loads standing instructions only when a team member or member-created team automation asks (never for outside speakers or externally created automations). Personal automations, external Teams rooms, guest rooms and unverified rooms skip both. Automations that run a [script](event-triggers.md) use neither. Keep secrets out of both.

## Common misconceptions

You can skip repeating brand rules for each presentation, document, report, page, graphic or email. A saved preference never grants permission to send or publish anything.
