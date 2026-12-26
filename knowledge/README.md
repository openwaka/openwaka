# Product manual

`knowledge/manual/` describes what Waka can do as its users see it: one short article per feature, with what it does, where it works, how to use it, its limits and common misconceptions. It is the single source for these facts. Developer documentation stays in [`docs/`](../docs/).

The repository is public, so every article is public too. `visibility: internal` only means an article is written for Waka to calibrate its answers and is not meant for a public docs site; never put anything confidential in it.

## Article format

Each `manual/<id>.md` starts with this frontmatter, one `key: value` per line (lists in `[a, b]` form):

| Field | Meaning |
| --- | --- |
| `id` | Kebab-case, equal to the file name. |
| `title` | Short title, used as the heading on the Docs site. |
| `summary` | One sentence of at most 200 characters. The manual tool's list returns only IDs and summaries for the agent to choose from, so say what a user would ask about (settings, limits, who can do what); the Docs site also shows it under the title. |
| `category` | `getting-started`, `chat-apps`, `capabilities`, `integrations`, `automations`, `workspace`, `team-and-security`, `billing` or `boundaries`. These are the groups of the public Docs site. |
| `visibility` | `public`, or `internal` for articles written only for Waka. |
| `status` | `shipped`, `beta` (code exists but is not enabled everywhere) or `deprecated`. |
| `coversTools` | Agent tools the article explains, by tool name. |
| `coversSkills` | Built-in and managed skills the article explains. |
| `coversChannels` | Any of `web`, `whatsapp`, `telegram`, `imessage`, `slack`, `teams`. |
| `ownerDoc` | The developer page under `docs/` with the implementation details, or `null`. |

The body has no H1 and exactly these H2 sections, in order: `What it does`, `Availability and prerequisites`, `How to use it`, `Limits and boundaries`, `Common misconceptions`. Describe implemented behavior only, in plain English for end users, following [Writing for users](#writing-for-users). Keep the body within 6,000 characters (the build enforces it) so the manual tool returns the whole article; split a longer one.

## Writing for users

The main reader is Waka: its manual tool reads these English articles to answer users' questions about what it can do and how, so a wrong or outdated sentence becomes a wrong answer. Waka relays the wording to business users without a technical background, and public articles also appear on the Docs site. Write what the user sees and can do, using the names shown in the interface.

- Do not name the hosting platform or plan (Vercel, Hobby), internal events, settings keys or API fields (such as Slack event names), cryptography or storage details, URL routes, folder names, tool names or source paths.
- Give limits in plain units and only when users can act on them.
- Choose examples from business work (a follow-up email, a weekly report, a spreadsheet), not software development.
- When a change lifts or adds a limit, search every article and translation for the old statement and update them together; `ownerDoc:` alone does not find them all.

## Unreleased features

[`unreleased.json`](unreleased.json) lists features that must not appear as available: each entry has an `id` (a `beta` article's id when there is one), a `reason`, and `terms` that public shipped articles must not contain. Every `beta` article needs an entry. To release a feature, set its article to `shipped` and remove its entry.

## Build and checks

[`build-product-manual.mjs`](../apps/web/scripts/build-product-manual.mjs) validates the articles and writes `apps/web/lib/generated/product-manual.json` (not committed) on install, `dev` and `build`; an invalid article fails the build. `pnpm test` runs the checks in [`apps/web/lib/knowledge/`](../apps/web/lib/knowledge/):

- every agent tool is covered by a shipped article or a registered beta article, every built-in or managed skill has a shipped article, and all names resolve,
- public shipped articles contain no unreleased terms.

The public Docs site (`/docs`, `/docs/<id>`, `/docs/<id>.md`, `/llms.txt`, `/llms-full.txt`) publishes the articles that are `public` and `shipped`, grouped by `category`, from the same JSON; see [`product-docs.ts`](../apps/web/lib/product-docs.ts). Within a group, articles are in `id` order. A link to another article is written as `[Title](<id>.md)`: it works in the Markdown version and opens the article page on the site.

When a change adds, removes or changes what users can do, update the matching article in the same PR.

## Translations

The website's Docs also appear in Simplified Chinese (`/zh/docs`), Brazilian Portuguese (`/pt-br/docs`) and German (`/de/docs`). [`locales/zh/`](locales/zh/), [`locales/pt-BR/`](locales/pt-BR/) and [`locales/de/`](locales/de/) hold one translation per public shipped or beta article (the build checks beta translations without publishing them), under the same file name, with this frontmatter:

| Field | Meaning |
| --- | --- |
| `id` | The English article's id. |
| `title`, `summary` | Translated. |
| `checked` | Optional: the date someone found that an edit of the English article needs no change here. |
| `source` | No longer used. Do not add or change it; the lines will be removed once the branches that changed them are merged. |

The body keeps the five H2 sections, translated as `功能说明` / `适用范围和前提条件` / `使用方法` / `限制和边界` / `常见误解`, `O que faz` / `Disponibilidade e pré-requisitos` / `Como usar` / `Limites` / `Equívocos comuns` and `Überblick` / `Verfügbarkeit und Voraussetzungen` / `Verwendung` / `Grenzen` / `Häufige Irrtümer`; on the site each keeps its English anchor (`#how-to-use-it`). Links to other articles stay `[text](<id>.md)`.

[`build-docs-locales.mjs`](../apps/web/scripts/build-docs-locales.mjs) compiles them to `apps/web/lib/generated/docs-locales.json` (not committed). A new article needs all three translations ([`locales.test.ts`](../apps/web/lib/knowledge/locales.test.ts)). When a pull request changes the title, summary or body of an English article, CI ([`check-translations.mjs`](../scripts/check-translations.mjs)) fails and names each translation it left untouched. Update them; if the wording still holds, for example after a change of one English word, set `checked` to today's date instead. Run `node scripts/check-translations.mjs` to compare your branch, including uncommitted edits, with `origin/main`. Translations store nothing derived from the English text, so branches that edit different parts of one article merge. Only the website reads the translations: the Markdown, `llms.txt` and Waka's own manual lookups stay in English.
