# Docs viewing, search, PDF export, and sharing

Docs let team members browse and search generated reports or pages at `/pages`, read them inside a sandboxed reader at `/p/<id>`, export a cached PDF, and toggle public link sharing on or off with strict access checks.

## Sub-features

- `docs-list-search` lists team Docs on `/pages` and filters via debounced searchbox `"Search docs"` without flashing loading skeletons over existing rows.
- `docs-reader` opens `/p/<id>` and renders the document inside `iframe[title="<Doc title>"]`.
- `docs-access-boundary` blocks signed-out visitors (`"This doc can't be opened"` + `"Sign in"` link) and signed-in outsiders (`"Request access"` + `"Back to Docs"`) when a Doc is team-only.
- `docs-public-share` toggles `"Public link"` on via `"Share"` → `"Enable public sharing"`, allows anonymous reading/PDF download, and revokes anonymous access after `"Disable public sharing"` → `"Confirm disable"`.
- `docs-pdf-export` exposes `"Download"` → `"Export as PDF"` on `/p/<id>` and serves a valid `%PDF-` response.

## How to get to it (user POV)

- Click `Docs` in the primary left sidebar (`/pages`), then click any Doc link.
- Click a Doc link posted by Waka in `/chat` (opens `/p/<id>`).
- Visit a legacy `/docs/<id>` link (permanently redirects with HTTP `308` to `/p/<id>`).

## Driving it with verify-openwaka

Preconditions:

- Local stack is running (`verify.mjs launch`) and `verify.mjs doctor` returns `ok: true`.
- User is signed in to an active team with at least one Doc (published in chat or created via `pnpm e2e web-docs`).

- **Browse & search `/pages`.** Navigate to `<webUrl>/pages`. On an empty team expect `"No docs yet"` / `"Ask Waka in chat to write a doc for your team."`. Type `"report"` into searchbox `"Search docs"` and expect `"No matching docs"` (or matching Doc links when seeded) with zero `[aria-busy="true"]` skeletons flashing over the existing list.
- **Full publish, PDF export, and public sharing walkthrough.** Stop any running `verify.mjs` stack in this worktree first (`verify.mjs stop`) or use a separate worktree (both share `.next-e2e` and the local Eve dev server), then run `pnpm e2e web-docs --report` (starts a dedicated public-docs host and fake AI Gateway to exercise real `publish_doc` and `export_doc_pdf` tools plus cross-origin share-host isolation).
- **Verify team-only access boundary.** Open `/p/<id>` as a signed-out visitor; expect heading `"This doc can't be opened"`, link `"Sign in"` pointing to `/login?next=%2Fp%2F<id>`, and HTTP `404` on `/api/docs/<id>/pdf`.
- **Enable public sharing and confirm anonymous access.** As the team member on `/p/<id>`, click `"Share"`, check radio `"Public link"`, click `"Enable public sharing"`, then `"Done"`. Reload and expect the button label to change to `"Public"`. Open `/p/<id>` as an anonymous visitor and expect `iframe[title="<Doc title>"]` to render the heading with empty `document.cookie` and HTTP `200` on `/api/docs/<id>/pdf`.
- **Disable public sharing and confirm revocation.** Click `"Public"`, check radio `"Team members"`, click `"Disable public sharing"` → `"Confirm disable"`. Confirm anonymous requests to `/p/<id>/raw` return HTTP `404`.
- **Proof.** Save screenshots (`docs-list.png`, `docs-unavailable-visitor.png`, `docs-public-link.png`, `docs-public-reader.png`) or `.e2e/<run>/report.standalone.html` plus status checks and `pageErrors: []` under `.e2e/verify-<runId>/artifacts/docs-sharing/`.

## Gotchas

- The workbench Docs list URL is `/pages` and the reader URL is `/p/<id>`; `/docs` is the public product help documentation site, not team Docs.
- Team-only Docs and public Docs intentionally use separate hosts in production (`openwaka.com` vs. `openwaka.ai`). On the local stack, `startStack`'s `startWeb(..., { publicDocs: true })` simulates that split (`localhost` vs. `127.0.0.1`); a single-host `verify.mjs launch` verifies `/pages`, search, reader rendering, and team access, while `pnpm e2e web-docs` covers cross-host share isolation and `publish_doc` / PDF generation.
- Always assert the rendered content **inside** `iframe[title="<Doc title>"]`, not just the outer reader shell.
- After toggling public sharing off, confirm revocation with an unauthenticated request — closing the Share dialog alone is not sufficient proof.
