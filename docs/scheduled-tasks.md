# Scheduled tasks

A scheduled task tells Waka to do something later or on a repeating schedule: a one-off reminder, a morning report, a periodic check that only speaks up when something needs attention. When the task is due, Waka runs a full agent turn with the task's saved instruction and sends the result to the chat the task belongs to.

Tasks are stored in two tables ([`schema.ts`](../packages/db/src/schema.ts)):

| Table | One row per | Key fields |
| --- | --- | --- |
| `Reminder` | Task | `title` (60 characters), `instruction` (2000), `kind` and its schedule columns, `timeZone`, `status`, `nextRunAt`, `visibility`, `contextMode`, `aisaBudgetMicros` (optional per-run AIsa data budget), `createdByUserId`, `chatId` (destination chat) |
| `ReminderOccurrence` | Due slot, or manual run | `scheduledAt`, `status`, `error`, `trigger` (`schedule` or `manual`), `messageId` (the trigger message of the run) |

## Creating a task

| Where | How |
| --- | --- |
| Web chat, WhatsApp, Telegram, iMessage, Slack, Teams pilot | Ask Waka ("remind me at 9 every weekday to..."). The agent calls `schedule_task` and Eve asks the person to approve the schedule, next run time, time zone, and instruction before saving, except for a follow-up (below). |
| Console, Custom tab | **Scheduled tasks** (`/reminders`): a form for title, instruction, schedule, and an optional per-run AIsa data budget (non-negative USD when AIsa is configured), plus a delivery target selector only when more than one channel is available (the creator's web chat by default, or their linked WhatsApp, Telegram or iMessage chat from the list's `targets`). New and duplicated form tasks are always saved as personal tasks in `task` mode (running separately each time); editing an existing task keeps its target, visibility, and context mode. A new team's [setup page](auth-and-teams.md#creating-a-team-and-the-setup-page) creates the same kind of task through the same API with *Let Waka do it*: a one-off due a minute or two ahead. |

