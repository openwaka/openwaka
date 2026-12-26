# Connected apps and per-tool permissions

Integrations let team admins and members connect external app accounts (such as API-key or OAuth services), control whether an account is private or shared with the whole team, and configure per-tool execution policy (`Auto`, `Ask`, or `Off`).

## Sub-features

- `integrations-add-account` connects a service account via the `"Add account"` dialog with chosen scope (`Private` or `Team`) and account label.
- `integrations-scope-save` changes access between `"Only me"` and `"Whole team"` only after clicking `"Share with whole team"` / `"Save"` (discarding unsaved radio changes on `"Cancel"` or reload).
- `integrations-tool-policy` sets individual tools on `/connector/<provider>/<id>?tab=tools` to `"Auto"`, `"Ask"`, or `"Off"`, persists across reload, and shows `"Customized"`.
- `integrations-bulk-reset` applies `"All auto"`, `"All ask"`, `"All off"`, and `"Reset to defaults"`.
- `integrations-member-readonly` shows team account tool settings to non-admin members as disabled/read-only without bulk-action buttons.

## How to get to it (user POV)

- Click `Integrations` in the primary left sidebar (`/connector`), then select a service (for example `/connector/e2e_shop` on the local stack).
- Click a connected account link on `/connector/<provider>` to open `/connector/<provider>/<connectionId>`, then switch between the `Access` and `Tools` tabs (or navigate directly to `/connector/<provider>/<connectionId>?tab=tools`).

## Driving it with verify-openwaka

Preconditions:

- Local stack is running (`verify.mjs launch`) and `verify.mjs doctor` returns `ok: true` (the in-process fake OOMOL connector automatically provides the `e2e_shop` API-key service).
- User is signed in as a team admin.

- **Open service page.** Navigate to `<webUrl>/connector/e2e_shop`. Expect `"No accounts connected yet"` on a fresh team and button `"Add account"`.
- **Add a Private account.** Click `"Add account"`. Inside the dialog, check radio matching `/^Private/`, fill `"Account name"` with `"Main E2E Shop"`, click `"Continue"`, fill `"Shop API key"` with `"local-test-key"`, and click `"Save"`. Expect link `"Main E2E Shop"` to appear on `/connector/e2e_shop`.
- **Inspect Access & discard unsaved change.** Click `"Main E2E Shop"` to open `/connector/e2e_shop/<connectionId>`. Expect `"Save"` button disabled and radio `"Only me"` checked. Check `"Whole team"`, confirm `"Share with whole team"` becomes enabled, then click `"Cancel"`. Expect `"Only me"` restored and `"Save"` disabled.
- **Save Whole team access.** Check `"Whole team"` and click `"Share with whole team"`. Reload the page and expect `"Whole team"` to remain checked and `"Save"` disabled.
- **Configure per-tool policy.** Click tab `"Tools"`. Expect searchbox (`role="searchbox"`) and tool rows (`role="group"`). Locate a destructive/write tool group (e.g., `"Delete store"` on `e2e_shop`, or `"Delete issue"` on seeded `linear`), click `"Off"`, and wait for `PATCH .../tools` to return `200` and `section[aria-busy="false"]`.
- **Confirm persistence and reset.** Reload the page (`?tab=tools`). Expect `"Off"` (`aria-pressed="true"`) on that tool and `"Customized"` indicator visible. Click `"Reset to defaults"`, reload again, and expect defaults restored with `"Customized"` gone.
- **Automated full coverage (optional).** Stop the local verification stack first (`verify.mjs stop`) or use a separate worktree, then run `WAKA_E2E_BROWSER=firefox pnpm e2e web-integrations web-connector-tools --report` to also cover member read-only views, 503 retry handling, and Chinese 375px mobile layout.
- **Proof.** Save screenshots (`service-empty.png`, `account-added.png`, `access-team-saved.png`, `tools-off-persisted.png`, `tools-reset.png`) plus ARIA/DOM snapshot and `pageErrors: []` under `.e2e/verify-<runId>/artifacts/integrations-policy/`.

## Gotchas

- In the `"Add account"` dialog, choose the scope radio (`Private` / `Team`) **before** filling `"Account name"` — toggling scope overwrites the suggested name until edited.
- Changing `"Only me"` ↔ `"Whole team"` does nothing until `"Share with whole team"` / `"Save"` is clicked; verify with a second check (reload or member account API) that unsaved toggles did not grant access.
- On the `Tools` tab, wait for both the `PATCH .../tools` 200 response and `section[aria-busy="false"]` before reloading, or you may assert against stale state.
- Never use real OOMOL API keys on the local stack — `verify.mjs launch` points OOMOL at the loopback fake connector.
