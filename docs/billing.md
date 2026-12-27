# Billing

Billing is optional. When it is on, each team spends from prepaid **credits**: the agent's model and paid-data costs are deducted from the team's balance, and a team with no balance gets a credit notice in chat until credits are added. Credits come from a staged starter offer, manual grants, Stripe subscription plans and Stripe top-ups. When it is off, workspace usage is unmetered, no top-up is needed and the Billing page does not exist. Third-party services can still charge separately.

## Switching billing on

| Setting | Effect |
| --- | --- |
| `WAKA_BILLING=1` | Turns on metering, the starter offer, the zero-balance stop, the Billing page (`/billing`) and the billing APIs. Any other value is off. |
| `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` (both) | Turns on Stripe: plans, top-ups, invoices. |

With `WAKA_BILLING` unset, `/billing` and `/api/orgs/{orgId}/billing/*` return 404, the shell shows no credits, turns are never gated or charged, and the Stripe plugin's `/subscription/*` routes answer 404 even if Stripe keys are present. The CLI and the platform API below still work, since they only write grants.

With `WAKA_BILLING=1` but no Stripe keys (a self-host that tops teams up by hand), the Billing page shows everyone the balance and runway. Members can inspect their own usage. Admins can also see team usage and the grant list. There are no plans, invoices or top-up controls. Members can still use **Ask an admin for more**, which needs email ([auth-and-teams.md](auth-and-teams.md#what-changes-when-resend-is-configured)).

Settings are validated at server start ([`validateBillingSettings`](../apps/web/instrumentation.ts)): an invalid `WAKA_CREDIT_USD`, `WAKA_CREDIT_MARKUP` or starter stage amount stops the server from booting, whether or not billing is on.

## What is billed

[Overnight skill refinement](skills.md#overnight-refinement) uses the same credit checks and charges as model turns. Its content-free charges are unattributed to individual members. It sends no messages or balance notifications.

The [suggested next message](channels.md#web-chat) in web chat is charged to the team like other model usage: at most one short fast-model call per finished reply, as part of the turn that gave the reply. The call is charged even when it finds nothing to suggest, but not when it fails or times out. A team without available credits gets no suggestions, and an admin can [turn them off](auth-and-teams.md#members-page).

Each [check before an action](integrations.md#when-a-tool-asks) that the decision model answers is charged to the team at its Gateway cost, as part of the turn that wanted to act. A check costs the same when it ends in an approval card. Checks that code decides, that fail or that time out are free. One action is charged once, also when it runs after the check.

The [filter for Slack channel posts without a mention](channels.md#thread-behavior) is charged to the team at its Gateway cost for each post it judges, also when Waka then stays silent. It runs before there is a member or a turn, so the charge belongs to no member. It raises the usual balance alerts and automatic top-up, but counts as no request and no run. The charge id is derived from team, channel and message, so a post that Slack delivers again is charged once. A failed or timed-out check is free. An answer without a cost still decides about the post, is not charged and writes a `waka.billing.slack_filter_unreconciled` record. Without available credits, it first grants any starter stage the team has unlocked. If there are still none, the model is not called and the post is dropped silently: its turn would stop without a notice too, because nobody addressed Waka. The filter does not take the low-balance lease.

By the owner's decision, the operator pays for sandboxes, servers, email and messaging channels. They are not charged to teams.

[WhatsApp voice transcription](channels.md#replies-files-and-approvals) and agent [event-trigger previews](scheduled-tasks.md#event-handlers) are charged to the team at their AI Gateway cost once per tool call, as part of the turn that invoked the tool. Both check available credits before calling the model: without available credits, WhatsApp still saves the attachment but skips transcription, and an agent preview fails without calling the model. Once the gateway returns a cost, it is recorded even if transcription comes back empty or a later step fails; calls that fail or time out before returning a cost are not charged. Script event-trigger previews run without a model and use no credits.

The [credits hook](../apps/web/agent/hooks/credits.ts) and [charge writer](../apps/web/agent/lib/turn-credits.ts) deduct credits for these kinds of usage.

- **Model usage.** On each model usage event Eve reports, as well as the direct tool and helper model calls noted above, the provider cost in USD (AI Gateway) is charged.
- **AIsa data tool.** Only confirmed upstream billed costs (`billedMicros`) returned by `aisa_run` are deducted—never unproven estimates. Before a paid batch runs, the tool refuses it if its quote exceeds the remaining balance. Calls with unknown upstream outcomes count conservatively against the turn budget, are never automatically retried, and write an OTLP-independent server reconciliation record (`waka.billing.aisa_unreconciled`). When a turn is aborted after a paid request was sent, the turn waits up to 3 seconds for it. The request then continues in the background until its own 4-minute deadline, and any confirmed billed cost is recorded once.

- **Asynchronous AIsa jobs.** Some AIsa calls (video generation, Task jobs) submit a job whose cost is final only after the call returns: the upstream holds funds at submission and settles later. The router reports this per call as `settlement` (`status`, `job_id`, `authorized_micros_usd`, `charged_micros_usd`, `action`, `read_call`), separate from the call's own `customer_cost_micros_usd`. With billing on, OpenWaka charges such a job once, when it settles ([aisa-async-charges.ts](../apps/web/agent/lib/aisa-async-charges.ts), [aisa-async-jobs.ts](../packages/db/src/aisa-async-jobs.ts)):
  - **Record.** Only a call the router marks `action: submit` creates an `aisa_async_job` row, owned by the submitting team and joined to the submitting turn's charge anchor. A read or cancellation never creates a row or changes its owner, so a job submitted before this existed, a job whose submitting response was lost, and a job another team reads are never charged here. A router that reports no `action` records nothing.
  - **Hold.** `heldMicros` is the upstream hold, or the quote when the upstream reports none, before markup. It counts against the submitting turn's AIsa budget once, at submission; reading the job again adds nothing. A team's **available credits** are its balance minus the marked-up holds of its pending jobs, each rounded on its own ([`readAvailableCredits`](../packages/db/src/aisa-async-jobs.ts), one statement). Every spending gate uses available credits: the turn start and pre-model checks, the check after a model charge, the US$0.50 lease, and the `aisa_run` balance check and batch reservation. Deductions, the automatic top-up trigger and usage alerts use the balance itself. The Billing page and `usage_balance` show the balance and, while a job holds part of it, the available credits. When `aisa_run` cannot start a batch for lack of credits, its error gives the needed, available and held credits. When available credits are zero and the balance is not, the turn is cancelled with a "held by tasks still in progress or scheduled posts" notice (`waka_credit_blocked` reason `held_by_pending_jobs`); a scheduled run reports it as out of credits.
  - **Settle.** When a call by the owning team, or the background read, reports `settled`, one transaction locks the row, closes it with `chargedMicros`, writes one charge row (id derived from team and job id) under the submitting turn's anchor and deducts the marked-up cost. The actual cost is charged even above the hold; deductions stop at zero and create no debt. A zero cost (failed or cancelled job) closes the row without a charge row. If the anchor's chat is gone, the charge goes to the unattributed chat. A cost that is missing, malformed or above one charge row's ceiling (US$2,147.48) leaves the job pending.
  - **Background read.** The [`aisa-async-jobs`](../apps/web/agent/schedules/aisa-async-jobs.ts) schedule runs every minute with the deployment's `AISA_API_KEY`. It claims up to 20 due jobs at a time (`FOR UPDATE SKIP LOCKED`, pushing `nextPollAt` back: every minute for 10 minutes, every 5 minutes to one hour, then every 30 minutes) and repeats each job's stored `readCall` in one `batch_use`. An answer counts only when it succeeded and names the job that was read. If the upstream rejects the whole batch, each job is read alone, in parallel and within the batch's 45-second deadline; if the upstream does not answer, every job waits for its next read. A job without a `readCall` can settle only through a member's own read.
  - **Expiry.** A job still pending 24 hours after submission is closed as `expired` right after a background read finds it pending (one hour later when nothing can read it). Its hold is released, nothing is charged, and a later settlement is ignored. Closed rows are deleted after 90 days.
  - **Reconciliation.** Each case a person must look at writes a `waka.billing.aisa_unreconciled` record with a `reason`: `expired`, `orphan_settled`, `foreign_job`, `over_hold` (cost more than 20% above the hold), `balance_short`, `poll_charged` (a background read reported a cost; it is not charged), `read_call_rejected` (a submission's read call was not stored, so only a member's own read can settle the job), `invalid_charge`, `record_failed`, `settle_failed`. For AIsa Social: `cost_missing`, `post_outcome_unknown` (a submission without a usable answer, so no hold could be recorded), `post_charge_missing` (a post was deleted while it was going out, or published but before AIsa reported its cost), `post_gone` (cancelled or deleted outside OpenWaka). `waka.billing.aisa_async_backlog` reports a background read overdue by more than 15 minutes. A submission whose response never arrives has no job id and keeps the existing unknown-outcome record.
- **AIsa Social.** With billing on, the team pays for [AIsa Social](integrations.md#aisa-social) ([social-billing.ts](../apps/web/agent/lib/social-billing.ts)):
  - **Calls with a price** (some reads, deleting a post that is live on X). A team without available credits is refused before the call. The charge is what the response says the call cost (`X-AISA-Customer-Cost-Micros-USD`), once per tool call, also when a delete fails halfway. 0 is free. A priced call that may have run without that header, or without an answer, is reported as `cost_missing` and not charged.
  - **Hold.** AIsa bills every submission of a post: a new post, a draft, or a failed post that goes out again. Before each one, OpenWaka asks AIsa for a free quote (`X-AISA-Cost-Mode: quote`) and reserves it like an `aisa_run` batch, so two submissions cannot spend the same credits. Without enough available credits nothing is sent. The submitted post becomes an `aisa_async_job` row whose job ID is the post ID (`pst_...`) and whose `readCall` keeps the time it is due. A quote of 0 needs no row. A row that closed without a charge is reopened by the next submission; a charged row never is.
  - **Settle.** The background run reads up to 20 due posts a minute, beside the other jobs and at the same pace, counted from the time the post is due. Once every platform AIsa billed is `charged` or `released`, the team pays the sum of the charged ones, once. Failed platforms are free. A published post without any `charge` data stays pending.
  - **Release and delete.** Cancelling, deleting or turning a post back into a draft before anyone published it releases the hold at once. Deleting a published post charges its published platforms, at the amount AIsa reserved for those it has not settled. Moving a post to another time moves its next read; other edits of a submitted post cost nothing.
  - **Expiry.** A post still open 7 days after it was due closes as `expired`, and its hold is released. Posts submitted before this existed have no row and are never charged.

Each charge is multiplied by `WAKA_CREDIT_MARKUP` (a decimal of at least 1, default `1`) and rounded to a whole micro-USD. It is written as a content-free assistant message row (cost only, in the turn's chat) and deducted in the same transaction. The charge id is derived from team, Eve session, turn and run or call id, so a replayed event never charges twice. Model and AIsa charge ids use the same opaque format. Both contribute to spend, with no reliable split by source.

Deduction spends the grants in this order: grants that expire, earliest expiry first; then grants without expiry: top-ups, manual grants, starter stages. Ties go to the older grant. The balance never goes below zero: the part of a charge beyond the remaining balance is not recorded as debt.

**Display.** Credits are a display unit: `credits = USD / WAKA_CREDIT_USD`, with `WAKA_CREDIT_USD` defaulting to `0.0025`. Balances round down, spend rounds to nearest, and anything positive under one credit shows as `<1`. Billing views and emails show credits; the database and APIs keep micro-USD. With billing on, approval cards, task budgets and the agent's answers also give AIsa prices in credits, with the markup included and rounded up ([`aisa-price.ts`](../apps/web/lib/aisa-price.ts)). Without billing they show US$. The agent's tools take and return US$ either way.

**Session and turn caps.** The 25-minute check is on by default. Both model spend checks are opt-in and use the raw cost reported by AI Gateway. These checks apply independently of billing. Turning them off leaves [team credit checks](#balance-and-zero-balance) in place when billing is enabled. In interactive chat, before the next model call, [Eve](../apps/web/agent/agent.ts) pauses for a [localized continuation prompt](channels.md) (**Approve** or **Stop**) if any enabled limit is reached.

- A positive `WAKA_SESSION_USD_LIMIT` (default `0`, off) sets the first [session threshold](../apps/web/agent/lib/session-usage.ts) in USD. It doubles after approval, for example from $20 to $40 to $80.
- A positive `WAKA_TURN_USD_LIMIT` (default `0`, off) sets a fixed [turn threshold](../apps/web/agent/lib/turn-limits.ts) in USD. Spending counts from the turn's start or its last approved continuation.
- `WAKA_TURN_MINUTES_LIMIT` (default `25`) counts minutes since the turn started or a member last answered a prompt. It also bounds a step that the runtime replays after a crash or timeout, whose lost calls Eve's usage totals no longer include.

At a turn limit, a [scheduled run](scheduled-tasks.md#delivery) can ask its creator to continue for another full window. Stopping, no answer within 24 hours or no safe way to ask triggers a partial delivery. Continuing grants no credits or extra paid data budget. If the wrap-up takes more than three minutes, or at the session limit, the run stops. The [failure notice](scheduled-tasks.md#delivery) then suggests splitting the task into smaller steps or asking an admin to raise the limit.

With `WAKA_MODEL_BASE_URL` no cost is reported, so the two USD caps never pause a turn; `WAKA_TURN_MINUTES_LIMIT` still does ([env.md](deploy/env.md)).

## Balance and zero balance

The balance is the sum of `remainingMicros` on grants that have not expired ([credit-grants.ts](../packages/db/src/credit-grants.ts)). Spent and expired grants stay as history.

The first eligible team an account creates can receive a non-expiring **starter offer** of up to US$25 (10,000 credits at the default price), unlocked in four stages. The stages, their grant sources, settings and defaults are one table, `STARTER_STAGE_CONFIG` in [credits.ts](../packages/db/src/credits.ts); each stage's condition is in `STARTER_CONDITIONS` and `STARTER_PROOFS` ([credit-grants.ts](../packages/db/src/credit-grants.ts)), and the grant source check and stage index in [schema.ts](../packages/db/src/schema.ts) are built from the same table. Each stage is its own grant, issued at most once per team on its next member turn, Slack post without a mention that finds no credits, Billing request or [setup progress](auth-and-teams.md#creating-a-team-and-the-setup-page) request after its condition holds; losing the condition later does not take the grant back:

| Stage | Grant source | Default | Unlocked when |
| --- | --- | --- | --- |
| Sign-up | `starter` | US$2.50 (`WAKA_STARTER_USD`) | Always |
| Slack | `starter_slack` | US$10 (`WAKA_STARTER_SLACK_USD`) | The team connects Slack or, where enabled, Microsoft Teams. Both use this same one-time stage. |
| Chat app | `starter_chat_app` | US$2.50 (`WAKA_STARTER_CHAT_APP_USD`) | A member links WhatsApp, Telegram or iMessage |
| Team | `starter_team` | US$10 (`WAKA_STARTER_TEAM_USD`) | At least two members have verified emails outside the [placeholder domains](../packages/db/src/placeholder-email.ts), or the team has an active or past-due paid plan |

With billing on, [team creation](../apps/web/lib/auth/team-limit.ts) excludes known forwarding and disposable email domains and their subdomains (extend with `WAKA_BLOCKED_STARTER_EMAIL_DOMAINS`). An email domain that is not a public mail provider can receive the offer once, whoever claims it first ([`public-mail.ts`](../apps/web/lib/public-mail.ts): the `free-email-domains` list plus the providers it lacks). Subdomains count as their registered domain, and each organization under `onmicrosoft.com` counts separately. The claim stores a keyed digest of the domain in `starter_credit_claim`. Accounts that received the offer before domains were recorded count while they exist. Only one new team per trusted client IP can receive the offer in 24 hours. Without `x-vercel-forwarded-for` the address check is skipped. The creation transaction locks the keyed address digests across secret rotations and reserves only the primary digest in `chat_state_cache` under `starter-ip-24h`. The entry expires after 24 hours. None of these exclusions stops creation or uses up the creator’s identity claim. The team created without the offer stays ineligible. A preview outside the auth request cannot see the IP.

A Slack workspace, Microsoft Teams organization, or WhatsApp, Telegram or iMessage account unlocks its stage once. Its keyed digest is stored in `starter_credit_claim` in the same transaction as the grant, and stays when it is disconnected or the team is deleted. A team that connects only ones that were used before gets nothing for that stage, and setup and Billing stop offering it. Unlocks from before this rule are not recorded.

The stages are independent: a team that adds a teammate before connecting Slack gets the team stage first. A stage set to `0` is never granted; with all four at `0`, the Billing page shows no starter offer. All four are capped by the configured total: a team that already holds starter grants (for example a US$25 grant from before the stages) gets only what is left of the total. The Billing page lists the stages a team has not unlocked yet, with links to Chat apps (for Slack and the chat apps members link) and Members. The setup page shows the credits each step unlocks, and the console announces a stage when it is granted. The public pricing page states the same offer: its total, its value in US dollars and each stage with an amount, converted with `WAKA_CREDIT_USD` ([starter-offer-copy.ts](../apps/web/components/landing/starter-offer-copy.ts)). The page is prerendered, so a changed amount shows there after the next deployment; a stage set to `0` is not listed. After a successful claim, later teams start with zero credits, including after deletion of the first team or deletion and re-creation of the account. Joining someone else’s team as a member preserves eligibility. To detect repeat claims across account deletion without storing plaintext identifiers, OpenWaka records keyed HMAC-SHA256 digests of the creator's verified email and OAuth provider identities in `starter_credit_claim` (placeholder and unverified accounts are excluded; historical users who already received starter credits are backfilled on account deletion).

Teams that predate the migration keep their eligibility and existing grants. For accounts that currently administer a team with a recorded starter grant, the earliest such grant counts as their one-time offer.

At the start of every member turn the agent reads the team's available credits (the balance minus the holds of pending asynchronous AIsa jobs) and cancels the turn before calling the model if none are left. When a model or AIsa charge leaves no available credits, the agent cancels the turn before calling the model again.

- **Web chat** shows a localized out-of-credits notice if no reply text has streamed yet. **WhatsApp, Telegram, iMessage and Slack** show the notice when the turn stops before the first model call or during a [cloud browser](agent.md#cloud-browser) run. Admins get a Billing link where they asked. In **Microsoft Teams** the notice has no link and does not ask for payment, because [Microsoft allows neither in its mobile apps](https://learn.microsoft.com/en-us/microsoftteams/platform/concepts/deploy-and-publish/appsource/prepare/teams-store-validation-guidelines). In WhatsApp, Telegram, iMessage and Slack, other members read the names of up to three admins to ask, or that these admins were told once the [empty-balance DM](#slack-credit-alerts) reached all of them. In a Slack channel that people from outside can read, only the person who asked sees the notice. Web chat and Teams ask them to contact an admin without names.
- A chat request that can [continue by itself](#requests-that-continue-after-a-top-up) is saved before its turn is cancelled, and the notice says so. Any other notice says to ask Waka to continue after a top-up, in Teams once the team has credits.
- A **scheduled task** run ends with the reason `credits_exhausted`.

When a team's balance is positive but at or below US$0.50 and card automatic top-up is not enabled, paid turns serialize on a single organization-scoped lease (`chat_state_locks`, prefix `credit-turn-hold`, 10-minute TTL, renewed before paid steps and released on pause or settlement). A subagent uses the lease of its parent's turn, and only the parent releases it. A concurrent turn is cancelled with a low-balance busy notice (`low_balance_busy`) rather than an out-of-credits error. Above US$0.50 or with card automatic top-up enabled, turns run concurrently without acquiring this lease.

Each running turn can overshoot by at most one model step: one model call plus the `aisa_run` batches that response started (each batch checks its quote against the balance, and the automatic AIsa limit is `WAKA_AISA_TURN_USD_LIMIT` per turn (default $0.30) unless a [separate data budget](agent.md#tools) applies). Deductions stop at zero and excess spend creates no debt.

New turns can run as soon as a grant raises the balance above zero.

### Requests that continue after a top-up

A chat request that stopped because the team had no credits is finished in the same conversation once credits arrive, whatever added them: a top-up, a plan, a starter stage or an operator grant. The [reminder schedule](../apps/web/agent/schedules/reminders.ts) looks for such requests on every tick, so one starts within about a minute, or at the next 15-minute tick on Vercel Hobby ([cadence](scheduled-tasks.md#how-runs-are-triggered)). The payment webhook starts nothing.

- **What is saved.** Before the [credits hook](../apps/web/agent/hooks/credits.ts) cancels the turn, [`rememberStoppedRequest`](../apps/web/agent/lib/stopped-requests.ts) saves what the person asked for and their identity in this conversation, without choices that counted for one message only, such as a raised limit. It takes at most five seconds. If it fails, the person reads the old notice. One row holds up to five requests of one person in one conversation, in `chat_state_cache` under `openwaka:stopped-request`. The texts (up to 2,000 characters each), the identity and the link are encrypted. The same text asked again in another conversation moves there. The row is removed when the work ends, after 24 hours (22 in WhatsApp, which takes messages only within 24 hours of the person's last one), and with the account or the team.
- **What is not.** Scheduled runs, event automations and goals, file comments, rooms that people from outside can read, messages that did not address Waka, and stops for a low balance, pending jobs or a separate budget. Nor a reply that [continues a stopped task run](scheduled-tasks.md#continuing-a-stopped-run), since the next message there gets that run's steps again. Nor a turn with a step that was running, waiting for approval, cancelled or left working in the background, or with an open cloud browser, because its result is unknown.
- **Start.** [`continueStoppedRequests`](../apps/web/agent/lib/continue-stopped-requests.ts) takes teams with more than US$0.50 available, one request at a time per team and the longest wait first. An advisory lock keeps two ticks from starting the same one. It waits until the conversation is idle and checks that the person is still in the team and the room, that the room is internal and neither archived nor muted, and that the same people can read it. If the person or the room no longer qualifies, the request is deleted without a word. So is a Slack message that its author has deleted since, as far as the cached thread shows it. The other chat apps leave no such record. If the readers changed, one neutral line asks the person to ask again. If the conversation is busy, or the chat app or the database does not answer, a later tick tries again. That does not make the request wait longer than its 24 hours.
- **Two turns.** The first turn is the line “Credits arrived, I am continuing …”, which `sessions.reply` from the [Eve patch](../patches/eve@1.24.0.patch) posts without a model. When it was accepted, its end starts the second turn, which does the work under the person's own identity, tools and approvals. Waka's instruction is added at the end of the conversation and names the person, since others may read and write there. The finished steps are in its context: it never repeats one that sent or changed something, and checks or asks first when a result is unclear. The continuation spends the credits that just arrived. If they run out again, the notice asks the person to continue themselves, also when a new message joined the work.
- **One chance.** An unconfirmed line is never sent again. A request without a turn 30 minutes after it started is deleted, and the person reads once that Waka could not continue. A row whose work runs longer than that is only removed, so that the team's next request can start.
- **Calling it off.** `!stop` works while the request waits, also without credits, and while it runs. So does **Stop** in web chat and Slack while it runs. A new message from the same person in the conversation replaces what waits there once Waka works on it. A reply in a followed Slack or Teams thread that does not mention Waka does so only once Waka has answered it.

## Billing page

`/billing` is in the console for every member ([billing-view.tsx](../apps/web/components/billing-view.tsx)).

**Overview** is the default. [Usage](../apps/web/components/billing-usage-view.tsx) opens at `/billing?tab=usage` and reuses the Overview balance and runway. The old `?tab=reports` address opens it too. Its views are Overview, Team (admins only), Activity and Automations. Usage shows credits only, never money. `GET /api/orgs/{orgId}/billing/usage` and the [chat tool](../apps/web/agent/tools/usage_balance.ts) share [readUsageBreakdown](../apps/web/lib/api/billing-usage.ts). Both use local records without contacting Stripe.

- `range` accepts `7d`, `30d` (default), `90d` or `cycle`. Fixed ranges include today in UTC, with a zero for every quiet day. The cycle starts at the current subscription start or falls back to 30 days without a current period. The response includes the requested and effective ranges and ISO bounds.
- `scope=self` limits an admin to their own usage and adds `whenYouWork`. Other values return 400 `invalid_scope`. Without it, admins read the team and members read themselves.
- Spend uses the runway calculation on each assistant cost at the current markup. Multiple model steps and data calls count as one run per turn. A check that ran before any turn (`message.error` is `no_turn`) adds to the spend, but not to runs or active days. The author is normally on the user anchor. Members see only their own costs, channels and automations. Admins also see member totals and team automations. Other members’ personal automations share one row with no title or identifier. Shared chats hide the names of all personal ones. Scheduled tasks and [event handlers](scheduled-tasks.md#event-handlers) follow the same rules.
- The [scheduler](../apps/web/agent/lib/scheduled-run.ts) supplies the occurrence’s trigger id for the separate content-free charge anchor. This preserves charges when a private chat is deleted. An event run links its charges the same way, through `event_handler_run.turnMessageId`. Usage reads agent runs from up to a week before the range, so a run that waited longer for an approval counts under its chat channel. Deleting a handler deletes its runs, so their charges count under their chat's channel again. Requests in [Google comments](google-comments.md) count under web chat, because a person asks for each one. Charges without a task or run link, including older Eve records, still count toward totals and their recorded channel. Usage never guesses a task from timing.
- `scheduledRuns` counts the runs of scheduled tasks and agent event handlers and `activeDays` the UTC days with at least one run.
- `byModel` groups by the model that [the credits hook](../apps/web/agent/hooks/credits.ts) records on each model charge. Paid data and charges recorded before models were have `model: null`.
- `recentActivity` is the latest 30 rows, one per conversation or automation, member and UTC day. Other members' direct chats and personal automations are `private: true`: no title, identifier or link. In shared chats, the reader's own are private too. `href` is set only for the reader's own web chat and for a scheduled task they can open. An event handler has no page of its own.
- `whenYouWork` counts the member's own runs by the hour they started, in the member's time zone, over the last 30 days whatever the range. Automation runs are left out.
- In verified internal interactive chats, members can also read the shared balance and current plan. Admins get the seven-day pace, projected runout and credit use from the current plan allowance or starter grants. Without billing the tool reports unmetered usage. The normal zero-balance stop still applies to chat.

**Profile → Usage** ([account-usage.tsx](../apps/web/components/account-usage.tsx)) opens at `/account?tab=usage` for every member when billing is on. It reads the same endpoint with `scope=self` for the active team, so an admin also sees only their own usage.

A link from the homepage or Pricing may include `?tier=80k`. On a free team, Billing preselects the matching monthly allowance from the local catalog if it exists. The catalog supplies the price and currency. A missing tier leaves the normal default in place. A selection never opens Checkout, requests a plan change or overrides a return from payment.

| | Member | Admin |
| --- | --- | --- |
| Balance, split into rolled over, this month's plan, top-up and free credits | yes | yes |
| Runway: last 7 days of spend against the balance | yes | yes |
| Own [stopped requests](#requests-that-continue-after-a-top-up) that wait for credits or run again, each with a button to its conversation, and how many other members have | yes | yes |
| Current plan, status, renewal or end date | read-only | yes |
| Unpaid-renewal banner and its deadline | yes | yes, with the invoice link |
| Credit grants list | no | yes |
| Plans, change plan, cancel, payment method, top-up, auto top-up, invoices | no | yes (Stripe) |
| Ask an admin for credits (one request per member per 10 minutes, per server process), also [in chat](agent.md#settings-from-chat) | yes | n/a |

Stopped requests are listed in [billing-stopped-requests.tsx](../apps/web/components/billing-stopped-requests.tsx) from `continuing` in the billing response. Only the reader's own have a title and a link. Everyone else's are a number, also for an admin. The section is hidden while nothing waits.

The account menu shows the balance, read from the database only. APIs: `GET /api/orgs/{orgId}/billing` (members; `?view=balance` for the balance alone), `POST .../billing/top-up`, `PUT .../billing/auto-top-up`, `POST .../billing/credit-request` ([billing.ts](../apps/web/lib/api/billing.ts)). Admin-only calls return 403 `forbidden_role` to members.

## Granting credits

| Way | Who | Notes |
| --- | --- | --- |
| Starter offer | automatic | Once per account, on its first created team, in four stages. See [Balance and zero balance](#balance-and-zero-balance). |
| CLI | operator with database access | `pnpm credits:grant --org <organizationId> --usd <amount> [--expires <ISO date or timestamp with time zone>]` ([grant-credits.ts](../packages/db/scripts/grant-credits.ts)). `DATABASE_URL` must be set. The amount is a positive decimal with at most six fractional digits. Prints the new balance in USD. |
| Platform API | an operator's service, with `WAKA_PLATFORM_API_TOKEN` | See below. Grants are source `manual`, same as the CLI. |
| Stripe subscription plan | admin, paid | One grant per paid subscription invoice. |
| Stripe top-up | admin, paid | One grant per paid top-up invoice, no expiry. |

### Platform API

Bearer-token JSON API for operators. With `WAKA_PLATFORM_API_TOKEN` unset every route answers 404; a wrong token is 401. Responses are `no-store`. An optional `x-waka-admin-actor` header is written to the log lines. It does not depend on `WAKA_BILLING`. Code: [platform-credit-grants.ts](../apps/web/lib/api/platform-credit-grants.ts), [platform-organizations.ts](../apps/web/lib/api/platform-organizations.ts).

Clients can pin a date with `Waka-Version: 2026-12-10`. Omitting the header or sending it empty selects the latest version. After authentication, responses echo the selected version and include `Vary: Waka-Version`. An unsupported or malformed date returns 400 with `error: "unsupported_api_version"`, the requested value, the supported dates and the latest date. Organization list queries and grant request bodies reject unknown fields with 400. [Version registry](../apps/web/lib/api/versioning.ts) · [Request and response schemas](../apps/web/lib/contracts/platform.ts)

| Route | Purpose |
| --- | --- |
| `GET /api/platform/organizations?q=…` or `?email=…`, `limit` (1 to 100, default 20), `cursor` | Find teams by name, slug, id, or by a member's email. Each row has plan, subscription status and balance. |
| `GET /api/platform/organizations/{organizationId}` | Team summary, members and the 50 most recent grants. |
| `PUT /api/platform/credit-grants/{grantId}` with `{ "organizationId", "credits", "expiresAt" }` | Create a manual grant. `grantId` is chosen by the caller (20 to 64 characters of `a-z 0-9 _ -`) and makes the call idempotent: an identical retry returns 200, a different body for the same id returns 409. `credits` is an integer from 1 to 1,000,000, converted with `WAKA_CREDIT_USD`. `expiresAt` is `null` or a future timestamp with a zone. Returns 201 when created. |
| `GET /api/platform/credit-grants/{grantId}` | Read a manual grant (status `active`, `spent` or `expired`). |
| `POST /api/platform/credit-grants/{grantId}/revoke` with `{}` | Revoke the unspent remainder of a manual grant, one-time top-up, or automatic top-up. Repeating the request returns zero newly revoked credits. Other sources return 409. |

### Team trials

The grant ID prefix `trial-v1-` is reserved for Team trials. Add `?trial=1` to the organization detail request for the current trial and eligible allowance. Only an installation with billing enabled and a readable entry-level USD Team plan can offer a new trial. The allowance is the plan's included value in whole credits, independent of discounts.

Use the existing grant PUT with a unique prefixed ID, the exact allowance, and an expiry up to 30 days away. Under the team billing lock, the writer rejects active subscriptions, overlapping trials (even when spent), and changed offers. Regular grants are unaffected. The trial is one expiring manual grant, shared across the organization. It has no Stripe invoice, subscription, renewal, or rollover. Billing shows the remaining amount and deadline until expiry or revocation. Upgrading takes display priority and preserves unspent trial credits until their deadline. The existing revoke operation removes the remainder.

## Stripe

Stripe is only for team subscriptions and top-ups. It runs inside Better Auth's Stripe plugin ([auth/stripe.ts](../apps/web/lib/auth/stripe.ts)) plus the handlers in [billing/](../apps/web/lib/billing). Subscriptions belong to teams only, and only a team admin can start, change or cancel one.

For a new subscription, `/checkout?tier=20k&offer=<promotion ID>` opens [standalone checkout](../apps/web/components/checkout-view.tsx) with the promotion applied. Sign-in preserves the destination. Only Waka Admin promotions resolve by link. Treat links as shareable offers: the ID replaces the code in the URL, but anyone with the link and an eligible team can see and use the code. Members and already subscribed teams can switch teams without starting Checkout.

The Pricing code link opens the same page without an offer. Both this page and Billing accept a code [alongside the plans](../apps/web/components/billing-plan.tsx). The [admin-only preview](../apps/web/app/api/orgs/%5BorgId%5D/billing/promotion/route.ts) quotes eligible monthly plans in the team's billing currency without creating a Stripe customer, opening Checkout or reserving a redemption. The page shows the first invoice discount and, for a one-time coupon, the normal renewal price. Editing the code invalidates the quote and triggers another check after 350 ms. An unchecked or rejected code blocks checkout until the admin enters a valid one or clears the input. When a link's offer cannot be used, there is no typed code to correct, so the page says why and offers to continue at the regular price. It does the same for a code created in Stripe for first-time customers only: the preview does not check earlier payments, and Stripe refuses the Checkout session of a team that has paid before. On Vercel, [WAF rules](auth-and-teams.md#rate-limiting-and-bot-protection) limit how many codes one IP can try. Over the limit, the page asks the admin to retry. The payment button goes directly to Stripe. Existing subscribers still confirm plan changes in a dialog.

Under the team billing lock, Waka expires earlier Checkout sessions and [checks the code](../apps/web/lib/billing/stripe.ts) against the team's Stripe customer. A changed promotion ID, currency, price or discounted total invalidates the preview. Waka passes the active promotion ID in `discounts`, without forwarding the code or quote in metadata. Stripe enforces its rules, including the global redemption cap, and shows the final amount. Returning from Checkout without paying rechecks an Admin offer with the selected allowance. The included credit allowance still comes from the plan. Top-ups and plan changes do not accept codes.

For promotion codes marked `source=openwaka_admin_subscription` and `once_per_customer=true`, a completed Checkout with that promotion ID blocks another use by the same Stripe customer, even after cancellation. Open and expired sessions do not count. If Stripe reports a discount without details, Waka checks the expanded breakdown and refuses to issue a discounted link if it still cannot verify the redemption. Other codes retain Stripe's rules. Stripe does not enforce this metadata outside Waka. When no code is supplied, Waka enables Stripe's own `allow_promotion_codes` input only if that customer has no completed Checkout, so a returning team cannot skip validation.

### Plans and prices

The code contains no prices. The catalog is read from the Stripe account's active prices (cached for 5 minutes):

| Item | Stripe price | Credits granted |
| --- | --- | --- |
| Plan | Recurring, monthly, fixed amount, lookup key `waka_plan_<name>` | Metadata `waka_value_usd` (decimal USD of credit value). If absent, the plan's USD price. |
| Top-up pack | One-time, fixed amount, lookup key `waka_topup_<name>` | Metadata `waka_value_usd`, required. Packs must have distinct values. |

Prices are in USD or BRL; add the second currency as a Stripe currency option. A team's currency is BRL when Vercel reports the request country as Brazil, USD otherwise; an existing subscription fixes it, and changing currency means cancelling and subscribing again. Plans are sorted by price in the UI. Create the prices in the Stripe account used for each environment (test keys for development and Preview).

Subscription Checkout allows cards for USD and Pix or cards for BRL. Stripe shows the methods on that list that are enabled and eligible for the session.

### Webhook

Endpoint: `{origin}/api/auth/stripe/webhook`, with the signing secret in `STRIPE_WEBHOOK_SECRET`. Events the code handles: `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.finalized`, `invoice.paid`, `invoice.payment_failed`, `invoice.voided`, `invoice.marked_uncollectible`, `charge.refunded`, `charge.dispute.created`, `charge.dispute.funds_withdrawn`, `charge.dispute.closed`.

### Plan credits

- Each plan invoice grants credits once (the Stripe invoice id is unique on the grant). Initial and plan-change invoices grant when paid. For an unpaid renewal invoice (`invoice.finalized` while active, or `invoice.payment_failed` while active or `past_due`, with no other open invoice on that subscription and no active unpaid grace grant), OpenWaka issues only a bounded temporary grace grant (`min(10% of plan value, US$25)`, marked `unpaid_grace = true`) expiring 7 days from the first qualifying unpaid event.
- A paid plan grant expires one calendar month after the end of its billing period. Unspent plan credits therefore roll over for a month and show as "rolled over" the next period.
- When a renewal payment fails, admins are emailed the invoice link and the Billing page shows an unpaid banner with the 7-day deadline; retries or replayed failure events never extend that deadline or stack grace. Once `invoice.paid` arrives, the grant is topped up by the exact unpaid remainder (`full - grace`), `unpaid_grace` is cleared, and the normal expiry is restored—even if the grace balance was already exhausted. Legacy grants with `unpaid_grace = false` are never clawed back.
- A void or uncollectible invoice loses its remaining credits immediately (void also clears `unpaid_grace`). A partial refund caps the unspent grant at the unrefunded fraction of the original credits, rounded down. A full refund expires the grant with zero remaining and clears `unpaid_grace`. Duplicate and older refund events cannot restore credits.
- On `charge.dispute.created`, `charge.dispute.funds_withdrawn`, and `charge.dispute.closed`, OpenWaka sums non-overlapping active/lost same-currency disputes on the charge together with `charge.amount_refunded` and proportionally clamps the grant's `remainingMicros` (full dispute zeroes `remainingMicros` and expires immediately; partial dispute leaves `expiresAt` unchanged so top-up constraints hold). Every dispute emits `billing.failed` (`stripe_dispute`) and a structured `waka.billing.stripe_dispute` log; `won`/`warning_closed` outcomes, cross-currency FX disputes, and truncated dispute lists are flagged for manual review and never auto-regrant credits.
- When Stripe ends a subscription (`customer.subscription.deleted`) the plan grants expire, automatic top-up turns off, and open subscription and Pix upgrade invoices are voided. When there is no replacement subscription, open one-time and automatic top-up invoices are also voided. Top-up, manual and starter credits are kept. Configure Stripe's dunning to cancel subscriptions that stay unpaid; OpenWaka does not cancel them itself.
- Plan upgrades are prorated and take effect at once; downgrades are scheduled for the period end. Payment-method changes, invoice history and cancellation go through the Stripe Billing Portal.

### Top-ups

Both kinds buy one top-up pack as a Stripe invoice and grant its `waka_value_usd` when paid, with no expiry. Both need an active subscription.

- **One-time top-up** is off unless `WAKA_ONE_TIME_TOP_UPS=1`. Cards are charged immediately; if the bank asks for action, or the team pays with Pix, the admin gets a hosted invoice page. The dialog confirms a specific price and reuses its purchase ID across retries. A paid invoice returns its original grant, an open one returns its payment link, and a changed price requires a fresh confirmation. For a new purchase, a missing or malformed `amountMicros` returns `400 invalid_top_up_amount`. A valid amount confirmed against a stale or retired price returns `409 price_changed`.
- **Automatic top-up** (admin setting) buys one pack when a charge takes the balance from above the threshold to or below it. Saving changed settings also checks an already-low balance. The threshold must be below the pack's credit value and at most the credit equivalent of US$1,000. Admins can choose any eligible pack except the largest. The billing-period limit must cover at least one pack and can be up to 10,000 units of the team's currency. Initial choices use the team's plan credits and local price.
- The charge transaction computes crossings from the balances before and after deduction. Only a newly recorded charge starts the background check after commit. A spend check skips a busy team billing lock. A card that needs action turns automatic top-up off and emails admins the hosted invoice. Pix teams receive a hosted invoice by email and get credits when they pay. The saved reminder only authorizes reminders. After switching to a card, an admin must enable card purchases and confirm the displayed period limit. Existing settings without a recorded mode also require confirmation before card charges.
- Card admins get an email when paid automatic purchases reach 80% of the period limit. If the next pack would exceed the limit, they get the pause notice instead, even if the percentage spent is below 100%, and the pause can trigger a [low-credit warning in chat](#low-credit-warning-in-chat). A pack that brings spending exactly to the limit is allowed. The budget resets in the next billing period.
- Each automatic card invoice records the budget and prior spend at purchase. The first payment handler to grant its credits sends the applicable budget notice, including when payment completes on the hosted invoice. A later low-balance check skips the pause notice already triggered by the last paid pack at that price and limit. A lowered limit, a price increase that blocks even the first pack, or an older invoice without that information can trigger a pause notice on the next check. Further deductions while already below threshold do not start another purchase check. Pix reminders do not send card-budget emails.

### Pix (Brazil)

Teams billed in BRL can subscribe with Pix Automático or a card. Pix subscriptions use a monthly mandate capped at the highest plan price. A Pix upgrade is paid on a separate hosted Pix invoice for the prorated difference, and the new plan applies once it is paid. Repeating an upgrade checks for an open or paid invoice for the same plan change and period. Stripe records which invoice applied the change so retries can finish issuing credits. A duplicate paid invoice is logged for manual refund. Managing billing and cancelling for Pix teams use a second Billing Portal configuration, whose id goes in `STRIPE_PIX_PORTAL_CONFIGURATION_ID` (without it those actions answer 503). Enable Pix and Pix Automático in the Stripe account. Code: [pix-upgrades.ts](../apps/web/lib/billing/pix-upgrades.ts).

## Emails

When email is configured ([auth-and-teams.md](auth-and-teams.md#what-changes-when-resend-is-configured)), billing mail goes to up to five of the team's earliest verified admins, in their saved language: a failed renewal, an automatic top-up or Pix reminder invoice, a card-budget notice, or a member's credit request. Spending also emails the highest newly crossed usage level (70%, 90% or 100%).

- 70% and 90% measure the whole balance against what it was right after credits were last added: a plan period, a top-up, a manual grant or a starter stage. The email says what share and how many credits are left, and how long they last at the last 7 days' pace.
- [The copy](../apps/web/lib/billing/usage-alert-copy.ts) opens with what Waka did since the team's latest grant: requests handled and for how many people, docs written and automation runs. Messages Waka chose not to answer and requests from people outside the team do not count. It has counts only, with no names, titles or cost per item, and is left out below 10 requests and automation runs together or if they cannot be read.
- Each of the two is sent once until credits are added again. [The charge transaction](../apps/web/lib/billing/low-credit-notice.ts) keeps that starting balance and the highest level reached in one `chat_state_cache` row per team, under `openwaka:usage-alert`. The next charge after the sum of the team's grants changes starts a new row value from its balance. Credits that expire count as used. Credits taken back by a refund, dispute, void or platform revocation do not: `restartUsageAlerts` makes the next charge start over from the balance that is left. A team without a row starts from its latest grant and skips levels it already passed. A failed email is not retried.
- Teams with a configured, available auto top-up pack do not receive them, but the levels still count as reached. Teams on the temporary grace of an unpaid renewal do not receive them either.
- 100% is sent whenever a charge empties the balance.

Without email, none are sent, and the credit request returns 503 `email_unavailable`.

### Slack credit alerts

With billing enabled, [Waka sends a Slack DM](../apps/web/lib/billing/slack-credit-alert.ts) to each of the same selected admins for the two usage levels, an empty balance and both card-budget notices, even without email. A fresh lookup must match the admin’s verified email to a confirmed, active full member of the connected workspace. Waka checks the team role and connection again before posting to that Slack user ID. It never posts to a channel. The empty-balance DM waits for any automatic top-up to settle and is skipped when that restores credits. When Slack confirms it for every selected admin, the team’s `openwaka:usage-alert` row records that, until credits are added.

[The card](../apps/web/lib/billing/credit-dm.ts) uses the admin’s saved language and links to the credits and automatic top-up sections of Billing. Usage alerts have the same copy as the email and link to the Usage tab, which has the full breakdown. Sending runs in the background with a shared five-second Slack deadline. It uses no model, credits or conversation turn. Replies follow the normal Slack DM path.

Usage alerts share the claim made with the charge. An empty balance follows the charge transaction’s positive-to-zero crossing, so a refill can trigger a later alert. Card-budget DMs use the same cache prefix per team, period, configured limit and level because repeated settings checks can pause purchases without a new invoice. Waka never retries an unconfirmed post.

### Low-credit warning in chat

For 70%, 90% and the card-budget pause, if Slack confirms delivery to every selected admin, Waka clears any earlier pending warning. Otherwise the team keeps one warning for chat ([`low-credit-notice.ts`](../apps/web/lib/billing/low-credit-notice.ts)), including when Slack or email is unavailable. The warning is one `chat_state_cache` row per team (prefix `low-credit-notice`, 7-day expiry) with its kind (`low`, or `capped` when automatic top-up stopped at its limit) and the balance when it was held. A newer warning replaces the row.

After the next completed turn of an admin in a direct chat (web chat, WhatsApp, Telegram, iMessage or a Slack DM), the channel adds one localized line with the current balance and a Billing link ([`lowCreditNotice`](../apps/web/agent/lib/credit-notice.ts)); see [channels.md](channels.md). That turn claims the warning, so web chat's live reply and saved history, which settle at the same moment, both show the line and later turns show nothing. Members, scheduled runs (including personal ones in a direct chat, see `lowCreditScope`), Slack channels and external Slack senders never get it. A balance above the held one means credits were added since: the warning is deleted without being shown. At a zero balance it is not shown either; the out-of-credits notice takes over.

The same admins also get:

- **Payment received** when credits arrive: a paid plan grant (including a promoted grace grant and a paid Pix upgrade) or a paid top-up. Only the handler that writes the grant sends it, so a payment response racing `invoice.paid`, or a repeated delivery, sends one email.
- **Unpaid renewal reminder** about a day before the 7-day grace period ends. The daily [`billing-reminders`](../apps/web/agent/schedules/billing-reminders.ts) schedule (09:00 UTC) picks grace grants that expire 24 to 48 hours after that day's 09:00 UTC, so each team is reminded once even when a run starts late. A day without a run sends no reminder for its window.
- **Subscription ended** when a subscription ends without a replacement, once per subscription even when Stripe repeats the event.

## Environment variables

Names only; values and defaults are in [deploy/env.md](deploy/env.md).

| Variable | Use |
| --- | --- |
| `WAKA_BILLING` | Master switch (`1`). |
| `WAKA_CREDIT_USD` | USD per displayed credit. |
| `WAKA_CREDIT_MARKUP` | Multiplier (at least 1) applied to deducted cost. |
| `WAKA_SESSION_USD_LIMIT`, `WAKA_TURN_USD_LIMIT`, `WAKA_TURN_MINUTES_LIMIT` | Eve session and turn caps that pause for a continuation prompt. |
| `WAKA_STARTER_USD`, `WAKA_STARTER_SLACK_USD`, `WAKA_STARTER_CHAT_APP_USD`, `WAKA_STARTER_TEAM_USD` | Starter offer stages in USD. |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Stripe connection; both required. |
| `STRIPE_PIX_PORTAL_CONFIGURATION_ID` | Billing Portal configuration for Pix teams. |
| `WAKA_ONE_TIME_TOP_UPS` | Enables one-time top-ups (`1`). |
| `WAKA_SALES_URL` | Optional "Contact sales" link shown to admins. |
| `WAKA_PLATFORM_API_TOKEN` | Enables the platform API. |
| `WAKA_STARTER_CLAIM_SECRET`, `WAKA_STARTER_CLAIM_PREVIOUS_SECRET` | Optional HMAC key (and comma-separated previous keys for rotation) used to digest identities, workspaces and chat accounts in `starter_credit_claim`; falls back to `BETTER_AUTH_SECRET` or the database-derived secret. |
| `STRIPE_API_URL` | Local loopback Stripe stand-in for tests; non-local hosts are rejected. |
| `RESEND_API_KEY`, `RESEND_EMAIL_DOMAIN` | Email for billing notices. |

Data model: `CreditGrant`, `StarterCreditClaim` and `Subscription` in [schema.ts](../packages/db/src/schema.ts); the organization row also stores the Stripe customer id and the auto top-up settings.
