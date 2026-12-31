---
name: b2b-lead-finder
description: Find qualified B2B leads, local distributors, or target companies worldwide using built-in AIsa Maps, company database, official registry, and email-verification tools, or find the decision makers (founder, CEO, head of marketing, head of sales) at named companies or companies matching an ICP together with their verified work emails, then deliver a Setall Doc, an Excel list and optional outreach drafts. Use when asked to find distributors, local merchants, B2B prospects, dealers, decision makers, "the founder / head of marketing at these companies", "who runs marketing at X", or work emails for people at target companies.
allowed-tools: aisa_quote aisa_run aisa_get_schema aisa_search bash write_file read_file publish_doc send_file
---

# B2B & Local Business Lead Finder

Build a verified, ready-to-contact B2B prospect list from Google Maps, company directories, official registries, and public websites — or a decision-maker list (the right person at each target company plus a verified work email) — zero external CRM OAuth required. Optionally draft cold outreach emails if Gmail is connected.

Read `references/aisa-tools.md` for pinned AIsa tool names and exact argument shapes, and `references/build_xlsx.py` for the Excel builder script.

## Budget & Scope

- **Hard user caps**: Treat any user-stated lead count (e.g. "max 5"), USD spend limit (e.g. "< $0.30"), or exclusion (e.g. "no outreach emails") as a hard ceiling—never exceed the cap or run excluded steps.
- **Delivery.** By default, build the Excel workbook on disk regardless of item count. Publish a Setall Doc with `publish_doc()`, passing the workbook path in `attachments`. Do not also call `send_file()` in chat by default. Use `send_file()` only for “no doc”, “file only”, an explicit request for the file in chat, or if `publish_doc()` fails, is unavailable, or returns `requesterCannotOpenTeamDoc: true`. “Chat only” skips both. “No file” skips building and attaching data files but keeps the Doc unless excluded. For “no doc”, “file only” or “Excel only”, skip the Doc and send the workbook in chat unless excluded.
- **Defaults when unspecified**: `10` qualified leads (decision-maker path: up to `5` companies × `2` roles, at most `1` person per company per role), max `$0.50` total AIsa spend.
- **Upfront estimate & consolidated approval**: Estimate total AIsa spend (discovery + planned enrichment) before calling `aisa_run()`; if projected spend exceeds the user's cap, stop and ask or trim enrichment to stay strictly under budget. Combine discovery into **one** `aisa_quote()` → `aisa_run()` batch, and combine all shortlisted enrichment calls (capped at target count) into **at most one** `aisa_quote()` → `aisa_run()` batch (up to 20 calls)—never split into repeated small approvals.
- **Minimal calls**: Prefer the fewest calls that answer the request; don't re-search or re-fetch what you already have.
- **Stop & deliver**: Once the budget or target-count cap is reached, stop investigating immediately, deliver with collected data, and mark unchecked sites, emails, or wholesale status as **Unverified**.

## Core Rules

1. **Skip `aisa_search()` for pinned tools.** Call `aisa_quote()` then `aisa_run()` directly with the exact tool names and parameter shapes in `references/aisa-tools.md`. Call `aisa_get_schema()` or `aisa_search()` only if a pinned call returns `invalid_arguments` or is unavailable.
2. **Strict geographic, role, cost, and contact accuracy — zero invented emails.**
   - **Verify geography against the requested target area.** Local search results often include nearby regions or neighboring countries. Check each row's address and separate **Out of Area** listings instead of ranking them `High`/`Medium`.
   - **Never infer wholesale/distributor qualification from legal form or retail category.** A legal suffix (`GmbH`, `LLC`, `Ltda`) or a Maps retail category (`Outdoor sports store`) does not prove the business distributes third-party brands. Mark distributor/wholesale eligibility as **Unverified** until confirmed on the company's website or registry.
   - **Never relabel a title.** A CEO is not a founder and a "Head of Marketing Operations" is not the head of marketing unless the returned title says so. Pick the closest senior match and record it as `Closest: <returned title>` in Role Fit.
   - Prefer public emails found directly on the prospect's own website (`web.markdown` — a paid AIsa tool; always rely on live `aisa_quote()` pricing, never describe it as free) or returned by verified enrichment (`hunter.domain-search` / `hunter.email-finder` / `leadmagic.people-email-find`).
   - If no verified email is found, leave the Email column blank and note `"Phone/Website only — no verified email"`. Never synthesize `info@domain.com` unless explicitly seen on the site or returned by an enrichment tool.
   - Stamp every lead with **source tool** and **collection date**, and compute all summary counts with Excel formulas rather than hardcoded prose numbers.
