# Skills

A skill is a short written procedure that teaches Setall how your team does one kind of work: when to use it, the steps, how numbers are defined, what the output looks like. Skills follow the [Agent Skills](https://agentskills.io) format, so a folder written for another tool usually works here too.

| Skill source | Where it lives | How the team manages it |
| --- | --- | --- |
| Team | `/team/skills/<name>/` in team storage | Admins manage these packages in chat or on the Skills page. |
| Plugin (when enabled) | Separate archive for each installation | Admins control the package as a whole. Members can call its skills like other team skills. |
| Built-in | [Agent code](../apps/web/agent/skills) | Changes ship with the application. |
| Setall-provided | [Repository packages](../skills) | Members can browse and export available packages on the Skills page. Admins can toggle them or copy them to a team skill. |

## Personal context

Each member edits Markdown in [Profile → Personal context](../apps/web/components/account-context.tsx) at `/account?tab=context`. Cancel discards the draft. Saving an empty editor clears the notes. The [GET and PUT endpoint](../apps/web/app/api/orgs/%5BorgId%5D/personal-context/route.ts) uses the session user and verified organization membership, including for admins. Responses are private and uncached. Writes require the SHA-256 revision returned by GET (null for a new file). A concurrent edit returns 409. The file limit is 16 KiB of UTF-8, and the editor counts bytes the same way.

[Storage](../apps/web/lib/api/personal-context.ts) writes plain Markdown to `/profile/context.md` in the user-scoped filesystem for this team (`/member/profile/context.md` in the member’s own shell). The Skills API, command menu, exports and usage counts exclude these notes. Writes compare the digest and use a conditional object write to guard against races.

[Personal instructions](../apps/web/agent/instructions/personal-context.ts) load only the current verified speaker’s notes on Web, linked WhatsApp, Telegram, iMessage, internal Slack and internal Teams. A scheduled run of a personal task loads its owner’s notes, because it reports to them alone. They join the conversation history when they change, so the system prompt keeps its prompt cache. In a shared channel or group DM a new speaker counts as a change, so the newest block is always about the current speaker. It names their Slack or Teams user ID. In Slack this matches the sender of the message. Teams keeps a separate conversation for each sender. A speaker without notes gets a block that says so. When notes cannot be read or the room turns external, a notice says that no notes apply. Older blocks stay in the history that later turns read, and compaction can carry them into its summary. Only the text next to them keeps Setall from using or disclosing them, or copying them to shared memory, files, tools or messages. No code enforces it. [S54](../apps/web/evals/slack/S54.eval.ts) checks this with a real model. External, guest and unverified rooms, introductions, team tasks and runs started by an outside event get no context. Concurrent dynamic definitions [share one membership lookup](../apps/web/agent/lib/chat-audience.ts) per turn. [User settings](../apps/web/agent/tools/user_settings.ts) checks membership, audience and account again before `remember_context` adds one preference of up to 1,000 characters without approval. For an explicit change, the model can select a standalone bullet by its reference, scoped to the team, speaker and exact line. Separate changes in the same turn keep their references. A single conditional save replaces it in place. A stale selection fails without appending. The model decides whether a request is lasting and unambiguous, and is instructed to repeat the old wording only in private. Duplicate lines do not trigger writes or analytics. No action returns existing notes.

## Overnight refinement

Eve discovers the [hourly handler](../apps/web/agent/schedules/skill-refining.ts) under `agent/schedules/`. [Refinement](../apps/web/agent/lib/skill-refining.ts) atomically claims each workspace’s local date from 01:00 inclusive to 05:00 exclusive, using UTC if no team time zone is set. One `chat_state_cache` row under `skill-refine:` holds the workspace ID and last claimed date. Organization deletion clears it. Interrupted runs wait until another night.

A per-file SHA-256 digest in `chat_state_cache` under `skill-refine-file:` skips unchanged content on later nights. Only a successful rewrite marks the digest as written. Profile shows its timestamp while the content still matches. Team and account deletion clear the corresponding cache entries.

Each changed personal file over 3,000 bytes and enabled shared manifest over 4,000 bytes gets a separate model request without chat history, tools or delivery. When billing is enabled, the balance and low-balance lease gate each request. Reported model use is charged even if the edit is rejected, without sending alerts. Only a shorter nonempty document can replace the same file version. Profile notes stay plain Markdown. Team manifests must remain valid with their original YAML header. Managed packages are excluded.

## Format

A skill is a folder with a `SKILL.md` at its root and any supporting files (`scripts/`, `references/`, `assets/`, other text or binary files).

```markdown
---
name: weekly-sales-report
description: Summarize last week's sales, refunds and best sellers. Use when someone asks for a sales report.
---

1. Pull the orders for the date range ...
```

`SKILL.md` starts with YAML frontmatter, then the instructions for the model. The checks live in [skill-file.ts](../packages/db/src/skill-file.ts):

| Field | Rule |
| --- | --- |
| `name` | Required. 1 to 64 lowercase letters, digits and single hyphens, not starting or ending with a hyphen. Must equal the folder name. |
| `description` | Required, at most 1024 characters. This is what the model reads to decide whether to load the skill, so say what it does and when to use it. |
| `license`, `compatibility` (at most 500 characters), `metadata` (string values), `allowed-tools` (space-separated string or array of strings) | Optional |

Extra frontmatter fields and non-string metadata entries remain in the source file. The import preview and detail page list their names. A space-separated string in `metadata.waka-connectors` declares providers such as `gmail shopify`. Setall checks the current member’s visible personal and team accounts each turn. A missing provider prompts setup in Integrations. Expired or reconnecting accounts prompt reconnection unless another visible account is active. `SKILL.md` can be at most 64 KB; longer material belongs in `references/`. When `allowed-tools` is set, the loaded skill ends with "This skill requires: ...", so the model reports a gap if one of those tools is missing.

A folder that is not a valid skill (missing or invalid `SKILL.md`, bad name) is not offered to the agent and not shown on the Skills page.

### Off

A file named `.disabled` in a skill's folder (`/team/skills/<name>/.disabled`, any content) turns the skill off: the agent is not given it, and its files stay. The Skills page still lists it, marked Off. The marker is not one of the skill's files: the page does not show it, the ZIP download leaves it out, and an upload skips it like any dot-file. Removing the file turns the skill on again. See `SKILL_DISABLED_FILE` in [skill-folders.ts](../packages/db/src/skill-folders.ts).

### Reserved names

Built-in skills own their names, and a team folder with the same name is ignored:

| Name | Purpose |
| --- | --- |
| `skill-creator` | Adds, changes, removes, installs and exports team skills from chat |
| `aisa` | How to use the built-in AIsa data tools. The skill is always listed; the tools it points at need `AISA_API_KEY` (see [agent.md](agent.md)). |
| `site-with-login` | Starter and publishing workflow for [Sites with sign-in](architecture.md#sites-with-sign-in) in verified internal chats on enabled teams. |

The names and descriptions are in [builtin-skills.ts](../packages/db/src/builtin-skills.ts).

## Team skills at a turn

[team.ts](../apps/web/agent/skills/team.ts) resolves the current team skills when Eve builds a model call. It lists the folders under `/team/skills/` in the team's storage, validates each `SKILL.md` ([team-skills.ts](../apps/web/agent/lib/team-skills.ts), [skill-folders.ts](../packages/db/src/skill-folders.ts)), skips skills that are off, and hands Eve each other valid skill with its description, its instructions and every other file of the folder. Eve puts the names and descriptions in front of the model, and the model loads one with `eve__skill` when the request matches; the supporting files are then available in the sandbox next to it. Eve receives supporting files as bytes. Their contents stay out of the session memo, so even a package larger than Eve’s 1 MB memo limit can load. The turn memo keeps the enabled skill descriptions, instructions, connector guidance, and asset paths and etags. Steps on a warm worker reuse the matching file bytes from its bounded object cache. A cold worker fetches the listed version and skips a package if an asset has changed. An unusually large index (256 KiB or more) is re-listed to stay within the workflow limit. The next turn sees edits and account changes.

Built-in and team skills omit connector hints and log a warning if the account lookup fails. An unavailable lookup does not indicate a missing connection. Tool access checks still apply.

The same files are the ones the console shows: a skill has no table, version or owner record.

## Request a skill by name

Start a Web, WhatsApp, Telegram or iMessage message with `/skill-name`, followed by an optional request. For example, `/weekly-sales-report summarize last week` asks Setall to load the skill with `eve__skill` before answering. In Slack, start with a mention of the Setall bot, as in `@Setall /weekly-sales-report summarize last week`. Previously copied commands starting with `@Waka` still work. In Slack Connect, outside participants and their scheduled tasks cannot load team-created skills, either automatically or by command. Built-in and Setall-provided skills remain subject to their own access rules. The Web composer suggests available names as you type. Click one or use the arrow keys and Enter to insert it, then write the request and send.

The Skills page has a button for each [connected chat app](../apps/web/components/skill-channel-links.tsx) of the member. WhatsApp and Telegram open with the command typed in. A Slack link cannot carry text, so **Use in Slack** shows the message, copies it and opens the direct message. The text starts with `@Setall`, because Slack refuses to send a message that starts with a slash.

In Web chat, the [command menu](../apps/web/app/api/orgs/%5BorgId%5D/skill-commands/route.ts) puts `/usage` first for admins. [Dispatch](../apps/web/agent/lib/skill-command.ts) uses the authenticated role to request `usage_balance` with an optional follow-up and a credits-only summary. This takes precedence over a shared `usage` skill. Other members and channels retain the shared command.

Other commands must match a registered built-in, enabled team skill or enabled managed skill available to this team. Unrecognized commands pass through as ordinary messages. Telegram handles its existing `/start` account-linking command first.

## Creating and changing skills

### In chat

An admin can ask Setall to make a skill from a conversation ("turn the way we just did this into a team skill", or "we all do it this way from now on"), change one, delete one, install one from a ZIP they sent or a public repository link, or send one back as a ZIP (WhatsApp only). The agent loads `skill-creator` and works on `/team/skills/<name>/` with its ordinary file tools. The rules it follows, from [skill-creator.ts](../apps/web/agent/skills/skill-creator.ts):

- Keep how the team does a kind of work in the skill for that work and not in [memory](agent.md#conversation-memory). An admin sees the content and agrees before it is written. A member's version is submitted as a draft, and Setall says that it does not apply yet. An organization memory entry that contradicts the skill keeps applying until the skill is published. Then it is pointed out where Setall can change that memory, and deleted only after a yes.
- Ask before overwriting a name during creation. Put connector calls in the instructions via `connector_*` tools and declare their providers. To customize a managed skill, work on a newly named team copy.
- Draft skills written in chat in the session workspace, test scripts on sample input, then publish by writing the folder. Small edits keep using the file tools.
- For research, audits, shortlists and reports, build the data files on disk and publish a structured Setall Doc by default, regardless of item count. Pass the workbook or CSV paths in the `attachments` of `publish_doc()` and link to the Doc in chat. Do not also call `send_file()` in chat by default. Use `send_file()` only for “no doc”, “file only”, an explicit request for the file in chat, or if `publish_doc()` fails, is unavailable, or returns `requesterCannotOpenTeamDoc: true`. For “no doc” or “file only”, skip the Doc and send the files in chat unless excluded. “No file” skips building and attaching files but keeps the Doc unless excluded. “Chat only” skips both.
- For an archive or repository holding several skills, ask which one to install, and install only that one.
- Share a skill by zipping its folder and sending it with `send_file`, which works only in WhatsApp; elsewhere the console's download does the same.

For an outside ZIP, folder or repository, `skill-creator` directs the model to unpack and inspect it in the session workspace, then call `workspace_settings` with `install_team_skill` and `path`. This admin action always shows a native approval card, independent of approval mode. It reuses the submission draft reader, hidden-character handling and bounded listing. The card shows purpose, files with scripts marked, declared connectors, masked personal data, removed invisible characters and any replacement or Setall-provided name. Scripts come first in the list, and a line that is never shortened gives their number. Long lists say how many files are omitted. Approval pins the sanitized file digest, removed-character counts and current team-skill revision. Execution checks the role and plan again and calls `importSkillForOrg` with the reviewed revision, preserving overwrite backup and the on/off setting. A changed draft or target requires fresh approval; denial changes no team files. Non-admins are directed to draft submission. Only verified interactive internal chats offer the action.

This is an enforced action contract, not a storage-level import lock: an admin's ordinary file tools can still write `/team/skills`. The skill's instructions select the reviewed path for outside packages. Cancelling does not install anything or create a submission; the unpacked session draft remains.

Only a current admin in a verified internal, interactive chat can write to `/team/skills`. Shared external channels, unverified chats and automated turns have no write access, even if the admin set up the task. The existing read rules and nightly [skill maintenance](../apps/web/agent/lib/skill-refining.ts) stay the same. When a write is refused, the model suggests asking an admin or saving a private draft under `/member`. Where the member can [submit a draft to the admins](#a-members-draft), the refusal says that first. The check is `canChangeTeamSkills` in [workspace.ts](../apps/web/agent/lib/workspace.ts), which looks up the member's current role on each call, and it is enforced in two places:

- `write_file` and `edit_file` go through `withWorkspace`, which refuses a path at or under `/team/skills` with "Only an admin can change team skills. …" before the file is touched.
- On Vercel the sandbox's S3 credentials deny writing and deleting under `{orgId}/team/skills/` unless the same chat and admin checks pass (`teamSkillsWritable` in [sandbox-credentials.ts](../packages/db/src/sandbox-credentials.ts)), so `bash` (`rm`, `mv`, redirects) fails there too. A change in write access remounts the spaces with new credentials on the next tool call.

### A member's draft

A member who is not an admin can hand a finished draft to the admins from any verified internal chat. Nobody on the team can use it until an admin publishes it.

The flag `skill-submissions` turns this on per team and is off by default. Set [`WAKA_FLAG_SKILL_SUBMISSIONS`](deploy/env.md#model-and-agent) or target the team in Vercel Flags. While it is off, `submit_team_skill` refuses a member before anything is stored and tells the model to send them to an admin. The tool's description is the same either way, because it is part of the cached prompt. Turning the flag off does not strand anything: admins can still publish or return the drafts already waiting. The [user manual article](../knowledge/manual/skill-submissions.md) says that an installation may not offer this yet.

1. `workspace_settings` with `submit_team_skill` reads the draft folder from the chat's workspace, applies the [import checks and limits](#in-the-console) and shows the member an approval card: name, purpose, files, any personal data found, and the admins who will get it. Characters that show nothing or change the reading direction are removed from the text files, except where emoji or a script such as Persian or Hindi needs one ([`removeHidden`](../apps/web/lib/api/skill-submissions.ts)). The card lists how many were removed from each file, and the files in the workspace stay as they are. One in a file name, or written as an escape in the description, is refused instead. A draft that changed after the card needs a new approval. An admin has nobody to ask, so Setall publishes their draft directly.
2. Approval freezes the files as `{orgId}/meta/skill-submissions/{id}.zip` and adds a `skill_submission` row. A newer draft of the same skill by the same member replaces the one still waiting.
3. [Every admin is told](../apps/web/agent/lib/skill-review.ts): a card in web chat, and a card in their Slack DM or private Teams chat where Setall can reach them there. An admin reached in neither gets an email. If telling them fails, the draft still waits on the Skills page.
4. An admin publishes it or returns it with a reason of up to 500 characters, on a card, on the Skills page under Waiting to publish, or in a direct chat with `review_skill_submission`. The role is read again at that moment. In verified internal shared rooms, `list_skill_submissions` returns only submission names, status and links to the Skills page, omitting draft text and return reasons.
5. The first decision counts. The row is locked until the skill is written, so a second admin is told who decided. Every other card loses its buttons and names the admin and the outcome. The card of someone who is no longer an admin loses the draft too, but does not say who decided or why.
6. The member gets the outcome, with the reason quoted, in a private chat on the app they submitted from. If that fails, it goes to web chat and email. That includes a WhatsApp message that Meta accepts and refuses in a later status, because the member last wrote more than 24 hours ago.
7. A draft submitted from a thread in an internal Slack channel also gets one line in that thread: published, published but switched off, or returned. It names neither the admin nor the reason. The member's private message then links back to the thread, if they can still open the channel. Setall keeps the thread sealed for 90 days, with the admins' cards, and removes it before it posts, so a line is never sent twice. Nothing is posted when the draft was replaced, the member left the team, or the channel is archived, has people from outside or no longer has Setall in it. Drafts from a direct message, a group DM or another app are answered only privately.

What an admin reads is what gets published: `SKILL.md` as written, frontmatter included, the full text of every other file, and the changed lines when the team already has a skill of that name. `SKILL.md` is never rendered for review, because a rendered page leaves out text that the model still reads. The admin is also told when the team's current skill is switched off, which publishing does not change, and when the name is that of a skill Setall provides, which the team's version then replaces. A broken team folder of the same name blocks publishing until it is repaired or deleted. Publishing requires the team's skill to be the one the admin compared with. If it changed since, the admin sees the new comparison and decides again. Slack and Teams cards that cannot hold everything say so and link to the Skills page. So does the confirmation in a direct chat, which is cut to [the app's length limit](../apps/web/agent/lib/settings-approval-copy.ts), and the member's own card says how many files it leaves out. A click on a Teams card whose record is gone gets a reply with a link to the Skills page. Setall also lists email addresses and phone numbers left in the draft, masked, with file and line. This is a pattern check. It does not find names, and it does not block publishing.

In the plugin preview, [Your submissions](../apps/web/components/skill-directory.tsx) lists the signed-in member's pending copies in this team. Its [read-only endpoint](../apps/web/app/api/orgs/[orgId]/skill-submissions/mine/route.ts) lists IDs, names and submission times. Opening an ID reads the frozen package and checks that it is still pending for this author before returning file names, sizes and up to 2 MiB of text. Team comparisons, downloads and review actions stay with admins. The viewer checks the list again before showing a delayed response and while open. The list also checks again when the window regains focus. If a submission disappears, the page refreshes the team list and clears the cached copy for that name, even when the author never opened the draft. The last displayed list of IDs and skill names stays in the member’s team cache. Leaving the page during a refresh or receiving an error preserves that list for comparison on return. The team skill link opens the published version.

The frozen files are deleted with the decision. The row stays with the team so that older cards keep reading their state from it. When the member leaves, admins can still publish the draft. [Service](../apps/web/lib/api/skill-submissions.ts), [chat actions](../apps/web/agent/lib/skill-submission-changes.ts), [cards](../apps/web/agent/lib/skill-review-cards.ts), [tests](../apps/web/agent/lib/skill-review.test.ts)

### In the console

Admins can approve `toggle_team_skill` in chat. It rechecks the skill’s modification time and uses the same [storage operation](../apps/web/lib/api/skills-api.ts) as the page. Built-in skills use `toggle_managed_skill` even when a team skill has the same name.

On [My preferences](../apps/web/components/my-preferences.tsx) (`/skills?tab=preferences`), the [read-only route](../apps/web/app/api/orgs/[orgId]/my-preferences/route.ts) checks session membership and returns only the caller’s personal [memory](agent.md#conversation-memory) and profile notes in this team. Eve scopes memory by member ID, profile files by user ID. Missing files are empty, a failed source returns null, and disabled storage has its own state. The view shows memories as plain text and the notes as Markdown, as Profile does, without caching them in the team catalog. Profile edits and chat memory tools are unchanged.

With plugin preview, the [Skills home](../apps/web/components/skill-directory.tsx) replaces the tree with a single list. Members filter by team, installed plugin or built-in. Search matches file paths in team and built-in skills, including disabled ones. A plugin skill opens its own summary and links back to the installation. Only admins see the team review queue, Add skill and read counts for up to five recently read team skills. Counts measure reads, not completed runs. The [published team overview](../apps/web/components/team-skill-overview.tsx) keeps the main navigation. It shows declared accounts, instructions and files. **Try in chat** opens a separate tab in this team with the command filled in. It leaves the original tab’s draft alone. A disabled skill has no trial or chat app links. Direct file links and submissions keep their tree.

On a team skill, **More actions → View source** opens the [source dialog](../apps/web/components/skill-source-dialog.tsx) at `SKILL.md` with the full header. Members can select a file, copy text and download the published ZIP. Admins can also edit text. The [editor](../apps/web/components/skill-file.tsx) uses the same version check as a direct file link. Closing or changing files with unsaved edits asks first. Saving locks the draft and file choice until the request completes. A conflict leaves the draft available to copy before reloading. Direct links such as `?file=SKILL.md` open the full file page. Its breadcrumb returns to the overview.

The [skill compiler](../apps/web/scripts/build-managed-skills.mjs) extracts cards for chat and the gallery and a separate list of steps for the skill overview. The complete articles stay on the public pages.

The [built-in overview](../apps/web/components/managed-skill-overview.tsx) uses the published playbook for its purpose, examples and steps, or the packaged instructions when there are no steps. An example opens an unsent request in a new chat tab for this team. A same-name active team skill takes the place of the trial. **More actions** opens the original file with its header, downloads the ZIP or copies the page path with `?source=managed`. Only admins can create a named team copy or switch the original on or off. File links retain the source, including `?source=managed&file=SKILL.md`.

Without the preview, the Skills page (`/skills`, `apps/web/app/(app)/(workbench)/skills`) lists a team's skills in a tree with search over names and files, and opens one skill at a time. Everyone can browse the playbook gallery. Admins can upload skills, open a teaching draft in chat and see Skill usage. Only admins receive counts on skill details and the five most recently read team skills in `recent`, ordered by last use. The [successful load hook](../apps/web/agent/hooks/skill-usage.ts) counts a skill once per turn. The page's logic is in [skills-api.ts](../apps/web/lib/api/skills-api.ts) and [skill-upload.ts](../apps/web/lib/api/skill-upload.ts).

| Action | Who |
| --- | --- |
| Browse team and provided skills, read `SKILL.md` and other files, download a skill as `<name>.zip` | Any member |
| Import a skill from a ZIP, folder, or public GitHub repository | Admins |
| Read a pending copy you submitted in plugin preview (`GET /api/orgs/{orgId}/skill-submissions/mine`, optional `?id=`) | Its author in the current team |
| Read the review queue, download, publish or return a [member's draft](#a-members-draft) (`GET /api/orgs/{orgId}/skill-submissions`, `POST /eve/v1/skill-review`) | Admins |
| Edit a text file of a skill | Admins |
| Turn a skill off or on | Admins |
| Delete a skill | Admins |

Apart from the original SKILL.md in preview, Markdown files render as documents. Other text files open as code. Binary files are download-only. A skill that is off has an Off badge in the tree and a band on its page; members see the same, read-only.

**Off and on.** The "More actions" menu on a skill's page turns it off or on at once (`PATCH /api/orgs/{orgId}/skills/{name}` with `{ enabled }`), which writes or removes the [`.disabled` marker](#off). If creating the marker would exceed the workspace path limit, the API returns 413, keeps the skill enabled and emits no change event. On success the toast offers Undo, and admins can turn a skill back on from More actions. The file view also offers Turn on in the notice. The change applies from the agent's next turn.

**Delete.** "Delete skill" in the same menu asks for confirmation, then removes the folder and every file in it (`DELETE /api/orgs/{orgId}/skills/{name}`) and returns to the Skills home. It cannot be undone.

**Import.** Pick a ZIP or folder, or enter a public HTTPS GitHub repository or directory URL. When a repository has multiple skills, choose one directory. Malformed URLs and invalid path encodings return `400 invalid_input` with the accepted URL format. The GitHub preview records the exact commit. Choosing a directory and confirming the import use that commit even if a branch moves or disappears. A nested skill is a separate choice. Files are fetched with their original Git names. The selected package uses the same Unicode-normalized paths and duplicate checks as an uploaded folder. See [skill-github.ts](../apps/web/lib/api/skill-github.ts).

Successful web imports open the team skill detail. There and on built-in skill details, [Accounts for this skill](../apps/web/components/skill-accounts.tsx) resolves declared providers against the member’s visible catalog and [Integrations](integrations.md). The account list refreshes on return. A social account and an ad account on the same platform are distinct. Only an admin can start a dedicated platform sign-in. Reconnect targets the single expired account of the requested kind. Multiple matches and legacy app sign-ins open the platform page for selection. Ordinary apps follow the existing account page, including team setup where needed. Unknown names remain text. A failed lookup offers retry and does not imply the account is missing. Connecting is optional and never part of import.

Before confirmation the dialog shows the skill's name, description, files, ignored fields, declared connectors, and skipped files. It flags files under `scripts/`, files marked executable in the ZIP or Git tree, recognized script extensions, and files starting with a shebang (`#!`). This list helps admins inspect a package. Instructions in `SKILL.md` can also ask Setall to run commands.

The separate [preview component](../apps/web/components/skill-import-preview.tsx) takes the parsed dry-run result and lists every file in a scrolling area, with the scripts right after `SKILL.md`. Each file opens as source through the same viewer as member drafts, including `SKILL.md` frontmatter, comments and HTML as text only. The dry run returns the exact bytes decoded as UTF-8, with a 2 MiB budget for JSON-encoded file text, spent on `SKILL.md` and scripts first; binary files and files beyond that budget have explicit notices instead of partial content. Uploaded files stay in the browser until confirmation; GitHub previews and confirmation use the pinned commit. Preview and cancel write nothing to team storage.

| Limit | Value |
| --- | --- |
| ZIP size | 4 MB |
| Files per skill | 100 |
| One file | 1 MB |
| Whole skill | 5 MB |
| `SKILL.md` | 64 KB |

- The upload must hold exactly one skill: `SKILL.md` at the top level, or at the top level of the one folder that holds everything. Several skills in one archive are refused.
- The skill's name is the `name` in `SKILL.md`, and it becomes the folder name. A matching team skill requires explicit confirmation to replace all its files. Its on/off setting is preserved. A folder that is not a valid team skill, or a built-in name, cannot be replaced by an import.
- Dot-files and dot-folders, `__MACOSX`, `.git`, `node_modules`, `__pycache__`, `.pyc` files and symlinks are skipped and reported. Files under `scripts/` and files marked executable in the ZIP or Git tree are stored as executable.
- The server backs up an existing package in memory (up to 5 MB), writes the incoming files with `SKILL.md` last, and removes obsolete files and directories. If a path changes between file and directory, the old path must be cleared first. A failed write restores the original contents and modes. A successful replacement cannot be undone.
- A simultaneous console change to the same skill returns a conflict. Each storage write is separate, so a reader can see an overwrite in progress.
- An imported skill joins the team only after the admin reviews the preview and confirms. There is no separate platform review.

**Edit.** An admin can edit any text file of a skill (up to 1 MB). The file is saved only if it has not changed since it was opened; otherwise the editor reports a conflict and offers to copy the edit and reload. Saving `SKILL.md` re-runs the format checks, including that `name` still matches the folder. The editor cannot add or remove files.

**Download.** `<name>.zip` holds the folder under `<name>/` with file modes preserved, up to 64 MB.

The page's data hooks are [use-skills.ts](../apps/web/lib/use-skills.ts) and [skill-upload-source.ts](../apps/web/lib/skill-upload-source.ts); the file viewers are in [skill-viewers.tsx](../apps/web/components/skill-viewers.tsx).


## Plugin package preview

The internal preview endpoint is off by default. With `plugin-preview` enabled for the team, an admin can inspect a ZIP or a public GitHub repository or directory via `POST /api/orgs/{orgId}/plugins/preview`. Preview does not write files, execute scripts, or open connections.

The [install dialog](../apps/web/components/plugin-import.tsx) points to the public folder or ZIP contents when nothing matches. An API or MCP address belongs in the corresponding Add plugin menu item. Service domains and the data needed for a call are explained before installation, including when a choice is collapsed. New services start with external access off. Packages without services have no service notice.

- Send a multipart `zip` (up to 4 MB) or `github` URL. The response distinguishes plugins, individual skills for the existing importer, and empty sources. For a large collection, request the next page with the returned `next` offset as `offset` and the same ZIP or the returned `github`, `commit` and `branch` (send an empty branch for a fixed revision). The commit also pins future confirmation.
- To read a skill, submit the same source plus the reviewed directory, fingerprint and skill name in `skill`. [The reader](../apps/web/lib/api/plugin-preview.ts) only returns the accepted skill's instructions and original `SKILL.md`. The summary stays small. A changed source requires another preview. The [dialog](../apps/web/components/plugin-import.tsx) keeps selections and shows links and images as text, without visiting publisher sites.
- Each directory with a manifest is a separate package, limited to 100 files, 1 MB per file and 5 MB in total. Shared references belong to the package. A nested package owns its own files. One invalid package does not hide other previews.
- Validate the standard [manifest](https://agent-plugins.org/plugin-authors/manifest) locally for 1.0.0 and 1.1.0. A root manifest declaring the standard schema namespace takes priority even when invalid. Unrelated metadata files do not define a package. Use the alternate dot-directory layout only when there is no standard manifest. Ignore and report unknown top-level metadata.
- Show direct child skills, script paths, and remote service names and domains. Keep invalid components separate and identify unsupported hooks and local programs. The alternate format accepts direct service maps and wrapped maps. Only the presence of OAuth is shown. Server headers, full connection URLs, login parameters and file bodies stay out of the response. If a repository moves, the preview resolves its canonical name by numeric repository ID before pinning the commit.

## Installed plugin packages

The same team flag and admin check guard `/api/orgs/{orgId}/plugins`. Installing a package makes its accepted skills available on the next eligible turn. Installation never starts servers, runs scripts or grants access to services.

- To install one valid preview, POST the same ZIP or the returned GitHub URL, commit and branch as for pagination, plus the chosen `directory` and `fingerprint`. The server revalidates the selection. A changed source or directory returns 409. Reinstalling an existing name is refused. Use the separate update flow below to replace it.
- GET lists installations, the exact command for each skill and up to five recently used plugin skills with their load counts. PATCH with the installation `id` and a boolean `enabled` switches the whole package off or on. Disabled packages still count towards the team limit of 300 files and 10 MB across packages.
- DELETE with the installation `id` marks it disabled and pending removal before deleting its current and retained archives. Retry with the same ID after an interrupted removal. A request referring to an old installation cannot remove its replacement.
- The team object store holds a separate immutable ZIP per installed revision under `meta/plugins/`. It contains the selected package and its shared files, excluding symbolic links and nested packages. Conditional writes to `meta/plugins.json` publish the list. Refresh after a concurrent change.

### Plugin service ownership

Each supported HTTPS declaration gets a disabled, team-only [MCP record](../packages/db/src/plugin-services.ts). The package cannot supply login credentials. The importer ignores package headers and OAuth configuration and skips URLs with embedded user info or recognized credential parameters. The preview still shows only names and domains. Setting up a standalone service never claims a plugin record.

- The pair `pluginInstallationId` and `pluginServerName` identifies the installation and the declared service within the team. Both are null on independent team and personal connections. Display names receive a numeric suffix when needed.
- The [package index](../apps/web/lib/api/plugin-store.ts) marks services unavailable before changing the set. Reconciliation registers a short-lived marker, checks the published revision outside the database transaction and validates the marker under the installation lock. A successful sync or uninstall invalidates concurrent reads. Only unchanged service names and URLs keep their accounts. A changed URL gets a fresh disabled record, even on the same domain. A failed sync can resume from the current archive on a switch or update. Uninstall disables the installation and removes its service records, authorizations and tool policies before deleting the package.
- [Access checks](../apps/web/lib/api/plugin-service-access.ts) require the team flag and a live, enabled installation. An unreadable index affects only plugin services. New tools start off, including read-only tools. Live Docs require explicit automatic access. The standalone service editor, test endpoint and login cannot act on these records.
- For rollback, turn off the preview and remove plugin-owned connections and policies first. Confirm there are no bound records before running older code that does not check the plugin index. The two nullable columns can remain in place.

### Plugin service sign-in

After a successful installation with supported services, the [installer](../apps/web/components/plugin-import.tsx) offers sign-in for those installations only. It reads the same team catalog as the detail page. The admin can return later. Opening the offer starts no authorization, and a failed catalog load retries the list without installing again.

The [service dialog](../apps/web/components/plugin-service-login.tsx) is available to team admins on the installed plugin. [Service actions](../apps/web/lib/api/plugin-service-admin.ts) take an installation ID and service ID, and look up the endpoint on the server. The team preview flag, current membership and installation binding are checked again before saving. For a registered app on `mcp.box.com`, the dialog also shows the [Box registration steps](https://developer.box.com/guides/box-mcp/setup). The admin chooses access in Box.

1. **Sign in now** starts a fresh OAuth flow, optionally with a registered application's Client ID and Client Secret. A bearer token or single API key header can be used instead. A new sign-in clears the previous credentials and tool choices. For a token or key, listing tools must succeed before replacement. An OAuth callback can save a grant only for the same admin, current request, service and active installation.
2. **Choose tools** lists the service's tools without calling any. Search filters names and descriptions. Bulk controls edit only the matches. Reset sets the matching tools to Off, while undo restores the entire tool list as opened. The total includes hidden rows. Clearing search keeps edits. External access has its own control. Turning off an active service requires a separate confirmation and keeps the login and previous tool settings. A new connection stays off until the admin confirms at least one tool. Each tool starts off unless previously selected. The admin can choose Ask or Auto, subject to the usual approval rules. External access requires the separate team option and starts off. Saving compares the current tool list and settings with what was reviewed and replaces the selections together. A changed list or impact group needs a fresh review. The groups describe provider hints only. A destructive hint takes priority over a read-only claim. An explicit non-read may write, and missing hints mean unknown impact. Groups set neither tool policies nor pricing.
   **New** compares tool names with the complete list from the last confirmed save. The server records that list (including Off and filtered rows) in the existing state cache, keyed by team and service, in the same transaction as the choices. The saved connection version must still match. Automatic OAuth token renewal for the same account keeps that version. A new sign-in or disabling the service invalidates it. The comparison never enables tools. Viewing, canceling, failed saves and turning off a service do not confirm a list. Without a matching record there are no badges. Removing the service or team deletes the record.
   After a successful save, the admin sees whether external channels were included. The [example links](../apps/web/components/plugin-service-login.tsx) open an editable chat draft. They use only built-in translations. No message or tool request is sent. Closing the dialog keeps the saved policy.
3. **Turn off service** keeps the sign-in but stops access, including external access. Review the tools again to enable it. Pausing the entire plugin preserves all its choices. Lost sign-in links go to the owning plugin. Standalone servers keep their own sign-in pages.

### Plugin management in Integrations

The [preview and detail views](../apps/web/components/plugin-catalog.tsx) label privacy and service terms as the publisher’s policies, with the destination domain. The [manifest reader](../apps/web/lib/api/plugin-preview.ts) accepts public HTTPS links from version 1.1.0 and the alternate dot-directory manifest and preserves their section anchors. No site is contacted automatically. Older installations without saved links omit them. See the [client checklist](https://agent-plugins.org/client-implementers/conformance).

Only teams with `plugin-preview` see **Plugins** in place of **Integrations**. The web menu asks for `pluginPreview=1` in the member context. Older clients receive the same fields as before. The route and filters stay the same. **Added** includes the built-in service, connected apps, custom connections and installed packages. Each app keeps its account counts by scope. Separate connections with the same name keep their own links. Search matches the installed package and its list entry, but the result counts once.

On the app page, `GET /api/orgs/{orgId}/plugins/catalog?skillsFor=<service>` lists active skills by `metadata.waka-connectors`. App IDs match directly. For social and ad providers, [the same mapping as skill details](../apps/web/lib/skill-accounts.ts) resolves aliases such as `google_ads` and `googleads`. An installed plugin shows one account requirement per platform and account type. Different names for the same ad platform share a row, but social and advertising accounts stay separate. A combined platform page adds `unified=1` to include both kinds with labels. A single-service page requires the same kind. It uses the current team, built-in and installed skill indexes. Older entries without declarations do not match by name or description. A declaration identifies a service, never a login. The [account list](../apps/web/components/connector-accounts.tsx) retains its existing membership and sharing rules. Plugin details reuse the skill account indicators. Only built-in, translated [examples](../apps/web/components/plugin-examples.tsx) can open a draft in a new tab. The main chat keeps its history. The original tab is untouched.

With an active Gmail account and support for app events, the preview lists three alert drafts above the two regular examples. The first asks about customer complaints. No mailbox is selected and opening a draft creates no automation. Adding an account still shows the one-time suggestions. They replace the separate alert list for the rest of this visit, even after dismissal.

A member can also copy a recommendation link with the team, search term and list ID. It opens the card without sending email or starting an install. The separate email request still requires a click.

**Plugins → Add plugin** lets an admin preview a ZIP or a public GitHub source. The existing API and MCP setup flows are unchanged. For a standalone skill, the same dialog passes the ZIP or pinned GitHub revision to the Skills importer. An admin chooses a directory if needed, reviews the files and explicitly adds or replaces one team skill. Back and cancel leave the team unchanged. This path creates no plugin or service. Preview shows skills, declared service domains and warnings without listing package files. It never connects an account.

A single package needs explicit confirmation. A collection starts with nothing selected. More pages use the same revision. Each selected directory is installed separately, in preview order. If one fails, earlier successes remain installed and the remaining selection can be retried. Uninstall requires confirmation, removes the entire package and leaves scheduled tasks in place.

On the plugin detail page an admin can turn the whole plugin off or on after confirming the effect on the team. The [chat action](agent.md#settings-from-chat) uses the same service. Disabling leaves the package installed but stops new loads of its skills on the next turn. It does not remove previous replies or stop scheduled tasks. Turning it on never connects accounts. An interrupted uninstall must finish before the plugin can be installed again.

Before uninstalling, the admin-only [removal preview](../apps/web/lib/api/plugin-removal.ts) lists installed skills and the actual service records for this team and installation, including saved sign-ins in the removal scope. Standalone connections stay even at the same domain. The web confirmation sends the reviewed revision so an intervening update requires another look.

The preview matches whole skill names and commands in readable, unfinished scheduled task and goal instructions. It omits other members’ personal work and does not query Slack. It returns links by ID and titles, never the instructions. Matches are hints, not a complete dependency list. A failed lookup is flagged separately. Links remain on the Integrations page after removal until dismissed or the page is left. Uninstalling never edits or pauses that work.

Team members can open `/connector?plugin=<id>` to inspect a package. The gated `GET /api/orgs/{orgId}/plugins/catalog` returns display metadata, skill summaries, service names, domains and each service’s local state. The state reflects the current installation and the saved connection, without contacting the provider. An older installation without a matching record needs an update or reinstall. Only admins see service setup controls, a renamed team service, the GitHub revision and packages pending removal. Neither view includes archive contents, server configuration or fingerprints. The full package index and all writes still require an admin. With the flag off the UI has no plugin entry and the catalog endpoint returns 404 to team members.

From Skills or an installed plugin, open the [plugin skill summary](../apps/web/components/plugin-skill-overview.tsx) at `/skills/<name>?source=plugin&installation=<id>`. Both identifiers must match the current team's preview catalog. The page shows the declared accounts, plugin services and member-visible metadata. It does not read the archive or grant file access. The existing plugin URL still opens the whole package.

The [catalog](../apps/web/app/api/orgs/[orgId]/plugins/catalog/route.ts) includes a command only for an enabled installation with no removal or service sync pending and every listed plugin service enabled. It uses the same [namespaced command](../apps/web/lib/api/plugin-store.ts) as chat, including shortening long names. The trial only prefills the command in a new tab for that team. It leaves chat permissions, command resolution and the original draft unchanged.

The list uses the display name when present and can be searched by author. The team catalog also includes the source type (ZIP or GitHub), installation date and [a summary of skipped components](../apps/web/lib/plugin-limitations.ts). The admin link opens the selected directory at the installed revision.

### Recommended plugins

Everyone in a team with `plugin-preview` on can expand recommended packages under **More plugins** in the All tab of Plugins. Their cards sit alongside apps. An installed package replaces its recommendation by list ID. The entries are a [typed list](../apps/web/lib/plugin-list.ts) in this repository, so the page shows them, with search and categories, without asking GitHub or the connector catalog. An icon has to be a file of ours. Without one the card shows the package icon.

- **Install.** Each entry names a repository, a folder and the full commit that a person read. An admin's **Install** opens the usual preview, with `listed=<id>` in place of `github`. The [server](../apps/web/lib/api/plugin-source.ts) takes the source from its own list and refuses the id together with a URL, ZIP, commit or branch. If the list changes between preview and confirmation, the confirmation returns 409 and the admin previews again. When GitHub limits requests or cannot be read, only the preview says so.
- **Updates.** A listed plugin is stored with its entry's id and an explicit null `branch`, so the daily check and chat never move it. When a release of this app names another commit for the entry, the catalog marks the installation as `newer`. The admin then goes through the [reviewed update](#applying-a-reviewed-update), which accepts only the commit in the list. If the files are the same, only the recorded commit changes. A plugin whose entry was removed stays installed at its commit.
- **Same name.** A team can hold one plugin of each name. If an admin added one with the entry's `packageName` by hand, the card says so and links to it, and the list never updates it.
- **Members** see everything but cannot preview or install. **Ask an admin to install** ([route](../apps/web/app/api/orgs/[orgId]/plugins/request/route.ts)) emails up to five admins a link to the entry. It shares the [limit of credit requests](../apps/web/lib/api/admin-request.ts): one request per member, team and plugin every 10 minutes per server process. If no email can be sent, the card names the admins.

To add or update an entry, read every file at the new commit as untrusted text and never run it. Run the preview on that commit and copy the skills and services it accepts. Then change the commit in a pull request together with everything else that differs. The [list test](../apps/web/lib/plugin-list.test.ts) rejects a short commit, a repeated id or name, an unknown category, a missing language and an icon from another server. It cannot tell whether somebody read the files.

### Checking for changes

On a plugin detail page, an admin can [compare the installed files](../apps/web/components/plugin-updates.tsx) on demand. This preview never replaces a package, changes its switch, runs code or connects an account. Members can see the last successful check, any update and the latest failure in the catalog, the detail view and chat settings. They cannot trigger a check.

- The [hourly schedule](../apps/web/agent/schedules/plugin-checks.ts) checks tracked plugins about once a day. Installation, replacement and choosing a branch register a package. Opening the catalog as an admin registers older installations with a saved branch. ZIPs, fixed commits and tags never enter the queue. Turning off a plugin keeps the update check. Turning off the team preview or losing access to the flag service pauses checks without clearing the previous result or extending its expiry. No files are installed automatically.
- The [worker](../apps/web/agent/lib/plugin-checks.ts) claims one batch at a time for up to six installations. It reuses public GitHub responses during the batch. An unchanged tip needs no directory listing or file downloads. It runs GitHub requests for up to 45 seconds, with at most 12 API requests. At 15 remaining requests it stops to leave room for admins. A [rate limit](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api) pauses the batch until the retry or reset time. A 403 for a blocked repository fails only that check unless GitHub also signals a limit or the batch reaches its quota reserve. A failed check can retry on the next hourly run.
- Web, chat and scheduled checks share the [same result](../apps/web/lib/api/plugin-checks.ts) for one installation and archive. A failure keeps the previous answer and time. Each entry expires after 30 days without a refresh. Uninstall and team deletion remove entries. Only a fresh admin preview can produce an approval. The schedule sends no messages, uses no model and generates no user click or check events.

- In a verified internal chat an admin can ask [workspace settings](../apps/web/agent/tools/workspace_settings.ts) to check an installed plugin by name. The [same comparison](../apps/web/lib/api/plugin-update.ts) uses the saved branch. It returns counts and affected skill names without an approval card. A check cannot set a source, upload a ZIP or change the installation. Applying an update requires a separate request and approval.
- For a GitHub branch, the preview records its full name, including slashes. A bare repository URL uses the default branch at preview time. A tag or commit is fixed. Confirmation and paging keep reading the exact previewed commit even if the branch moves.
- The [update endpoint](../apps/web/app/api/orgs/[orgId]/plugins/updates/route.ts) accepts a multipart POST with the installation ID as "id". It checks the [exact branch](https://docs.github.com/en/rest/git/refs#get-a-reference) in that repository. A missing branch or directory cannot switch the source. Older GitHub records lack a branch. Only then can an admin specify "branch" and have it saved by a conditional index write after a successful comparison. An explicit null in the index means fixed.
- For ZIP installs, send another "zip" under the same upload limits. Match the installed directory or the sole package if the archive wrapper changed. The plugin name must match in both flows.
- [Compare](../apps/web/lib/api/plugin-diff.ts) regular files by relative path, executable bit and bytes inside the selected package. Siblings, nested plugins and archive timestamps do not affect the result. An unchanged version number can still accompany changes. Report file counts, affected skill names, script counts and service changes. Replacing a service endpoint on the same domain also counts. Basic checks omit file bodies. Server settings stay on the server. The [outcome event](observability.md#product-event-catalog) excludes identifiers for the package and source.

### Applying a reviewed update

- The admin panel includes `details=1` when checking a source. It shows added and removed lines from supported skill instructions as plain text and flags changes to other files in that skill without exposing their contents. A large comparison can be shortened, with a notice to check the package. A change to a script or other asset is reported separately. No login is performed. New or changed services need a separate sign-in.
- A changed package gets a one-time review ID in the existing chat state cache, scoped to team, admin and installation for 30 minutes. Closing the dialog leaves the installation alone. To confirm, PUT the installation ID as `id`, the review ID as `review` and, for a ZIP, the same file. The [shared update service](../apps/web/lib/api/plugin-update.ts) reads the reviewed GitHub commit even if the branch moves. It verifies the exact contents or ZIP bytes before writing.
- In verified internal chat, an admin can ask to update a plugin from its saved GitHub branch. A [separate approval card](agent.md#settings-from-chat) identifies the revision, switch, files, affected skills, new or changed service domains, removed service domains and plugin page. A user cannot supply a new source from chat. No update runs automatically.
- The [store](../apps/web/lib/api/plugin-store.ts) checks the current installation and switch again, counts the replacement in place of the old package, writes a new immutable ZIP and switches the index with a conditional write. A stale preview, a changed switch or a concurrent write requires fresh review. The installation ID, original install date and enabled state survive. An in-flight turn can read the previous ZIP until the next update or removal. Failed cleanup is retried on the next change of package or uninstall. An interrupted uninstall remains disabled.

### Using plugin skills

Each turn checks the team flag and installation list. Members can use active plugin skills wherever team skills are available. The same account guidance applies. External Slack participants have no team skills. A disabled or removed package disappears on the next turn.

Use the web suggestions or mention the bot in Slack before the command. For example, the `count` skill in `shop.co` becomes `/shop_co--count`. Dots become underscores, and the double hyphen separates the package from the skill name in its manifest. Names longer than 64 characters use shortened parts and a digest. The original team skill `/count` stays independent.

The agent loads each skill's instructions and files from its own folder, plus any shared references it names under `skills/<folder>/references/`. Binary attachments stay outside the serialized turn memo.

## Setall-provided skills

Repository packages under `skills/<name>/` are bundled into the Web and agent deployments. Members can browse and export the original package. Admins can copy it to a new team skill or toggle it for their organization, on the page or [in chat](agent.md#settings-from-chat). A valid, enabled team package with the same name takes precedence. Disabling or deleting it reveals the enabled managed version. The original remains available to browse and export.

The [brand-kit skill](../skills/brand-kit/SKILL.md) opens from Team settings as a prefilled chat request. Like the file-format utilities, it has no gallery card. It creates or refreshes `/team/brand/DESIGN.md` and `/team/brand/assets/` using ordinary shared team files. The managed skill and [automatic reminder](agent.md#workspace-personalization) require [team file access](agent.md#files-and-sandbox). In enabled Slack Connect rooms, they apply only to members and member-owned team tasks.

Add a package with `pnpm new:skill <slug>` ([`scripts/new-skill.mjs`](../scripts/new-skill.mjs)). The slug uses the same rule as [`name`](#format): 1 to 64 lowercase letters, digits and single hyphens, not starting or ending with a hyphen. The command writes `skills/<slug>/SKILL.md` with that name and a description. An existing `skills/<slug>/` directory is left unchanged and the command exits with an error. `--scripts` also creates an empty `skills/<slug>/scripts/` directory. Replace the generated description and steps with the real procedure.

In repository packages, write tool calls in inline code with parentheses, such as `aisa_search()`. The managed-skill test checks these references throughout the Markdown files and validates the tools declared in each manifest.

Setall-provided packages include `influencer-outreach`, `ad-library-spy`, `b2b-lead-finder`, `amazon-category-report`, `keyword-niche-research`, `competitor-site-intel`, `ai-visibility-check`, `social-trend-radar`, `demand-signal-finder`, `voice-of-customer-miner`, `account-tracker`, `cn-content-research`, `client-report`, `ad-creative-brief`, `brand-kit`, `xlsx`, `docx`, `pptx`, and `pdf`, and start enabled for every organization. Organization-specific opt-outs are stored in `{orgId}/meta/managed-skills.json`.

The two ad-account skills (`client-report` and `ad-creative-brief`) read connected Meta Ads and/or Google Ads accounts through `integration_*` tools or work from user-supplied spreadsheets. They are read-only and advisory by default, keeping any live campaign or budget edits behind explicit confirmation and the standard approval flow. Their localized cards live in [the gallery fallback](../apps/web/lib/skill-showcase.ts) under `ads-social` and have no public solution article.

When a Setall-provided or team skill pins verified AIsa MCP tool names and argument shapes (as `influencer-outreach`, `ad-library-spy`, `b2b-lead-finder`, `keyword-niche-research`, `competitor-site-intel`, `ai-visibility-check`, `social-trend-radar`, `demand-signal-finder`, `voice-of-customer-miner`, `account-tracker`, and `cn-content-research` do), the built-in `aisa` skill allows skipping `aisa_search` and calling `aisa_quote` then `aisa_run` directly, falling back to `aisa_get_schema` or `aisa_search` only on validation or tool-not-found errors.
