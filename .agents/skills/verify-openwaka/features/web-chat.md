# Web chat and tool approvals

Web chat lets a signed-in team member talk to Waka directly in the browser, receive streamed responses, review and approve or deny sensitive tool actions, and keep conversation state across reloads.

## Sub-features

- `chat-open` opens `/chat` with the message composer focused and ready for input.
- `chat-stream` sends a user message and streams Waka's reply into `.is-assistant` while keeping the scroll pinned to the bottom.
- `chat-approval-card` pauses a consequential or outward tool call behind an approval card with `"Approve"`, `"Deny"`, and (for eligible connector tools) `"Always approve this tool"`.
- `chat-approval-persist` keeps a pending or settled approval card intact across a full page reload and executes the underlying action only once after approval.
- `chat-background-result` displays completed automation results in an open `/chat` tab without requiring a reload while preserving any unsent draft.

## How to get to it (user POV)

- Click `Chat` in the primary left sidebar (available from any workbench page).
- Navigate directly to `/chat`.
- Join a team via `/invite/<id>` or `/join/<token>`, which lands on `/chat`.

## Driving it with verify-openwaka

Preconditions:

- Local stack is running (`verify.mjs launch`) and `verify.mjs doctor` returns `ok: true` for UI-only checks, OR use `pnpm e2e web-chat web-connector-tools --report` when driving full streamed Eve model replies and tool approvals (the shared default stack blanks `AI_GATEWAY_API_KEY`; specs start a loopback fake AI Gateway).
- User is signed in and belongs to an active team.

- **Open chat composer.** Navigate to `<webUrl>/chat`. Expect heading `"Chat"`, textbox `"Message Waka"`, and button `"Send"`.
- **Streamed turn and approval card (scripted gateway).** Stop any running `verify.mjs` stack in this worktree first (`verify.mjs stop`) or use a separate worktree, then run `pnpm e2e web-connector-tools --grep "approving a tool permanently" --report` or `pnpm e2e web-chat --grep "approves a scheduled task" --report`.
- **Deny path.** In chat, submit a request that triggers a permanent action (e.g., `"Delete the store."`). Expect the approval card with reason `"This may not be possible to undo."` to appear and survive `page.reload()`. Click `"Deny"`. Expect zero executions in the fake connector and Waka's confirmation that nothing changed.
- **Approve / Always approve path.** Submit a request triggering the action, wait for `"Always approve this tool"`, click it, and expect the action to execute exactly once, the reply to finish, and `"Always approve enabled"` to remain visible after `page.reload()`.
- **Second call after Auto.** Submit a second explicit request for the same tool. Expect execution count to increment to `2` with no new approval card.
- **Proof.** Save the generated `.e2e/<run>/report.standalone.html` (or copy screenshots + ARIA snapshot + connector execution counts + `pageErrors: []`) under `.e2e/verify-<runId>/artifacts/web-chat/`.

## Gotchas

- `verify.mjs launch` intentionally blanks `AI_GATEWAY_API_KEY` so no real model spend happens by accident. Typing into `/chat` on the default bare stack tests the UI shell and composer, not model streaming; for deterministic streamed replies and approval cards, run `pnpm e2e web-chat` or `pnpm e2e web-connector-tools` (which boot an in-process fake AI Gateway and Eve server).
- After an approval card renders, verify that the target action has **0 executions** before clicking `"Approve"` and **1 execution** after — a visual card alone does not prove execution gating.
- When verifying on staging or production via `ego-browser`, use a dedicated test team and test connector account so no real customer data or external recipients are touched.
