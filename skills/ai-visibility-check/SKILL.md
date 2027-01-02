---
name: ai-visibility-check
description: Check how ChatGPT, Gemini, Perplexity and Google AI Mode answer buyer questions about a brand's category — who gets recommended, in what order, which sources are cited and how the brand is described — using built-in AIsa AI-answer tools, then deliver a Setall Doc with a verdict and 3 fixes, plus an Excel question × engine matrix. Use when asked "how do ChatGPT / Gemini / Perplexity answer questions about my brand or category", "are we recommended when people ask AI for the best X", AI search visibility, GEO / AEO audit, or share of voice in AI answers.
allowed-tools: aisa_quote aisa_run aisa_get_schema aisa_search bash write_file read_file publish_doc send_file
---

# AI Visibility Check

Ask the AI assistants buyers actually use the questions buyers actually ask, and show where the brand stands in each answer: named or not, in what position, next to which competitors, described how, and backed by which sources.

Read `references/aisa-tools.md` for the pinned tool, exact argument shapes and per-engine prices, and use `scripts/ai_visibility.py` for the digest and the Excel workbook.

## Budget & Scope

- **Hard user caps**: Treat any user-stated question count, engine list, country or USD limit as a hard ceiling.
- **Delivery.** By default, build the Excel workbook on disk regardless of item count. Publish a Setall Doc with `publish_doc()`, passing the workbook path in `attachments`. Do not also call `send_file()` in chat by default. Use `send_file()` only for “no doc”, “file only”, an explicit request for the file in chat, or if `publish_doc()` fails, is unavailable, or returns `requesterCannotOpenTeamDoc: true`. “Chat only” skips both. “No file” skips building and attaching data files but keeps the Doc unless excluded. For “no doc”, “file only” or “Excel only”, skip the Doc and send the workbook in chat unless excluded.
- **Defaults when unspecified**: 3 buyer questions × 4 engines (ChatGPT, Gemini, Perplexity, Google AI Mode), country `US`, max `$0.50` total AIsa spend. These calls are priced per answer (ChatGPT and Gemini ≈ $0.063 each), so 3 questions on all 4 engines cost $0.4314.
- **Fit the cap before running**: Compute the batch total from the per-engine prices. If it exceeds the cap, drop questions first, then the costliest engines (ChatGPT, Gemini) — tell the user which were dropped. Up to 5 questions fit on Perplexity + Google AI Mode alone for under $0.09.
- **Quote first, one batch**: Put every question × engine call into **one** `aisa_quote()` → `aisa_run()` batch (max 20 calls) and show the quoted total before running. Never re-ask an answer you already have.
- **Stop & deliver**: If a call fails or the cap is reached, deliver what came back and mark the missing cells **Unverified**. Do not retry failed calls automatically.

## Core Rules

1. **Skip `aisa_search()` for the pinned tool.** Call `aisa_quote()` then `aisa_run()` with `task_seo.get_ai_answer` exactly as in `references/aisa-tools.md`. Use `aisa_get_schema()` or `aisa_search()` only after `invalid_arguments` or tool-not-found.
2. **Buyer questions, not brand questions.** Write questions the way a buyer types them into an assistant ("best X for Y", "easiest X for Z", "alternatives to <market leader>"). Keep the user's brand out of the question unless the user explicitly asks how the brand itself is described; a brand that appears in the question is marked `In question` and is not ranked.
3. **Only returned evidence.**
   - Mentions, order, descriptions and sources come only from the saved answers. Never invent rankings, citations, traffic, or "visibility scores".
   - Rank means order of first mention among tracked brands in one answer — say "named first", never "ranked #1 by Google/ChatGPT".
   - AI answers vary run to run; state the collection date and that this is one snapshot, not a stable ranking.
   - Fixes are recommendations tied to a finding in this run (a question where the brand is missing or late, a source that competitors are cited from, a description that is wrong or weak). Label them as recommendations.
