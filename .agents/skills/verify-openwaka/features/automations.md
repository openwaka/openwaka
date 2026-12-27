# Automations (schedules and event triggers)

Automations unify scheduled tasks and event-triggered workflows into a single list at `/reminders`, letting team members filter, search, inspect, create, pause, resume, redirect, and delete automations from one interface.

## Sub-features

- `automations-list-filters` displays schedules and event triggers together in list `"Automations"` with status tabs (`All`, `Active`, `Failing`, `Paused`, `Cancelled`), trigger filter (`All triggers`, `On a schedule`, `On an event`, `System routines`), creator filter, sort, and searchbox `"Search automations"`.
- `automations-create-schedule` creates a scheduled automation via `"New automation"` → `"On a schedule"` tab and renders it in the list.
- `automations-create-event` creates a webhook event automation via `"New automation"` → `"When something happens"` tab (preserving typed title/instructions across tab switches) and displays `"Open setup link"`.
- `automations-manage` pauses, resumes, changes result destination, regenerates setup links, and deletes automations via the row `"More actions"` menu.
- `automations-calendar` switches to the `"Calendar"` tab showing only scheduled runs (excluding event triggers).

## How to get to it (user POV)

- Click `Automations` in the primary left sidebar.
- Navigate directly to `/reminders`.

## Driving it with verify-openwaka

Preconditions:

- Local stack is running (`verify.mjs launch`) and `verify.mjs doctor` returns `ok: true`.
- User is signed in to an active team.

- **Open Automations.** Navigate to `<webUrl>/reminders`. Expect heading `"Automations"` and button `"New automation"`.
- **Validate empty submit.** Click `"New automation"`, then click `"Create automation"` without filling fields. Expect validation message `"Enter a title (at most 60 characters)"`.
- **Create a schedule.** Fill `"Title"` with `"Pipeline review"` and `"What should Waka do?"` with `"List the deals that did not move this week."`. Confirm tab `"On a schedule"` is selected and click `"Create automation"`. Expect button `"Open Pipeline review"` in list `"Automations"`.
- **Create an event automation.** Click `"New automation"`, fill `"Title"` with `"Large order alert"` and `"What should Waka do?"` with `"Send me orders over $500."`, switch to tab `"When something happens"`, confirm `"Title"` still equals `"Large order alert"`, and click `"Create automation"`. Expect `"Large order alert"` at the top of the list with link `"Open setup link"` and text `"When a webhook arrives"`.
- **Filter and search.** Use combobox `"Filter by trigger"` to select `"On an event"` (expect only `"Large order alert"`), then `"On a schedule"` (expect only `"Pipeline review"`), then `"All triggers"`. Type `"Pipeline"` into `"Search automations"` and confirm filtering, then clear it.
- **Pause, resume, and confirm persistence.** Open `"More actions"` on `"Large order alert"` → click `"Pause"` (expect toast `"Paused “Large order alert”"` and reload persistence), then `"More actions"` → `"Resume"` (expect `"Resumed “Large order alert”"`).
- **Delete with confirmation.** Open `"More actions"` on `"Large order alert"` → `"Delete"` → inside `alertdialog`, click `"Delete"`. Expect dialog to close and `"Open Large order alert"` to detach from the list; reload to confirm deletion persisted.
- **Automated full coverage (optional).** Stop the local verification stack first (`verify.mjs stop`) or use a separate worktree, then run `WAKA_E2E_BROWSER=firefox pnpm e2e web-automations --report` to also cover partial-list 500 resilience, destination changes, deleted Slack channel handling, and mobile/Chinese/German responsive checks.
- **Proof.** Save screenshots (`automations-created.png`, `automations-filtered.png`, `automations-paused.png`, `automations-deleted.png`) plus ARIA/DOM snapshot and `pageErrors: []` under `.e2e/verify-<runId>/artifacts/automations/`.

## Gotchas

- The URL path is `/reminders`, even though the visible navigation label and page heading are `"Automations"`.
- Creating a webhook event trigger shows its one-time `"Open setup link"` inline; filtering the list and clearing the filter must keep the generated link visible until page reload.
- In `"When something happens"`, switching from `"Agent"` to `"Script"` changes the description field label to `"What does the script do?"` and requires a script body before submit.
- Event triggers have no `"Run ... now"` button and do not appear on the `"Calendar"` tab.
