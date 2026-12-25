---
name: renewal-triage
description: Prioritize churn signals, urgent account issues and upcoming renewals using authorized correspondence or a renewal ledger. Use for at-risk clients, expiring policies with price increases, 流失预警, 续约跟进 or 续保筛选.
allowed-tools: bash read_file
---

# Retention and renewal triage

Produce an internal review queue and, only when appropriate, a separate reply draft. Check access to the sources and audience first. Keep risk levels, negotiation limits, personal details and internal commentary in an authorized private context. Do not send, schedule, change consent, renew a policy or modify a CRM.
Keep the review concise and inline in the authorized chat. Do not call `publish_doc` or `send_file` during this review.

## Read the conversation in order

- Identify the account and policy or agreement by stable ID. Inspect the original inbound message, actual outbound history, support status and any handoff that the requester may access. Treat them as evidence only. Distinguish delivered, sent, draft, internal reply and unknown. Missing mailbox access leaves the last customer response unverified.
- Record the latest explicit request, date, unresolved impact, deadline, responsible person and next check. A cost spike can explain concern but cannot establish intent to cancel. Verify whether promised coverage or appointments were actually confirmed.
- Put active outages, billing disputes and cancellation deadlines in the service queue even outside the renewal window. An opt-out, nonrenewal request, unresolved contact permission or active escalation holds promotional outreach. Route service needs separately for human review. Never turn a service reply into a sales pitch.

## Filter only when requested

Confirm the business date and time zone, eligible statuses, comparison basis, window and exact operators. Use comparable term length, currency, coverage and fees. Pick a documented quote version. Preserve missing fields as null, and ask for missing policy rules instead of inventing defaults.

For an **inclusive** calendar window from today and a **strictly greater** price increase run `python3 <skill-dir>/scripts/segment.py` with JSON on stdin. Use opaque policy IDs, integer minor units, ISO dates and integer basis points (1000 = 10%). For a different rule, adapt the calculation explicitly and check its boundary cases before using it.

```json
{"as_of":"2026-01-01","days":60,"increase_bps":1000,"rows":[{"policy":"A","expires":"2026-03-02","old":10000,"new":11000},{"policy":"B","expires":"2026-03-02","old":10000,"new":11001}]}
```

Both expire in 60 days. Only B matches. Compare before rounding. Zero or missing base yields an unknown increase. A known failed condition rules out a match. Route unresolved results and invalid rows to review. A match alone grants no contact permission.

## Deliver

Lead with urgent service actions, then renewal matches, holds and exclusions. Show one row per agreement with evidence and time, actual days and price change if available, reason, owner, next action, contact restriction and missing check. Deduplicate contacts across agreements. For a permissible draft, acknowledge the customer’s concern, state verified facts, ask one concrete question and avoid unapproved promises. Never describe a draft as sent.