4. **Keep raw answers out of context.** If `aisa_run()` returns a file path, never `read_file()` or `cat` it. Run `python3 <skill-dir>/scripts/ai_visibility.py digest <file>` for a compact per-answer digest (status, cost, sources, bold terms as candidate competitors, most-cited domains).
5. **Script the workbook.** Build the `.xlsx` only with `scripts/ai_visibility.py build`; never write rows cell-by-cell in model output. Every count in the Summary and Brands sheets is a formula.

## Workflow

### Step 1: Pin brand, category, questions
From the request, settle: brand name and its own domain(s); category; market (country); 3–5 buyer questions (propose them if the user gave none, mixing "best for <segment>", "easiest / cheapest", and "alternatives to <leader>"); engines and budget. Show the questions and the quoted total in one short message, then run.

### Step 2: Ask every engine in one batch
Build one `calls` array of question × engine with `task_seo.get_ai_answer`, `aisa_quote()` it, then `aisa_run()` it. Save the run output path.

### Step 3: Digest and pick competitors
Run `ai_visibility.py digest <run file>`. From the bold terms and cited domains, choose the competitor list (names exactly as written in answers, plus spelling variants and their domains). Matching is case-sensitive, so list each spelling the answers use (e.g. `monday.com`, `Monday.com`).

### Step 4: Build the workbook and read the verdict
Write a spec JSON (`brand`, `brand_aliases`, `brand_domains`, `competitors`, `run_files`, `collection_date`) and run:

```bash
python3 <skill-dir>/scripts/ai_visibility.py build spec.json outputs/<brand>-ai-visibility-<date>.xlsx
```

If the workbook is excluded, use the script’s answer parsing and ranking logic without writing a workbook. The build prints the rank grid (question × engine), brand counts (answers naming / named first) and the domains cited where the brand is not named first. Sheets:
- **Summary**: formula totals (answers collected, answers naming the brand, named first, citing the brand's own site), AIsa spend, date, and the rank grid.
- **Answers**: one row per question × engine — brand named, rank, brands in order, first brand, own site cited, sources cited, the sentence that describes the brand, model, source tool, date.
- **Brands**: per tracked brand, answers naming it, times named first, cited links to its site (formulas).
- **Mentions**: every brand mention with rank and the sentence it appears in.
- **Sources**: every source per answer with position, cited flag, domain, owner (brand, competitor or third party), title and URL.

From that output, write the verdict and **3 concrete fixes**, each naming the question/engine it targets and the page or source to win (for example: a page answering the question where the brand is missing; getting listed on a third-party page the engines cite for competitors; correcting a description the answers repeat).

### Step 5: Deliver
By default, publish a Setall Doc in the user's language with `publish_doc()`. Lead with the verdict. Use only the script's rank grid and counts for a question × engine table. Flag missing answers and the snapshot date, then give the 3 fixes from Step 4. Pass `outputs/<brand>-ai-visibility-<date>.xlsx` in `attachments` for download from the Doc or a shared link. Do not also call `send_file()` in chat by default. Use `send_file()` only for “no doc”, “file only”, an explicit request for the file in chat, or if `publish_doc()` fails, is unavailable, or returns `requesterCannotOpenTeamDoc: true`.

## Chat Reply Format

Short and phone-readable, in the user's language. Leave details in the Doc and workbook. Mention only delivered items.
- **Line 1**: Setall Doc link `[Title](url)` using the returned URL, a note that the downloadable `.xlsx` is attached in the Doc (filename if useful), one-sentence verdict (answers naming the brand vs. naming it first) and actual AIsa spend.
- **2–3 bullets**: where the brand is strongest and weakest (question × engine), who is named ahead of it, and whether its own site is cited.
- **3 numbered fixes**, one line each.
- **Final line**: one next step (e.g. re-run the same questions monthly with `schedule_task()` to track movement — when scheduling, state this run's AIsa cost, suggest a per-run cap with a small buffer, and pass `aisaBudgetUsd`).