3. **Approval before sending emails.** Only if the user asks for outreach (never when excluded) and Gmail is connected, draft personalized emails and require explicit confirmation before sending.
4. **Keep raw data out of context & script the spreadsheet.**
   - If `aisa_run()` returns a file path and summary, **do not read the full file into chat/context** (never open it with `read_file()`, `cat`, or raw JSON stdout dumps). Use Python or `jq` in `bash` directly on that file to filter, deduplicate, check geography, and extract only key fields (`company_name`, `category`, `address`, `city_country`, `rating`, `reviews`, `phone`, `website`, `domain`, `email`, `contact_name`, `contact_role`, `cnpj_status`), printing at most a compact 1-line-per-lead digest (`<= 2 KB`).
   - `web_fetch` returns full page content inline into context; prefer `web.markdown` inside the single batched `aisa_run()` enrichment call when budget allows (so large pages stay on disk and Python extracts emails, WhatsApp links, and wholesale cues). If budget requires `web_fetch`, use `format: "text"` only for sites still missing contact info and never re-echo full page text.
   - Generate `.xlsx` with Python (`openpyxl`) directly from the on-disk result files using `references/build_xlsx.py` — **never write Excel rows cell-by-cell in model output** (pass only your short per-company priority/fit/Unverified notes into the script).
   - Merge `bash` work into as few calls as possible (e.g. filter/dedup together; merge enrichment, generate `.xlsx`, and verify sheets/row counts/formulas together).

## Workflow

### Step 1: Confirm Target ICP
Extract from the request (respecting user caps or defaults above):
- **Buyer type**:
  - **Local / regional businesses & distributors** (e.g. outdoor gear dealers in Germany, restaurants/hotels in São Paulo, clinics, installers) → start with `serpapi.google-local`.
  - **Mid-market / SaaS / enterprise companies** (by industry, headcount, tech stack, country) → start with `task_company.search`.
  - **Decision makers at named companies, or at companies like X / matching an ICP** ("the founder and head of marketing at these 5 SaaS companies") → follow the **Decision-Maker Path** below instead of Steps 2–4.
- **Geography** (city, state, country), **target count** (default `10`, hard ceiling if specified), and **budget / exclusions**.
- **Required fields** (phone, website, verified email, rating, address, or Brazil CNPJ registration).

### Step 2: Discover & Deduplicate Prospects
- **Local businesses / dealers**: run `serpapi.google-local` (`engine: "google_local"`, `q`, `location`, `gl`, `hl`), batching any queries into one `aisa_quote()` → `aisa_run()` call.
- **Company database search**: run `task_company.search` with `countries` (ISO-2), `keywords`, `industries`, `employee_ranges`, `limit` sized to the target cap.
- If `aisa_run()` returns a file path and summary, run a `bash` Python/`jq` command directly on that file to deduplicate by normalized domain or `(company name + city)`, flag out-of-area addresses, keep at most the target count for enrichment, and print a compact 1-line-per-lead digest (`<= 2 KB`). Never read the raw file into chat.

### Step 3: Enrich Public Websites, Emails & Registry Data
Only for the shortlisted leads (up to the target count and within remaining budget), batch needed paid lookups into **one** `aisa_quote()` → `aisa_run()` call:
1. **Public website contact check** (`web.markdown` preferred inside the batch so large pages stay on disk, or `web_fetch` with `format: "text"` when budget is tight): extract real business emails, WhatsApp links, and wholesale/distributor fit via Python from the returned file without reading raw pages into chat.
2. **Domain / decision-maker email enrichment** (only if budget remains and no public email was found): `hunter.domain-search` (`$0.024/domain`) or `hunter.email-finder` / `leadmagic.people-email-find`.
3. **Brazil official registry (optional, only if CNPJ is found and budget allows)**: `get_cnpja_office_lookup` (`$0.029/call`) to confirm legal name, status (`Ativa`), CNAE activity, and address.

### Step 4: Deliver Actionable Prospect Sheet
Produce deliverables in the user's language:
1. **Ready-to-Use Excel Workbook (`.xlsx`)** built directly from the on-disk AIsa result files via Python (`openpyxl`) using `python3 <skill-dir>/references/build_xlsx.py <spec.json|-> outputs/b2b-leads.xlsx` (merge only your short per-company priority/fit/Unverified notes in Python; never write full rows cell-by-cell in model output), then verify sheet names/row counts/formulas in the same `bash` call. Pass a formula only as `{"formula": "=COUNTA(...)"}`; every other value is written as plain text, so source text starting with `=`/`+`/`-`/`@` never runs.
   - **Sheet 1 (`Leads`)**: Priority (`A` / `B` / `C`), Company Name, Category / Segment, City & Country, Rating / Reviews (if local), Phone / WhatsApp, Website, Verified Email, Contact Name / Role (if found), Email Source, Fit Notes (including **Unverified** flags), Discovery Source, Collection Date, Outreach Status (`New`).
   - **Sheet 2 (`Summary`)**: Formula-driven totals (total leads, count with website, count with verified email, count with phone, tier breakdown) + total AIsa cost spent.