The chat tools are `schedule_task`, `list_scheduled_tasks`, `update_scheduled_task` and `cancel_scheduled_task` ([`tools/reminders.ts`](../apps/web/agent/tools/reminders.ts)). The tools are available to a signed-in web chat member and to linked members in WhatsApp, Telegram, iMessage and Slack. Authorized Slack Connect participants can also manage team-owned tasks in their channel. `list_scheduled_tasks` shows this chat's and the member's own tasks, or [every team task](agent.md#tools) on request. Eve asks for approval before creating or cancelling a task. Chat creation allows up to 30 active or paused tasks per member in the team, including tasks created through the console. Team-owned Slack Connect tasks share this limit within each channel. The console API has no such cap.

**Follow-ups.** Waka can schedule its own follow-up when finishing a request depends on a future state it cannot know yet (a CI run, a reply, an approval), and the instructions tell it to do so instead of promising to remember. `schedule_task`'s approval policy, not the model, decides whether a call needs approval: a call from an interactive chat for a `personal`, `once` task due within 7 days saves without asking while the member has fewer than 5 `active` one-off personal tasks in the team. The count includes one-off tasks created with approval or through the console, since nothing records how a task was created; paused tasks and other schedules do not count. A follow-up always goes to the chat it was created in, like every chat-created task. Every other call asks. Because the policy reads the count before the call runs, the save rechecks it in a transaction under a per-member advisory lock: a call that skipped approval and finds 5 active one-off tasks saves nothing and returns `Not saved: the limit of 5 active once tasks without approval was reached…`, and the model's next call goes through the policy again, which now asks. An approved call is limited only by the 30-task cap. Source: `followUpShaped`, `activeOnceTasks` and `schedule_task` in [`tools/reminders.ts`](../apps/web/agent/tools/reminders.ts).

The agent may also offer a task unprompted, when the person describes a routine of their own or asks for the same work repeatedly. It does the immediate work first and asks once.

Console source: [`app/(app)/(workbench)/reminders`](../apps/web/app/%28app%29/%28workbench%29/reminders/page.tsx), [`lib/api/reminders-api.ts`](../apps/web/lib/api/reminders-api.ts), routes under `/api/orgs/{orgId}/reminders` (list and create; get, update and cancel by id; `POST .../run`). The page lists every active or paused task and the 100 newest cancelled or completed ones (the list response sets `hasMore` and the page notes that older finished tasks are not shown) as a list or a calendar, with status filters, a detail page with the last 50 runs and the selected run if older (exportable as CSV from the Runs tab; the file contains only the runs shown there), and a copy action.

### Automation templates

[The catalog](../apps/web/lib/automation-templates.ts) defines each routine’s stable ID, scope, category, recommended services and four localized versions. Anyone can search `/templates` and open `/templates/{slug}`. Install returns through sign-in to the localized detail page with `?install=1`. Opening that URL only shows setup. The [same controls](../apps/web/components/automation-templates.tsx) appear in **Scheduled tasks → New task → Templates**. Custom remains the default.

[Member API](../apps/web/lib/api/automation-templates-api.ts) under [`/api/orgs/{orgId}/automation-templates`](../apps/web/app/api/orgs/%5BorgId%5D/automation-templates/route.ts) uses the requested supported `locale`, falling back to the language cookie, browser language and then English.

- GET returns `items` with `installed`, `installedAt` (first setup in ISO format, otherwise null) and `missingTools`. Team templates count active team connections only. Personal ones also count the member’s private connections. Slack uses the installed workspace. Connect opens the corresponding account or Chat apps page. Members can skip each tool without granting access.
- [POST `/{templateId}/install`](../apps/web/app/api/orgs/%5BorgId%5D/automation-templates/%5BtemplateId%5D/install/route.ts) accepts optional `rerun` and `preferredChannel` (`web` or `slack`). It inserts a non-expiring `chat_state_cache` marker under `automation-template-install` keyed by `{orgId}:team:team:{templateId}` or `{orgId}:personal:{userId}:{templateId}`. Concurrent starts share the original timestamp. Repeats return `alreadyInstalled: true` unless explicitly rerun. [Account and team deletion](../packages/db/src/deletion.ts) clear the corresponding markers.
- Every successful response includes a localized `setupPrompt` and editable `/chat?prompt=…` link. Unless web was requested, a [verified Slack member](../apps/web/agent/lib/slack-member.ts) also gets a Slack app link and can paste the prompt into a DM. No DM is sent automatically. A failed lookup leaves web chat available.
- The template starts setup only. After the user sends the prompt, Waka asks for accessible sources, time zone, schedule and destination. Normal `schedule_task` checks and approval apply with team (`org`) or personal visibility. A rerun leaves previous tasks intact. Cancelling a task leaves the installation marker intact.

### Destination

Each task has one delivery chat.

- **Created in chat.** The task belongs to the member's private web, WhatsApp, Telegram or iMessage chat, the original Teams thread or direct chat, or by default the Slack thread or DM where it was requested. In Slack, `schedule_task` also accepts `slackChannel` for a new top-level post each run. Use `current` from a channel or pass a joined channel name, mention or ID. The [same destination checks as immediate posts](channels.md#thread-behavior) run before approval and again at creation. The card names the channel. Eve retains its ID and installation for approval, so a renamed channel cannot redirect delivery. Channel posts always require approval and use team visibility and task mode.
- **Changing a Slack team destination.** In interactive Slack chats the creator can use `update_scheduled_task` with `slackChannel` to switch future runs to top-level posts. Only a verified external requester managing an unowned task in its original channel can use the team-owned path, with `current` and automatic new posts. The requester approves the named destination. The [tool](../apps/web/agent/tools/reminders.ts) pins the channel ID and installation per call, then rechecks ownership and the live destination under the reminder lock. [Chat creation](../packages/db/src/chat.ts) and the destination update share one transaction. The chat root identifies the creator’s membership or the original installation for an unowned task. Rejection or failed checks leave delivery unchanged. The task ID and run history stay intact. [Task memory and recalled outcomes](#how-a-run-executes) stay scoped to the original audience. Personal tasks, DM targets, cross-platform moves and console retargeting of Slack tasks are excluded.
- **Created through the console API.** Send `{ title, instruction, schedule, visibility?, platform: "web" }` to `POST /api/orgs/{orgId}/reminders` to use the caller's web chat. The server creates the chat row on demand and returns `201 { reminder }`. The reminder has `channel: "web"`, `chatId` and `chatType: "p2p"`. Omitting `platform` or passing `"whatsapp"` uses the caller's linked WhatsApp chat. `"telegram"` and `"imessage"` use the caller's private chat with Waka in that app, the same chat row the chat tools record when the task is made there, and return `channel_not_connected` unless the app is set up and the caller's account is linked (for iMessage, through the current line). Such a task is a private-chat task (see below). Every choice defaults to personal visibility. The list response is `{ items, empty, hasMore, targets, aisaEnabled, minIntervalMinutes }`, where `targets` includes `{ platform: "web" }` and also `{ platform: "whatsapp" }`, `{ platform: "telegram" }` or `{ platform: "imessage" }` for each of those the caller can use as above, and `minIntervalMinutes` is the active deployment's minimum interval spacing (10 or 30). Runs report their destination in `channel`.

### Schedule types

Defined in [`packages/db/src/reminder-schedule.ts`](../packages/db/src/reminder-schedule.ts):

| Kind | Fields | Meaning |
| --- | --- | --- |
| `once` | `at` (`YYYY-MM-DD HH:MM`) | Runs once. Must be in the future and no more than five years ahead. |
| `weekly` | `time`, `weekdays` (1 Monday to 7 Sunday) | Same time on the chosen days. All seven days is daily; 1-5 is weekdays. |
| `monthly` | `time`, `dayOfMonth` (1-31) | A month without that day runs on its last day. |
| `interval` | `everyMinutes`, optional `at` | Every N minutes from the start (default: now plus one interval). N is at least 10 on minute-cadence deployments (Vercel Pro/Enterprise, local, self-hosted) or at least 30 on Vercel Hobby's 15-minute cron cadence, and at most 31 days. |

The calendar counts the entire displayed week using its actual length and the minimum interval. A copy of a future one-off keeps the original instant, even in a browser in another zone. A relative setup task sends an absolute minute. On create only, a one-off `at` may end in `Z` to specify a UTC minute. The server converts it to the member's zone unless the repeated hour would resolve to a different instant, in which case it stores UTC. A new form defaults to the first representable minute at or after the one-hour target.

Times are wall-clock times in the task's own IANA time zone, which is the creator's time zone at creation: their account time zone (set from the browser on first use, editable on the Profile page at `/account`), else the team's time zone (set on `/team`), else `UTC` (`memberTimeZone` in [reminder.ts](../packages/db/src/reminder.ts)). It never changes afterwards, not when the person or the team changes zone or the task is edited. Around daylight-saving changes, a local time that does not exist runs after the shift (02:30 becomes 03:30) and a repeated time runs once, the first time. Interval tasks that run more than six times a day get a cost warning in the console form, because each run is a full agent turn.

## How runs are triggered

A single Eve schedule, [`agent/schedules/reminders.ts`](../apps/web/agent/schedules/reminders.ts), wakes the app, finds due tasks in Postgres and starts one run per due task. It also runs in deployments with only web chat. After the due tasks, the same run deletes [expired Slack review drafts and due Slack data](channels.md#slack).

The cadence and minimum interval come from [`packages/db/src/reminder-cadence.ts`](../packages/db/src/reminder-cadence.ts) (re-exported by [`agent/lib/reminder-cron.ts`](../apps/web/agent/lib/reminder-cron.ts)):

| Where | Cadence | Minimum interval |
| --- | --- | --- |
| Vercel Pro or Enterprise | Every minute | 10 minutes |
| Vercel Hobby, or no plan claim available | Every 15 minutes | 30 minutes |
| Local development / self-hosted | Every minute | 10 minutes |

A run starts at the first tick after its slot. On Vercel Hobby, private Vercel Schedules run every 15 minutes with a mandatory 15-minute jitter window, so consecutive ticks can be nearly 30 minutes apart and a slot can wait nearly 30 minutes before being polled; because an interval task's catch-up grace window is half its interval (`15 minutes` for a 30-minute task), Hobby keeps the 30-minute floor, though a 30-minute slot delayed past 15 minutes by jitter is recorded as `missed`. For reliable short intervals (down to 10 minutes, with a 1-minute tick and 1-minute jitter window), deploy on Vercel Pro/Enterprise or self-hosted. The schedule runs in UTC; task time zones are applied to the slots, not to the cron.

Each tick ([`pollDueReminders`](../packages/db/src/reminder-run.ts)):

1. Finds active tasks whose `nextRunAt` has passed (at most 100 per tick). The latest due slot runs if it is up to one hour late. For interval tasks the grace window is capped at half the interval to keep catch-up close to its scheduled time. Earlier slots and a latest slot outside the window are recorded as `missed` (up to the 50 most recent per task per tick). `nextRunAt` moves to the first future slot.
2. Takes pending occurrences (new ones, manual runs, and ones that failed before starting) and, for each, skips it if the task was paused, cancelled or completed in the meantime, resolves the delivery target, and fails it if the target cannot be reached.
3. Claims the occurrence in one transaction that inserts the trigger message and an unfinished assistant message into the destination chat, so several instances never start the same run twice, and dispatches it to Eve.

A start that throws before the run begins is retried on later ticks and recorded as `failed` (`execute_failed`) after five attempts. A dispatch that cannot be confirmed is left with an unknown outcome and never re-sent.

A one-off task becomes `completed` when its scheduled run starts, fails before starting, or is marked `missed`. Under the task row lock, manual runs recheck visibility, the actor’s permission, channel eligibility and active status before creating or reusing an occurrence. Only creation records a new run request. Manual runs from the console reuse an existing manual occurrence while it is pending or within 60 seconds of creation or start. The run endpoint returns HTTP 201 on creation or 200 on reuse with the occurrence ID, status, `reused` and `deferred`. The Runs tab selects this ID and polls only an unfinished selection (or the latest run without a selection) for up to two minutes per visit. Detail requests with `?run=<id>` can include a selected occurrence outside the recent window, restricted to the same visible task.

## How a run executes

[`lib/scheduled-run.ts`](../apps/web/agent/lib/scheduled-run.ts) builds a trigger message and sends it to the destination channel. How the run gets its context depends on the task's context mode ([`effectiveContextMode`](../packages/db/src/reminder.ts)):

| `contextMode` | Tasks | Session | Context |
| --- | --- | --- | --- |
| `conversation` | Personal tasks by default, and personal tasks with no stored mode (created before the choice existed) | A queued turn in the destination chat's existing Eve session, kept open afterwards | Prior conversation; follow-up replies continue the same thread |
| `task` | Every team task (`visibility = org`; the database refuses `conversation` for one), every task created or duplicated from the console form, and personal tasks set to run separately | A new Eve session per occurrence, ended when the turn settles | No chat history. The run gets the task's own [task memory](agent.md#conversation-memory) and the outcomes of its last three finished runs to the same audience |

The recent outcomes ([`recentRunOutcomes`](../packages/db/src/reminder-run.ts)) arrive with the task's [task memory](agent.md#conversation-memory) as a user-role recall message when the turn starts ([`task-runs.ts`](../apps/web/agent/lib/task-runs.ts)), not in the trigger message. They are runs that started a turn and ended delivered or completed (`succeeded`, `partial` or `blocked`) or failed, newest first, with their time and failure reason, at most three after matching the audience below. The current run, runs still in progress or with an unknown outcome, and occurrences that never started (`missed`, `skipped`, or failed before starting) are left out, as are message texts and files. A failed lookup continues the run without them.

Slack personal tasks require a verified DM. Team tasks can also run in verified internal channels and group DMs. An unverifiable room fails before dispatch. External channels also fail unless [Slack Connect permissions](channels.md#slack-connect-permissions) are enabled. A workspace pause fails the run with `slack_external_paused`. Member-created tasks recheck the destination and creator at delivery. In preview mode, sending the creator a DM review completes the run. Only their approval posts the result to the selected channel or thread. A failed preview records `slack_preview_failed`. Automatic mode posts directly.

In a channel that accepts external requests, external participants can create team tasks with automatic posting only in that channel. Their tasks use the workspace time zone (UTC fallback), have no member creator and are managed together within that channel. The Slack installation ID in `chat.threadRootId` binds these tasks to the installation. Each run verifies that binding, the external audience and channel permissions. Preview requires an internal creator. If the channel changes to preview, the run fails with `slack_preview_requires_member` before posting.

**Audience.** At that recall the run's task memory grant has already resolved who the run goes to: the task's visibility, the platform, the audience type (`direct`, or the Slack room's `public`, `private`, `group` or `external`, from the room lookup the grant already makes) and the destination chat. The recall writes this once into the run's own `data-scheduled-trigger` part as `audience` ([`recordRunAudience`](../packages/db/src/reminder-run.ts)) and shows only earlier runs whose recorded `audience` is identical and whose messages were written to that chat when the run was claimed. So changing a task between personal and team, moving it to another chat (Web chat to WhatsApp, say) or changing between verified room types starts with no recent outcomes, and going back shows the matching runs again. The task's current settings never reassign earlier runs. Runs without a recorded audience (conversation mode, runs from before the record existed, runs whose task memory grant was refused, for example in an unclassified Slack room or without workspace storage) are never shown.

Making a task a team task sets its mode to `task` in the same update; making it personal again keeps `task` until someone changes it. The chat tools and the API (`contextMode` on create and update) accept `conversation` only for a personal task and answer `context_mode_invalid` otherwise. The console form omits visibility and context mode: creating or duplicating from the console always saves a personal task in `task` mode, while editing preserves the task's existing visibility and context mode. Changing the mode follows the same permissions as other edits.

The trigger message is English text naming the task, its scheduled time and the delivery channel, followed by the saved instruction; it tells Waka to check first and reply only if something needs notice, otherwise call `no_reply`. A reply to a task-mode result goes to the chat's own conversation session, which did not see that run.

- **Identity.** A personal task runs as its creator (their personal files and connections apply). A team task runs with the team's identity only: no user, no personal workspace, no personal connections, even when delivered to someone's private chat ([agent.md](agent.md)).
- **Team resources.** Internal runs can search the [team directory](../apps/web/agent/tools/team_members.ts), read Docs and export a specific version as a PDF. Only a personal run can read a restricted Doc or refresh it in place with the creator’s rights. Team runs cannot discover, export or update restricted Docs, even for an admin. A team run creates team-only Docs without a member owner. It can revise a team-owned Doc, or a member-owned Doc if the task creator still belongs to the team and owns the Doc or is an admin. [Publication](../packages/db/src/docs.ts) rechecks the task and membership under the Doc lock. Member-owned versions credit the authorized task creator. Neither run type can delete Docs or update public Docs.
- **Slack reads.** Verified internal runs can [read the destination channel](channels.md#thread-behavior). Listing and reading other channels requires a verified member creator. Private and shared channels are readable only by runs in that channel or in the creator's DM. Personal runs in DMs must name a channel. External and unverified destinations receive none of these reads, directory lookups or Doc tools. See the [tool matrix](agent.md#tool--context-availability-matrix).
- **Memory.** A run reads conversation memory and never changes it. A task-mode run can also write its own task memory ([agent.md](agent.md#conversation-memory)).
- **Connected tools.** A single action can run only with effective Auto on an accessible account. Ask and Off block execution. Runs cannot change [tool permissions](integrations.md#tool-permissions), grant standing approval or approve batches.
- **Its own task only, no approvals.** A run cannot create tasks: `schedule_task` and `list_scheduled_tasks` are absent. A run of a personal task created by its recipient (not a team or memory task) gets `cancel_scheduled_task` for that task, and for a `once` task also `update_scheduled_task`, both without approval; their descriptions name the task's id and any other id is refused ([`scheduledRunTools`](../apps/web/agent/tools/reminders.ts)). `update_scheduled_task` accepts only a new one-off time, later than the task's current slot and at most 7 days after the task was created; the check runs on the locked row inside [`editReminder`](../packages/db/src/reminder.ts), so the one-off task, which became `completed` when this run started, becomes `active` with the new slot and a new run follows then. A cancelled task is never moved back: when the person cancels from their chat while the run moves the task, the task ends `cancelled` either way. Any other tool that needs approval is denied, and a run that pauses for input is cancelled with a message to continue in the chat; the owner has to ask again there.
- **AIsa data budget.** The console accepts up to six decimal places in USD, displays the exact saved amount and omits an unchanged budget from edits. A task may carry an optional human-approved `aisaBudgetMicros` cap (any non-negative integer micro-USD per run; `NULL` keeps the automatic limit of `WAKA_AISA_TURN_USD_LIMIT` per run, US$0.30 by default). Specifying `aisaBudgetUsd` in `schedule_task` always requires the requesting member's approval (it never uses the 7-day follow-up shortcut), and `update_scheduled_task` requires approval when adding/raising the budget or editing instruction/schedule/active status on a budgeted task. During a scheduled run, `aisa_run` re-reads the live `reminder` row for the executing occurrence (so cancelling or lowering the budget mid-run takes effect immediately; completed one-off occurrences stay valid): batches within the remaining budget run automatically, while `0` (or zero remaining) allows only confirmed-free (`priceIsCeiling`) calls, duplicate unknown-outcome calls are blocked, and two uncapped unknown batches halt further paid calls for that run. Team credit balance checks (`WAKA_BILLING=1`) still apply.
- **Credits.** The run is billed like any turn, to the team's credits when billing is on. A zero balance cancels the run at startup or after a charge and records it as `credits_exhausted`. A scheduled run cannot ask to continue, so it stops at `WAKA_TURN_MINUTES_LIMIT` (default 15 minutes) or at an explicitly enabled model spend limit. Both `WAKA_SESSION_USD_LIMIT` and `WAKA_TURN_USD_LIMIT` default to `0` (off). See [billing.md](billing.md) and [deploy/env.md](deploy/env.md).
- **Result.** When the turn settles, [`hooks/scheduled.ts`](../apps/web/agent/hooks/scheduled.ts) finishes the run's record with the outcome or the Eve error code ([`lib/scheduled-result.ts`](../apps/web/agent/lib/scheduled-result.ts)). The destination channel finishes the run after writing the reply or recording a delivery error ([Delivery](#delivery)).

## Delivery

The reply goes back to the chat the task belongs to, after the recipient is checked again right before sending ([`scheduled-delivery.ts`](../apps/web/agent/lib/scheduled-delivery.ts) and the channel files in [`agent/channels`](../apps/web/agent/channels/)):

| Channel | Where it is sent | Rechecked before sending |
| --- | --- | --- |
| Web chat | The creator's private web chat history. An open chat page rereads it when the tab regains focus and every 30 seconds while visible and not streaming; otherwise it shows on the next load | The creator still belongs to the team and owns the destination thread |
| WhatsApp | The creator's private chat with the business number | The business number is the one the chat was made on, the creator is still the member linked to that WhatsApp account, and the sender qualifies for [WhatsApp AI chat](channels.md#ai-region-allow-list) through their region or deployment settings |
| Telegram | The creator's private chat | The bot token is set and the Telegram account is still linked to the creator. Run details distinguish missing bot configuration from an unlinked account and link to Chat apps for recovery. |
| iMessage | The creator's 1:1 chat with the deployment's iMessage line | iMessage is configured, and the creator's number or Apple ID is still linked to them through the same chat and line. Changing the line or the provider moves the link to a new chat, so earlier tasks stop with `imessage_not_linked` |
| Slack | The original thread or DM, or a new post in the selected channel | The current installation verifies the member creator or an installation-bound task in a verified internal channel or an authorized external channel with auto-send |

The chat approval shows the next run in the member’s account language and the task’s time zone. The model receives an ISO local date and time, English weekday and IANA zone.

When Eve pauses for a [turn or session usage limit](billing.md#what-is-billed), the [scheduled hook](../apps/web/agent/hooks/scheduled.ts) checks the interactions named by `turn.paused`. For a `budget` request it saves `turn_limit_reached` on the open segment before cancellation. A direct `SESSION_USAGE_LIMIT_REACHED` failure maps to the same reason. Only the channel that changes the segment from `unknown` to `failed` through [`failScheduledRun`](../apps/web/agent/lib/scheduled-result.ts) can send the notice.

A failed run attempts one short notice in the task creator’s language. It goes to the task’s target chat after the same recipient check used for results. A credit notice asks the recipient to contact an admin. A usage limit notice suggests smaller steps or a higher limit. Other failures advise checking the task or trying again. OpenWaka records the failure before attempting delivery and uses no model or credits for the notice. An unreachable or revoked destination leaves the failure in the run history.

The web channel reads the final Eve reply when the turn settles and adds a titled assistant message to the existing chat history. History holds up to 100 messages and expires after seven days of inactivity. A silent run adds no message. When Resend is configured, a delivered result also sends a short notice in the creator's language with the start of the result as plain text (Markdown removed, about 400 characters) and a link to `/chat`. A failed web run also emails the creator the failure notice. Email is best effort, so an email failure leaves the chat delivery marked as delivered.

**Slack destinations.** [Slack delivery](../apps/web/agent/lib/slack-auth.ts) reads `chat.channelId` as a channel ID plus a colon and thread timestamp for thread and DM delivery. A channel ID alone (C or G) starts a new post. Each channel-level occurrence has an isolated session. Slack-only members qualify through the workspace-specific account and a live directory check. Eve assigns a thread timestamp after the first send, while authorization keeps using the stored channel ID. Channel runs recheck that the bot still belongs and the channel is active. A private or external channel also requires the member creator to remain in the channel.

**WhatsApp 24-hour window.** Meta allows free-form messages only within 24 hours of the person's last message. If Meta rejects the send with error 131047, either in the API response or in a later delivery status, a configured [utility template](deploy/self-host-on-vercel.md#scheduled-task-notices) asks the member to reply. The run waits with reason `whatsapp_awaiting_reply`. The member's next message to the same business number releases their pending results oldest first, each headed by its task title, before Waka handles the new message. Results expire seven days after the run started. Without a template, if the notice fails, or when the result expires, the run is recorded as failed with `whatsapp_window_closed`. Model costs still apply to the run. Failure notices follow the same 24-hour rule and can use the same template. OpenWaka keeps the original failure reason while the notice is pending, after it is delivered, or if it cannot be delivered.

## States

Task status (`Reminder.status`):

| Status | Meaning |
| --- | --- |
| `active` | Has a `nextRunAt` and runs on schedule |
| `paused` | No upcoming run. Resuming schedules the first slot after now; slots missed while paused never run. Resuming a one-off whose time has passed completes it. |
| `completed` | A one-off whose scheduled slot was claimed or failed before starting. If the scheduled run failed, the console displays the failure on the task. Giving the task a future schedule reactivates it. |
| `cancelled` | Permanent. The task and its run history stay but it cannot be edited or resumed. There is no delete. |

The Runs tab shows one status. For delivered or completed runs, the task assessment takes precedence. Delivery failures retain their own status. Messages explain missing checks without a generated heading. A scheduled trigger can record `taskOutcome` (`completed`, `partial` or `blocked`). A delivered notification can describe a blocked check. Older runs without this field keep their original delivery label. The same-audience recall preserves partial and blocked results. A failed delivery still counts as failed.

Run status shown in the console (from the occurrence and, once it starts, its turn; [`turn-outcome.ts`](../packages/db/src/turn-outcome.ts)):

| Status | Meaning |
| --- | --- |
| `pending` | Due, waiting to start |
| `running` | Turn in progress |
| `awaiting_reply` | The WhatsApp result is waiting for the member to message the business |
| `delivered` | A reply was sent |
| `completed` | Finished without sending anything (`no_reply` or nothing to say) |
| `failed` | Could not run or send; the reason is shown |
| `unknown` | The process stopped mid-run; whether it did anything is not known. It is never replayed. |
| `missed` | The scheduler resumed after a newer slot became due or after the catch-up window closed |
| `skipped` | The task was paused, cancelled or completed before the slot ran |

Common failure reasons include `channel_not_connected`, `web_member_unavailable` when the creator no longer owns the web thread, and `web_send_failed` when the reply cannot be written to history. Other reasons include `whatsapp_not_paired`, `whatsapp_not_linked`, `whatsapp_region_unavailable`, `whatsapp_window_closed`, `telegram_not_configured`, `telegram_not_linked`, `imessage_not_configured`, `imessage_not_linked`, `slack_member_unavailable`, `credits_exhausted`, `execute_failed`, and `*_send_failed`.

## Ownership and permissions

Rules live in [`packages/db/src/reminder-management.ts`](../packages/db/src/reminder-management.ts) and apply in the console and chat, with the Slack-only destination change [described above](#destination).

| Task | Visible to | Pause | Edit, resume, cancel, run now |
| --- | --- | --- | --- |
| Team (`visibility = org`) | Every member | Every member | Creator or an admin |
| Personal | Creator | Creator | Creator |
| Personal, creator deleted | Admins | Admins | Admins |

- A task you cannot see returns 404. One you can see but cannot change returns 403. Edits and cancellations lock the task, recheck the member’s current role and permissions, and hold that role through the write. Cancellation also requires the reviewed visibility to match. Console edits and cancellations check visibility again before returning the task, so an admin loses access when the creator makes it personal.
- Only the creator can change visibility.
- **Run now** works from the console and, after a confirmation card, [in chat](agent.md#settings-from-chat) with the same rules. The result goes to the task's own chat and the schedule stays as it was.
- **Web file history.** [Web settlement](../apps/web/agent/channels/web.ts) collects links from completed file sends and PDF exports. Only after the reply is appended does [the Web handler](../apps/web/agent/lib/web-scheduled.ts) record the post and each confirmed call ID and display filename together in the bounded result. [Run details](../apps/web/lib/api/reminders-api.ts) read these parts without another send. Failed appends record no files.
- **Private-chat tasks.** These are tasks targeting a WhatsApp, Telegram or iMessage private chat, or a Slack chat/thread. The task’s creator can edit the instruction in chat or in the console (budgeted tasks still require approval in chat). Non-creator admins can pause, resume, rename, reschedule and cancel visible tasks, but cannot change their instruction (`private_chat_task`). Retargeting and **Run now** from the console remain disabled, and run history shows only status and reason. Web chat tasks are the member’s own console conversation, so they are managed like any other console task: the instruction can be edited and **Run now** works.
- Chat tools default new tasks to personal and list visible active or paused tasks for the current chat and tasks created by the member, up to 30.
- The Custom form always saves a personal task in `task` mode; visibility and context mode are not exposed in the console form, and editing preserves existing values.

## Internal Teams delivery

The [Teams receiver](../apps/web/agent/channels/teams.ts) queues claimed scheduled runs only. In the enabled Teams pilot, the [task tools](../apps/web/agent/tools/reminders.ts) create tasks from verified conversations. The console displays existing Teams tasks and keeps the original destination fixed. A claimed run can [send a file](channels.md#sending-files-in-teams) to that destination after a fresh audience check. A private consent card still requires the recipient to accept the transfer. Run details omit sent content. Only the creator can change the instruction. Manual runs and changing a shared destination to personal are blocked. Runs use the [same audience rules as Teams chats](channels.md#team-resources-in-teams): personal tasks can read the creator's files and team files, team tasks work in team storage. Tasks in shared rooms use team accounts, never personal ones. The roster is checked before every connector call. Actions set to Ask are refused, as in Slack.

[Scheduling permissions](../apps/web/agent/lib/chat-audience.ts) recheck the installation, creator and roster for the proposal and again at execution. A direct chat defaults to personal visibility, a group chat or channel to team visibility. Shared tasks require approval and run in isolated sessions. The tool returns a human-readable destination instead of routing data.

The [scheduler](../apps/web/agent/schedules/reminders.ts) and receiver use the same [destination checks](../apps/web/agent/lib/teams-scheduled.ts). A room-memory entry cannot serve as a task destination.

- A task's chat stores the member ID as its thread root. Its channel ID is a canonical JSON object containing the installation, tenant, Teams sender and directory IDs, conversation type, signed conversation ID and reply anchor. New tasks retain the full channel conversation ID, including its matching `;messageid=` suffix when present. Existing bare IDs stay unchanged. Membership and session checks still use the room ID. A private chat has no anchor. Group chats and channels require the original anchor. Service URLs come from the active installation.
- A personal run requires the creator's private conversation. Conversation mode uses the member's existing Eve address. Task mode isolates each occurrence. Team runs always use an isolated service principal with no personal grants. A task cannot be redirected to another room by editing a run.
- Admission checks the claimed occurrence, segment, task, installation, member and current directory. Shared destinations require an internal roster. Each result part and failure notice rechecks the target before posting. A lost receipt leaves delivery unknown and is never automatically replayed. If a later part loses its receipt or the destination becomes unavailable, earlier confirmed parts still count but do not mark the entire result delivered. The run shows an unconfirmed delivery or a failed destination check, respectively. A delivered result opens [follow-ups](channels.md#channel-context-and-follow-ups) in its channel thread or group chat. A channel can require a mention even during that window. A quiet successful run records completion without opening follow-ups. A lost membership, guest listener or changed binding blocks delivery.

## Event handlers

A [source](../packages/db/src/schema.ts) represents a connected app subscription, a webhook credential or a member's Slack channel selection. Multiple handlers can subscribe to it, each with its own instruction, optional natural-language condition, type, status and failure count. An `agent` handler starts a model turn for each event. A [`script` handler](#script-handlers) runs saved Python code instead. The type is fixed at creation. Removing a handler cascades to its runs. Siblings stay intact. Removing the last app handler also removes its subscription and source. Removing a Slack listener's member removes that listener. Organization deletion removes all three kinds of rows.

- [Chat tools](../apps/web/agent/tools/event_triggers.ts) list, create, test and manage handlers. Use a direct chat for personal Slack listeners. Creating, changing instructions, scripts or delivery, resuming, running a live test or deleting in chat requires the requesting member's approval. Agent previews use a separate text-only model call with sample data and no tools or delivery. Script previews run the script in a sandbox with outbound network disabled and return its output without delivery. A live test targets only the selected handler.
- [Console](../apps/web/components/event-handlers.tsx) users choose **Event handlers** on Scheduled tasks. Calendar switches to the list. The [team API](../apps/web/lib/api/event-triggers.ts) at `/api/orgs/{orgId}/event-triggers` lists visible handlers and sources with GET and creates a webhook and handler with POST. **New handler** opens the [form](../apps/web/components/event-form-dialog.tsx) for that POST. GET also reports verified Slack access, eligible channels and linked private apps. PATCH `handlers/{handlerId}` takes either `status` or any combination of `instruction`, `scriptSource` and `deliveryChannel`. DELETE removes the handler. A script on an agent handler, a script handler without one and a script over 16,000 characters return 400. Each listed handler has `lastRun` with its status. Only the creator gets a webhook or Slack script’s output there. POST to `sources/{sourceId}/setup-link` or `reveal-link` replaces the setup link.
- **Test script** calls [POST `preview-script`](../apps/web/lib/api/event-script-preview.ts) before saving. Team members supply Python source and a JSON sample as strings of up to 16,000 characters each. Invalid input returns 400. A fresh sandbox with outbound network disabled runs for up to 30 seconds and returns output, a silent result or an error including Python diagnostics. This preview creates no handler, run or message and uses no credits. In chat, the tools ask the agent to check Python syntax before requesting approval.
- Both types default to the requesting chat. The console defaults to `web`. A Slack channel request targets a new post in that channel. Choosing `slack_dm` requires a connected workspace. [Slack DM delivery](../apps/web/agent/lib/slack-dm.ts) checks the installation, team membership and Slack identity on each run. Without `im:write`, Waka verifies the peer of a known DM or posts directly to the verified user ID. For a new DM, an agent may send the handler title first to open it, even if the turn later stays silent. If verification or delivery fails, the run fails without forwarding the result elsewhere. Setup links still go to web chat.
- For `deliveryChannel: "chat"`, the [destination resolver](../apps/web/agent/lib/event-destination.ts) takes `deliveryPlatform` and, for Slack, `deliverySlackChannel`. It resolves the creator’s own WhatsApp, Telegram or iMessage binding, or a channel joined by the creator and Waka. The chat approval pins the resolved address and Slack installation. Only the creator can select a new chat. The handler stores the chat in `targetChatId`. Its platform determines the [delivery checks](#delivery). Losing the chat, changing installations or unlinking the recipient fails closed. The first delivery failure in a streak sends a private notice in web history and, if available, the creator’s Slack DM.
- For Slack, review the channel name and the sharing warning. Each channel run uses team context, with no personal notes, memory or files. The only personal account it may read is the connection that supplied this event, while still authorized. Writes to that account and actions requiring approval are unavailable. External channels use the scheduled-task preview, automatic posting and workspace pause rules.
- WhatsApp uses the [pending result flow](../apps/web/agent/lib/scheduled-delivery.ts). Each result is tried first. During a closed window, waiting events in one private chat share the template notice of one of them. If that notice fails, its result is discarded and the next event sends a new notice. Replying releases eligible results oldest first with each handler’s title. Pending results expire after seven days. Scheduled tasks retain individual notices.
- [Webhook requests](../apps/web/agent/channels/events.ts) at `POST /eve/v1/events/{sourceId}` go directly to the Eve channel (matching the other Eve webhook endpoints so Vercel routes them to the Eve service without a Next.js rewrite). [Verification](../apps/web/agent/lib/event-payload.ts) uses the original bytes. Missing or invalid authentication returns 401, a paused source 409, an oversized body 413 and capacity limits 429. Accepted requests return 202. For chat destinations, a repeated Slack message or a webhook with the same `X-Waka-Event-Id` or `X-GitHub-Delivery` header is sent once in 24 hours per source. Without a header, every request is a new event, because two real events can have the same body. The signed [Slack route](../apps/web/agent/channels/slack.ts) passes original human messages through a live [owner access check](../apps/web/agent/lib/slack-event-access.ts).
- [Admission](../packages/db/src/event-triggers.ts) serializes a workspace's count and insert in one transaction. A sliding minute holds at most 240 events per source, independently of fan-out. At most 240 live runs can be queued or running in a team. Script handlers have tighter per-team sandbox limits: at most 10 queued or running script runs at once and at most 30 script starts per sliding minute. Slack notifications over capacity are skipped. The full payload is passed to Eve as untrusted input. Run rows contain metadata, never the raw body.
- For an agent handler, [dispatch](../apps/web/agent/lib/event-dispatch.ts) starts a fresh Eve session with scheduled-run permissions and the creator's chosen destination. The model evaluates the condition. No calendar occurrence is created. The user message ID in `turnMessageId` links charges to the run through the same [billing anchor](../apps/web/agent/lib/turn-credits.ts) as calendar tasks. The [channel adapters](../apps/web/agent/channels/) verify the recipient before delivery. The reminder tick fails runs still pending after 30 minutes without replaying them. Three consecutive failures pause a handler. A completed run, a script run with nothing to send or resuming clears its failure count. A run skipped because the handler was paused changes nothing on the handler.

### Connected app events

After [webhook setup](deploy/env.md#app-events), `list_app_triggers` returns available accounts and [OOMOL triggers](https://oomol.com/docs/saas-triggers/) for a connectable service. The [chat plan](../apps/web/agent/lib/app-triggers.ts) excludes services requiring manual provider callbacks, validates the catalog schema, offers reuse for matching account, trigger and settings, and pins the grant and plan for approval. A failed save deletes the new remote subscription. If deletion also fails, the reminder tick retries up to five pending deletions per tick using only the project and subscription IDs in `chat_state_cache`. Successful deletion or a 404 clears the entry. OOMOL handles push registration and polling. Its first read sets a starting point. For a periodic digest a scheduled task costs less. After someone adds an account, the service page and the chat [offer example requests](integrations.md#connecting-an-account) for some of these services.

The [receiver](../apps/web/agent/lib/app-events.ts) at `POST /eve/v1/app-events` checks the [signature and account](security.md) before admission. Unrelated events, unknown subscriptions, account mismatches and duplicates return 204. A lost grant or a team account becoming limited records a source error and skips delivery until access returns. Successful admission records the signed envelope ID in `chat_state_cache` for 24 hours, returns 202 and dispatches in the background. Capacity failures return 429 without consuming the ID. The handler receives JSON with `service`, `triggerId`, `createdAt` (Unix milliseconds) and `payload`. No raw delivery is written to run records or logs.

The catalog includes `eventSchema`, the fields available to a script. Gmail sends message metadata without the body. [Agent dispatch](../apps/web/agent/lib/event-dispatch.ts) adds the service, current account label and scope outside the untrusted block and instructs the agent to read missing content through that account. Team runs use team credentials and personal runs use the creator’s access. The [connector policy](integrations.md) still applies. An action requiring approval cannot proceed unattended.

When the last active handler pauses, the subscription pauses. Resuming or adding an active handler restarts it. [Subscription cleanup](../apps/web/lib/app-subscriptions.ts) runs before disconnect, account replacement, member removal, account deletion or team deletion. An expired account keeps its connection row during reauthorization. Starting a reconnect ends the old subscription and pauses all handlers. After checking the selected account, resume a handler in chat or the console. Waka checks the source creator’s access and sharing scope, then creates one subscription from the saved trigger and settings. Other handlers stay paused. A failed local save rolls back the new subscription. Removing the connection entirely keeps the paused handlers for reference and requires a new trigger. A resume without a connection returns 409.

Unavailable remote deletes are queued in the same transaction as local cleanup. The minute tick retries up to five deletions and up to five active subscriptions without an active handler, checking the handler count under the source lock before pausing. The console shows the source and last event. Chat checks live status for up to ten visible subscriptions with a two-second timeout per request.

### Script handlers

A script handler suits frequent events that need filtering, formatting or a fixed notification. Scripts use no model credits. WhatsApp, Telegram and iMessage use a message pair for the recipient check and delivery receipt. [`runEventScript`](../apps/web/agent/lib/event-script.ts) handles each event:

1. It starts a new 1-vCPU [sandbox](../apps/web/agent/lib/script-sandbox.ts) for this event only: a Vercel Sandbox when hosted, otherwise a Docker container from Eve's base image. Team files, connected accounts and server environment variables are not in it. Live runs have the same outbound network access as the chat sandbox; dry-run previews disable outbound network (`networkPolicy: "deny-all"` / `--network none`). Python 3 has its standard library only.
2. It writes the script and the event body as files and runs `python3 -I -B handler.py event.json`. The script reads the event from the file at `sys.argv[1]` or `WAKA_EVENT_PAYLOAD_FILE`, or from standard input. A webhook event is the request body as sent. A Slack event is a JSON message with `channel`, `user`, `text` and `ts`.
3. It deletes the sandbox, whatever happened. If the server stops first, the sandbox ends by itself about a minute after the time limit.

| Script result | Run | Handler |
| --- | --- | --- |
| Exit 0 with output | `completed`. The output, up to 8,000 characters of Markdown, goes to the chosen chat. Webhook and Slack runs keep the first 500 characters. App runs keep only the outcome. | Failure count cleared |
| Exit 0 without output | `skipped`, nothing sent | Failure count cleared |
| Any other exit code | `failed`, with the exit code for apps or the last 1,000 characters of standard error for webhooks and Slack | Failure counted |
| Over 10 minutes | `failed`, with "Script timed out after 10 minutes." | Failure counted |
| Sandbox unavailable | `failed`, with that reason | Recorded as last error; failure not counted toward auto-pause |
| Creator left the team | `failed`, with that reason | Failure counted |

Three failures in a row pause the handler, as for agent handlers. The [web channel](../apps/web/agent/channels/web.ts) checks the creator's membership again before it saves the output, once per run ID. Output of a handler deleted during its run is dropped.

The request that received the event stays open while its script runs. On Vercel, the [pinned Eve patch](../patches/eve@1.24.0.patch) gives the webhook and Slack routes the plan's maximum duration, like web chat. Hobby ends requests at 300 seconds, so a longer script is cut off there and marked failed by the 30-minute check. Each event uses one sandbox, so a burst can reach the plan's concurrent sandbox limit. Those runs fail with "The script sandbox is unavailable."

Creating a script or changing it in chat shows its full source in the approval. Web chat and Slack keep the indentation. Where the source does not fit (about 3,900 characters in Telegram, 3,000 in iMessage and 1,024 in WhatsApp, including the other details), the tool refuses and points to web chat.

## System routines

A team with Slack has two routines that Waka can run on its own, both off until an admin turns them on: Heartbeat, a check-in on stuck work, and Workflow Discovery, a search for repeated work Waka could take over. They are not `Reminder` rows: nobody creates them, and only their pause state can be changed. [`proactive-updates.ts`](../apps/web/lib/proactive-updates.ts) holds the schedule and the pause rules, [`proactive-runner.ts`](../apps/web/agent/lib/proactive-runner.ts) runs them.

### Schedule

The [`proactive-updates`](../apps/web/agent/schedules/proactive-updates.ts) Eve schedule uses the same cron expression as scheduled tasks. Each tick plans active `proactive_routine_state` rows without a next time and runs up to 20 due rows, ten at once.

| Routine | Time, in the team's time zone |
| --- | --- |
| Heartbeat | Monday through Friday at 9:00 and 15:00. Skipped when no person has written since the last run (`organization.lastHumanActivityAt`). |
| Workflow Discovery | 10:00, two business days after the Slack installation, or the next business day when it is turned on later. After one, two, and three or more delivered proposals it waits 5, 10 and 20 business days. A run without a proposal keeps the current gap. |

A due row is claimed by moving `nextEligibleAt` before anything else happens. For both routines, the runner skips any slot more than an hour late. It leaves `lastRunAt` unchanged and makes no model call. An interrupted run is never repeated. Runs without a Slack installation or credits end before the first model call.

`lastHumanActivityAt` changes when a member's turn starts on any channel ([`workspace-activity` hook](../apps/web/agent/hooks/workspace-activity.ts)) and when a person writes in a Slack channel Waka has joined. Scheduled runs, events, bots and people of another company do not count.

### Pausing

| Trigger | Result | Ends |
| --- | --- | --- |
| No admin has turned the routine on | No row. The API reports `not_enabled` | An admin turns it on, which creates the row |
| An admin pauses a routine | `manual`, for that routine | An admin resumes it |
| At most two full Slack members, installed for four days, quiet for three | `quiet_small_workspace`, both routines | An admin resumes it |
| Free plan, quiet for 21 days | Runs are skipped, the state stays active | The next message |
| Free plan, quiet for 84 days | `quiet_free_84d`, both routines | The next message, or an admin |

Paid plans and deployments without billing are exempt from the two free-plan rules. Quiet days count from the last message or from when the routine was turned on, whichever is later. An admin who resumes a routine during a quiet period overrides the pause for the rest of that period.

The runner rechecks the routine before each Slack post or DM, even during a run. If the row is paused or gone, the tool reports a pause and sends nothing.

### The turn

A run is one bounded `generateText` loop ([`bounded-turn.ts`](../apps/web/agent/lib/bounded-turn.ts)), not an Eve session. A session mounts every tool, the team's connected accounts and a sandbox. Here the model gets only the tools passed in, and text it writes outside a tool call reaches nobody.

- **Reading.** [`team-lookup.ts`](../apps/web/agent/lib/team-lookup.ts) offers team tasks, team Docs and public internal Slack channels Waka has joined. The code refuses private, shared and guest channels, DMs, personal tasks and personal files, whatever the model asks for. On an unlisted Slack app, Slack allows about one history read a minute, so a run sees less.
- **Delivery.** Heartbeat sends one message, to a public channel or to an admin's DM. Workflow Discovery sends at most one channel post and five DMs, one for each teammate whose messages the run read. Mentions of a whole channel are removed. A send Slack did not confirm uses up its slot.
- **Limits.** Steps, model cost and time are capped per run. The team pays for the model calls like for a team task.
- **No repeats.** Waka remembers each post for 30 days and shows a routine its own earlier posts, including DMs, which it cannot read back from Slack. A check-in raises a matter again only when something new has happened, and a proposal is not repeated.
- **Replies.** When someone replies to it, [`instructions/proactive.ts`](../apps/web/agent/instructions/proactive.ts) adds the remembered post to the conversation history and, for a proposal, tells the model to ask about open details before it creates anything. Creating a task still needs approval.

### API

`GET /api/orgs/{orgId}/proactive-routines` returns both routines to members. `PATCH /api/orgs/{orgId}/proactive-routines/{kind}` with `{ "action": "pause" }` or `{ "action": "resume" }` needs an admin. Admins can also pause and resume them [in chat](agent.md#settings-from-chat). The console shows them under Scheduled tasks → **System routines** ([system-routines-view.tsx](../apps/web/components/system-routines-view.tsx)).
