---
id: slack-charts
title: See a chart in a Slack conversation
summary: Ask Setall for a bar, line, area or pie chart and see it as a native Slack chart in the thread or in a scheduled report.
category: chat-apps
visibility: public
status: shipped
coversTools: [send_slack_chart]
coversSkills: []
coversChannels: [slack]
ownerDoc: docs/channels.md
---

## What it does

Setall can post the takeaway and a bar, line, area or pie chart in one Slack message. The takeaway can include bold text, links and lists. If you ask Setall to @mention someone, it posts the chart first and mentions them in a separate message. If the labels along the bottom are too long for a narrow thread, Setall numbers them and lists the full names below the chart.

## Availability and prerequisites

Charts work in [Slack](channel-slack.md) DMs and internal channels where Setall replies without a review. Scheduled reports sent there can include them too. You do not need to reconnect Slack.

## How to use it

1. Ask in the thread: “@Setall, show this month’s orders by region as a bar chart.”
2. For a regular report, say: “Every Monday at 9, post last week’s sign-ups here as a line chart.”
3. To change a chart, ask for another type, other labels or fewer groups. Setall posts a new one.

## Limits and boundaries

- A chart shows at most 12 series with 20 points each, or a pie with 12 slices.
- For more data or an interactive chart, ask for an [online Doc](online-docs.md).
- Charts are unavailable in channels with outside people or guests when replies there need a review. Setall uses a table instead.

## Common misconceptions

A chart shows the numbers at the time Setall posted it. It does not update when the data changes. Ask again for a new one, or schedule it.