2. **Publish a Setall Doc with `publish_doc()` by default.** Summarize qualification results. Build a priority table from the checked rows only, including fit and contact status. Flag gaps and suggest the next verification or outreach step. Pass `outputs/b2b-leads.xlsx` in `attachments` for download from the Doc or a shared link. Do not also call `send_file()` in chat by default. Use `send_file()` only for “no doc”, “file only”, an explicit request for the file in chat, or if `publish_doc()` fails, is unavailable, or returns `requesterCannotOpenTeamDoc: true`.

## Decision-Maker Path (company list or ICP → roles → people → verified work emails)

1. **Companies & roles**: Use the official domains the user gave. For "companies like X" or an ICP, find companies with one `task_company.search` call and keep at most the company cap. If a company's official domain is uncertain, ask rather than guess. Turn each role into 3–6 title variants (Founder → `founder`, `co-founder`; Head of Marketing → `chief marketing officer`, `vp marketing`, `head of marketing`, `marketing director`).
2. **People search** (one batch, one call per company): `post_apollo_mixed_people_api_search` with `q_organization_domains_list[]`, `person_titles[]` (all roles together), `include_similar_titles: true`, `per_page: 25` (`$0.012/call`). Results carry the Apollo person `id`, first name, title and `has_email`, but no last name or email. With Python on the saved file, pick at most one person per company per role: exact role title first, then the most senior close title, preferring `has_email: true`; skip personal side titles (e.g. a coach who lists "co-founder"). When no title fits, keep the role as a gap row — never pad it with a junior title.
   - If Apollo returns nobody for a company, run `findymail.search-employees` for that company only (`$0.0198` per contact returned, max 3; full names and LinkedIn URLs, no emails).
3. **Work emails** (one batch): `post_apollo_people_match` with `body.id` for every picked person (`~$0.02/person`). It returns full name, title, LinkedIn URL, company size, `email`, `email_status` and `email_domain_catchall`.
   - **Verified** only when `email_status` is `verified`; **Verified (catch-all domain)** when the domain also accepts any address, so delivery is likely but the mailbox is not proven; every other status (`extrapolated`, `guessed`, `unavailable`) is **Unverified**.
   - For picked people with no email, optionally run one batch of `blitzapi.people-email-find` with their LinkedIn URL (`<= $0.001`, no charge when nothing is found). Any email it returns stays **Unverified (fallback finder)**.
   - Never compose an email from a name pattern; leave the cell blank.
4. **Deliver**: Write a small plan JSON with Python (targets copied from your picks, saved result file paths, actual spend) and run `python3 <skill-dir>/references/build_xlsx.py --contacts plan.json outputs/decision-makers.xlsx`. It reads names, titles, LinkedIn URLs and emails straight from the saved match results, keeps unmatched roles as gap rows, and writes a formula-driven `Summary` sheet. Verify row count and statuses in the same `bash` call.
   - Follow Step 4’s delivery rules. For this path, publish the contact results and role gaps with `outputs/decision-makers.xlsx` in `attachments` instead of the leads workbook.
   - If the workbook is excluded, use `contacts_spec()` and the builder’s counting logic without writing the file. The builder prints the email counts (`verified`, `verified_catch_all`, `unverified_or_none`, `people_found`). Quote those numbers in the chat reply exactly; never count rows yourself. An email from a backup finder goes in that target's `email` / `email_source` fields so it lands in the Work Email column, never in `fit` or a note.
   - **Sheet 1 (`Contacts`)**: Company, Domain, Target Role, Name, Title, Role Fit, Work Email, Email Status, Email Source, LinkedIn, Company Size, Discovery Source, Collection Date, Outreach Status.
   - **Sheet 2 (`Summary`)**: companies, roles targeted, people found, verified / catch-all / unverified email counts, and AIsa spend.

## Chat Reply Format

Mention only delivered items. Keep the final chat message short and phone-readable, in the **user's language**. Put full lead rows, addresses, and notes in Excel/Doc—never paste long lists into chat:
- **Line 1**: Setall Doc link `[Title](url)` using the returned URL, a note that the downloadable `.xlsx` is attached in the Doc (filename if useful), lead count (decision-maker path: people found per role), email/phone hit rate (verified vs catch-all vs none), and actual AIsa spend (explicitly note any **Unverified** fields/leads).
- **3–5 one-line bullets**: Top highest-fit leads (name + 1-line fit/contact status) or key caveat (e.g. wholesale eligibility unverified).
- **Final line**: One natural next step (e.g. drafting outreach with confirmation—omit if user excluded outreach—or scheduling a weekly refresh via `schedule_task()` with `aisaBudgetUsd` set from this run's AIsa cost plus a small buffer).
