---
name: Waka
description: Console design system: rounded corners on a fixed radius scale, flat panels, #1029D6 as the only accent
theme: console
components_source:
  - https://github.com/shadcn-ui/ui
---

# Design Specification · Waka

The console (sign-in, team pages, every page in the sidebar) follows the rules below. For what each console page does, see [Console pages](docs/architecture.md#console-pages).

The public pages follow the same language: white page, black text, rounded corners on the same radius scale, 1px rules, `#1029D6` as the only accent, Inter for text. They are always light, whatever the system theme; only the product documentation has a dark theme. Colors are fixed values in [`palette.ts`](apps/web/components/landing/palette.ts); copy is in `messages/<locale>.json` for English, Chinese and Brazilian Portuguese. Each page is a Server Component prerendered per locale; only the header, entry buttons, demos, rotating words, comparison tabs, the playbook library's category tabs and the pricing tier picker run in the browser.

## Public Pages

**Landing page `/`** ([`landing-view.tsx`](apps/web/components/landing/landing-view.tsx)), in order:

1. Hero: text on the left (a blue-outlined repository link with the H2 title, the GitHub mark and a solid blue GitHub call to action; the localized two-line title, with the English text sized to the available column width; a description with three inline badges showing the Slack, WhatsApp and Telegram logos and names together, wrapping on narrow screens; entry links) and the large Waka mark on the right, whose open eye blinks every 5 seconds. Below `lg` the mark moves above the text and shrinks.
2. App demo ([`home-demo.tsx`](apps/web/components/landing/home-demo.tsx)): one rounded app window whose top bar holds a segmented tab list (logos and names; logos only on a phone) for Slack, WhatsApp, Telegram and web chat, a "Sample" badge and a pause control. Each tab re-skins the window as that app ([`demo-slack.tsx`](apps/web/components/landing/demo-slack.tsx), [`demo-messengers.tsx`](apps/web/components/landing/demo-messengers.tsx), [`demo-web.tsx`](apps/web/components/landing/demo-web.tsx)): Slack's light theme with a channel list and threads, WhatsApp's beige chat with green bubbles and ticks, Telegram's blue-green wallpaper with inline buttons, and the console's web chat. The sidebar's chats are that app's scenes; below `md` they become chips above the conversation. Approvals are drawn as each app shows them (Slack buttons, Telegram inline buttons, WhatsApp numbered options answered with a number, web chat cards). It replays message by message once on screen, holds still off screen, keeps one height across apps and scenes, and does not move under reduced motion. `#demo-slack`, `#demo-whatsapp`, `#demo-telegram` and `#demo-web` open it on that tab.
3. Integrations wall: two opposing marquee rows of connector cards (icons in `public/brands/integrations/`), category tags, pills for custom MCP and built-in data, and a link to the connector catalog. It pauses on hover and is still under reduced motion.
4. A headline whose middle words rotate ([`rotating-words.tsx`](apps/web/components/landing/rotating-words.tsx)): rotating only while on screen, still under reduced motion, with the whole sentence for screen readers.
5. Collaboration in a group chat, with a card waiting for the right person.
6. Three cards on why Waka is a coworker, each over a small picture.
7. Comparison with personal AI tools ([`compare-tabs.tsx`](apps/web/components/landing/compare-tabs.tsx)); product names as text only.
8. Setup in three steps.
9. Safety, beside a deletion that asks on a card.
10. One card each for web chat, WhatsApp, Telegram and Slack, each linking to its tab of the demo (web chat also to sign-in).
11. FAQ: four questions, the rest behind a native "show all" `<details>`; every answer is in the HTML and as `FAQPage` data.
12. Black closing call to action with the blinking mark.
13. Shared footer: link columns (product pages, solutions with the playbook library, resources, company and Follow us). The social column links to X and LinkedIn with small same-color arrows, followed by the large wordmark, language links and sign-in.

**Header** ([`landing-nav.tsx`](apps/web/components/landing/landing-nav.tsx)): Waka mark and name, a Product menu (a grey "Meet Waka" card for `/product` beside links to its sections and a security link), a Solutions menu as wide as the content frame (the audience pages under "By role" on the left, a 1px rule, then one column of playbooks per category, at most four each, and a closing link to the playbook library), a direct Pricing link (`/pricing`), then links to the chat-apps, integrations and FAQ sections, with icon-only Discord and GitHub links, the language picker, sign-in and the primary button on the right. The mark shares the homepage content gutter. Docs and Support are available in the Product menu. The menus are a disclosure, not a Base UI popover, so they stay out of the first-load JS: they open on hover after a short delay or on click, close on Escape (focus returns to the button), on an outside click or when focus leaves, and their links are in the HTML while closed. On narrow screens the navigation items remain visible on a second row, and a drawer lists Product, Solutions (with playbooks by category and the library link), Pricing, and Resources.

**Product and Solutions pages** ([`product-view.tsx`](apps/web/components/landing/product-view.tsx), [`skill-solution-view.tsx`](apps/web/components/landing/skill-solution-view.tsx), [`landing-primitives.tsx`](apps/web/components/landing/landing-primitives.tsx)): `/product` (what kind of coworker Waka is; the old `/product/<task>` pages redirect to their skill pages under Solutions), `/solutions/<page>` for `agencies`, `ecommerce` and `small-business`, `/playbooks` for the playbook library, and `/solutions/<skill>` for compiled skill solution articles (authored once in `skills/<name>/solution.md` and compiled into `lib/generated/skill-solutions.json`, which also drives the `/skills` gallery cards). The lists are in [`landing-path.ts`](apps/web/lib/landing-path.ts) and [`skill-solutions.ts`](apps/web/lib/skill-solutions.ts); Product and audience copy is under `Product` in `messages/<locale>.json`.
- Shared public primitives in [`landing-primitives.tsx`](apps/web/components/landing/landing-primitives.tsx) (Server Components): `LandingPageShell` (nav + main + footer), `SampleResultTable` (hairline-bordered deliverable/report table with horizontal phone scroll and optional tag), `LandingFaq` (two-column native `<details>` FAQ), `PlaybookCardList` (a grid of separate flat 1px-bordered `rounded-xl` skill solution cards), `PlaybookCoverCard` (a playbook as a picture card: cover in a flat 1px `rounded-xl` frame, a small grey category line, title and one-line blurb; the whole card is the link), and `LandingClosingCta` (black closing CTA supporting custom post-auth targets via `EntryLink`).
- [`FilterTabsGrid`](apps/web/components/landing/filter-tabs-grid.tsx) (client): underlined tabs with counts over a three-column grid of server-rendered cards. Every card is in the HTML and shows without JavaScript; a tab only hides the others. On a phone the tab row scrolls sideways in place.
- `/product`, in order: hero (title, body, entry link) beside Waka's job card (a flat 1px-bordered panel: name, a team tag, then role, where it works, who uses it and when); one section each for how you ask (`#ask`), tools (`#tools`), memory and skills with three playbooks (`#memory`), scheduled work (`#scheduled`), approvals (`#approvals`) and what is shared or private (`#team`), each beside a still sample taken from the homepage (Slack threads keep their app window; other samples are 1px `rounded-xl` frames); the audience pages; FAQ (also as `FAQPage` data); closing call to action. It names only chat apps live in production.
- A solution audience page opens with a hero (title, body, entry links, the homepage's chat-apps line with the WhatsApp, Telegram and Slack logos, and which numbers WhatsApp AI chat works for) beside `SlackSheetSample` ([`demo-slack.tsx`](apps/web/components/landing/demo-slack.tsx)): one Slack thread, the request and Waka's reply, whose spreadsheet card is a native `<details>` that opens in place to the sheet's first rows (columns as the matching skill really writes them, made-up values, the cells the reply calls out marked) and a line on what the rest of the sheet holds. Each audience shows a different sheet. Then it has the tasks it hands over (each linking to its skill solution page), any matching skill playbooks (`PlaybookCardList`) and reasons, then setup, FAQ, the other audiences and the closing call to action.
- A skill solution article page (`/solutions/<skill>`), in order: hero (title, tagline, primary cobalt button opening `/chat?prompt=/<skill> ...` or `/login?next=...` when signed out, and anchor to the deliverable table) beside a flat 1px-bordered cover frame; "What you get" (`SampleResultTable` with no "Sample" tag); the problem and who it is for (three hairline-topped points); how it works (3–4 numbered steps); clickable example prompts opening chat with `/<skill> <prompt>`; FAQ (also as `FAQPage` data); related playbooks and audience links; closing call to action targeting the same prefilled chat link.
- Skill solution copy (`skills/<skill>/solution.md`): `tagline` is a plain, outcome-first sentence that doubles as the search description; `blurb` is the short line the Solutions menu shows; `deliverable` names what lands in chat in everyday words. None of them show file names, extensions or column counts; those belong only in the article's sample table.
- The playbook library `/playbooks` ([`playbook-library-view.tsx`](apps/web/components/landing/playbook-library-view.tsx)), in order: the title and one sentence; underlined category tabs with counts ("All" first); a three-column grid of `PlaybookCoverCard`s grouped by category; closing call to action. Selecting a category shows only its cards and its one-line description under the tabs.
- Playbook categories are one list in [`skill-categories.ts`](apps/web/lib/skill-categories.ts) (ids, order, names and one-liners in the three languages). `category` in `skills/<skill>/solution.md` must be one of them; the Solutions menu, the library tabs and the `/skills` gallery tabs all read it.

**Pricing page `/pricing`** ([`pricing-view.tsx`](apps/web/components/landing/pricing-view.tsx), [`pricing-tier-picker.tsx`](apps/web/components/landing/pricing-tier-picker.tsx)): prerendered per locale (`/pricing`, `/zh/pricing`, `/pt-br/pricing`) using `LandingPageShell`, `LandingFaq` (paired with `FAQPage` JSON-LD), and `LandingClosingCta` targeting `/billing`. In order: headline and lead directly above a three-column flat 1px-bordered plan grid (Free starter with 20,000 non-expiring credits, Team hosted cloud highlighted with a 1px `#1029D6` border and inset ring, and Self-Hosted open source linking to GitHub); a muted `#F7F7F7` band pairing the one-time top-up pack table (`20k`–`400k`, never expire) with auto top-up rules and a direct `/billing` link; a three-column hairline-topped editorial strip on spend order (`Rolled-over → Monthly plan → Top-up`), shared team pool, and zero-debt prepaid usage; FAQ; and closing call to action. `PricingTierPicker` is a zero-dependency client `role="radiogroup"` with roving tabindex and arrow-key navigation across the five monthly Team tiers (`$25`–`$500`, defaulting to `$50/mo`), updating the primary `#1029D6` `EntryLink` to `/billing` (or `/login?next=%2Fbilling` when signed out).

**Product documentation `/docs`** (root layout [`app/(product-docs)/[locale]/layout.tsx`](apps/web/app/(product-docs)/[locale]/layout.tsx), English only for now) is built with [Fumadocs UI](https://fumadocs.dev)'s notebook layout and themed in [`docs.css`](apps/web/app/docs.css) with the site's palette: white page (dark: `#111111`), `#E5E5E5` rules, `#1029D6` as the accent (`#8C9BFF` in the dark theme), Inter, the console radius scale. It is the one public area with a dark theme: a light / dark / system switch in the top bar, remembered per browser, which never reaches the other pages (their own root layout and stylesheet). A 56px top bar holds the Waka mark and "Docs" (to `/docs`), the search box (⌘K; titles, summaries and article text, opening at the matching section), a link to openwaka.com, the "Start free" button (or "Open console" when signed in) and the theme switch. The sidebar lists the groups as open folders with their articles, the current one in accent on a light accent tint; on phones it is a drawer from the top bar, which then holds the links and the theme switch. The index has the title, one lead sentence, a small "For AI tools" line (`llms.txt`, `llms-full.txt`) and each group under a small grey heading as a three-column grid of cards (title, then the summary's first clause on one short line). An article has the group as breadcrumb, the title, the summary as lead, "Copy Markdown", "View as Markdown" and an "Open in" menu (ChatGPT, Claude and other AI chats, asked to read the `.md` address), then the body in Fumadocs' prose styles, "On this page" with the H2s (the section in view in accent; a popover below `xl`) and previous / next article cards in sidebar order.

**Rules for public pages**
- Chat mocks drawn as another app (Slack, WhatsApp, Telegram) use that app's explicit radii such as `rounded-[8px]`; everything else uses the named radii. The closing call to action is a black `rounded-3xl` block inside the content frame. Sample members use [`SampleAvatar`](apps/web/components/landing/sample-avatar.tsx); Waka uses its own mark.
- Copy states shipped behavior only. Samples are marked as samples and may use made-up names, files and numbers, but what Waka does in them is what it really does.
- The homepage presents Waka as the team's AI coworker on the web and in WhatsApp, Telegram and Slack, and lists no chat app as coming soon. Its samples are Slack channels, the only chat app with group chats; they show no files or Docs coming back, since only WhatsApp sends files. Its FAQ says web chat is text only and cannot create scheduled tasks.
- WhatsApp copy says what ships: AI chat works for numbers from Brazil, the EU and EEA, and Türkiye; Waka reads photos and PDFs, transcribes voice notes and sends files back; scheduled results arrive only within 24 hours of the member's last message, and every page that offers a scheduled WhatsApp result says so.
- No customer quotes, ratings, outcome numbers or catalog counts.

## Design Principles

1. **Real component behavior**: interaction uses shadcn `base-nova` and the accessible primitives of `@base-ui/react` (Dialog, AlertDialog, Select, Tabs, Switch, Sidebar, Table), styled with Tailwind CSS v4. The primitives handle Escape, focus trapping and focus return.
2. **Rounded, flat, one accent**: corners follow the radius scale below; panels are white with a 1px border and no shadow; only overlays (dialogs, menus, dropdowns, toasts) have a shadow. The accent is used only for primary buttons, selected states, focus rings and the current value in charts.
3. **Show real state**: pages show the team's data and say what matters once, where it matters: a chat app that is not linked says so; a connection says whether it is personal or shared with the team. No "demo" or "local" badges.
4. **Three languages**: the whole console is available in English, Chinese and Brazilian Portuguese, and the first visit follows the browser language. The switch is in the account menu and on the Profile page and does not reload the page. Text people write stays as written.

## Tokens

Values live in the variables of [`globals.css`](apps/web/app/globals.css). Components use them through Tailwind class names; business components do not define their own colors.

| Purpose | Variable / class | Light |
| --- | --- | --- |
| Canvas | `bg-background` | `#FBFBFB` |
| Panel, input | `bg-card` | `#FFFFFF` |
| Sidebar / selected sidebar item | `bg-sidebar` / `bg-sidebar-accent` | `#F7F7F7` / `#EAEAEA` |
| Text: primary / secondary / weaker | `text-foreground` / `text-muted-foreground` / `text-subtle-foreground` | `#111111` / `#5E5E5E` / `#8A8A8A` |
| Border / input border / hover border | `border-border` / `border-input` / `border-input-hover` | `#E5E5E5` / `#D6D6D6` / `#BDBDBD` |
| Grey block / hover | `bg-muted` / `bg-accent` | `#F4F4F4` / `#EFEFEF` |
| List row hover / divider inside a panel | `bg-row-hover` / `divide-divider-subtle` | `#F7F7F7` / `#EDEDED` |
| Count pill | `bg-count` / `text-count-foreground` | `#E2E2E2` / `#3D3D3D` |
| Accent | `bg-primary`, `ring` | `#1029D6`, hover `#0C20B0` |
| Danger | `text-destructive` | `#B42318` |
| Healthy | `text-success` / `bg-success-dot` | `#127A3A` / `#1F9D55` |
| Needs attention | `text-warning` / `bg-warning-bg` / `bg-warning-dot` | `#8A5300` / `#FFF3DC` / `#E8A317` |

`text-subtle-foreground` is 3.4:1 on white: use it only for text that can be missed (counts, run numbers, a dash for an empty value); hints, labels and errors use `text-muted-foreground` (6.5:1). Status icons and dots use `success-dot` and `warning-dot`, not Tailwind palette colors.

Charts use `--chart-1` to `--chart-5`; the billing credit bar uses `--credit-1` to `--credit-4`. A dark set of every token is defined under `.dark`; nothing in the app sets that class.

## Components

- **Radius** (variables `--r-*`; radius grows with size, nested corners use outer radius − padding − border):

  | Class | Value | Used for |
  | --- | --- | --- |
  | `rounded-xs` | 4px | kbd, inline code, the tail corner of a chat bubble |
  | `rounded-sm` | 6px | menu and select items, tooltips, segmented items, `sm` / `xs` buttons, small team avatars |
  | `rounded-md` | 8px | buttons, inputs, selects, sidebar rows, icon tiles, team avatars |
  | `rounded-lg` | 10px | menus, dropdowns, popovers, the segmented track, notice boxes |
  | `rounded-xl` | 12px | panels, list panels, cards, settings panels, sample tables and cover frames |
  | `rounded-2xl` | 16px | dialogs, sheets (inner edge only), chat bubbles, the chat composer |
  | `rounded-3xl` | 20px | the public closing call to action |
  | `rounded-full` | — | badges, switches, count pills, person avatars, status dots, the send button |

  Lines have no corners: dividers, underlined tabs and the FAQ rules stay straight. A list panel that holds hover rows adds `overflow-hidden` so the rows follow its corners.
- **Button** ([`button.tsx`](apps/web/components/ui/button.tsx)): `default` solid blue, `outline` white with a grey border (most secondary actions), `secondary`, `ghost`, `destructive` white with red text and border, `link`. Heights: default 36px, sm 32px, lg 40px. Only color transitions; no shadow or movement.
- **Badge** ([`badge.tsx`](apps/web/components/ui/badge.tsx)): small pill label (`rounded-full`). `warning` (needs action), `success`, `info` (light blue), `secondary` (grey).
- **Segmented control**: `Tabs` default style: grey `rounded-lg` track, selected item white with a border at `rounded-sm`.
- **Billing option grid** ([`billing-option-grid.tsx`](apps/web/components/billing-option-grid.tsx)): `rounded-lg` `@base-ui/react` `RadioGroup` / `Radio` grid for choosing plan tiers and credit top-up packs. Each cell leads with a `tabular-nums` primary figure (with an optional inline unit such as `/mo`), a supporting line below, and an optional quiet `secondary` badge (such as `Current`). Selected cells use `#1029D6` border, a 1px inset stroke and `bg-primary/5`; focus uses the standard `#1029D6` outline.
- **Focus**: controls (buttons, tabs, switches, links) show a 2px `ring` outline 2px outside; fields (input, textarea, select) turn their border `ring` with a 1px ring.
- **Connector credentials** use [`SecretField`](apps/web/components/connector-shared.tsx) for a label, optional help and a single-line or multiline control. Secret values always use a password input. Provider-specific application fields sit between Client Secret and permissions.
- **Avatars**: members use [`PersonAvatar`](apps/web/components/person-avatar.tsx) (solid colored circle, white initial, color chosen from the id); teams use `OrgAvatar` (`rounded-md` block, `rounded-sm` at 28px and below, inverted initial, or the uploaded image). The brand mark is [`WakaMark`](apps/web/components/waka-mark.tsx): a brand-blue circle with one open eye and one winking eye. `app/icon.svg`, `favicon.ico` and `apple-icon.png` use the same shape.
- **Icons**: [Lucide](https://lucide.dev); 18px with stroke 1.7 in the sidebar, 16px inline.

## Layout Patterns

- **Shell** ([`shell.tsx`](apps/web/components/shell.tsx)): a 248px sidebar on the left. At the top, the Waka mark, "Waka" and the current team (opens the team switcher); then the main navigation (Chat, Chat apps, Scheduled tasks, Integrations, Docs, Skills); at the bottom the account menu and the settings button. In settings the sidebar becomes the settings list (Team, Members, Billing when enabled, Profile) with "Back to Waka" on top. There is no top bar on desktop; on narrow screens a bar holding only the navigation toggle appears and the sidebar becomes a drawer.
- **Content area**: max width 1040px, 48px from the top. Docs list 976px; settings, Chat apps and integration pages 896px; Chat 768px.
- **Page header**: title 26px semibold, primary action at the top right.
- **Skills pages** (`/skills`, `/skills/[name]`; [`skills-sidebar.tsx`](apps/web/components/skills-sidebar.tsx), [`skill-file.tsx`](apps/web/components/skill-file.tsx)): the sidebar becomes a 272px skills navigation and the content area is a full-width white surface. Sidebar rows are 40px (skill rows 36px, file rows 34px, no icons); the selected row is grey with medium weight, not blue. The skills label is 13px grey with the count in a 20px-high grey block on the right. The reading page has one top bar of at least 60px (breadcrumb and actions). Markdown renders as body text in a column up to 760px; other text files go in a code viewer (a bordered panel up to 1040px wide whose header has the file name, language and line count, wrap and copy; the 52px line-number column cannot be selected). Code coloring has four classes, keyword, string, number and comment, set by `--code-keyword`, `--code-string`, `--code-number` and `--code-comment` in `globals.css` (a light and a dark value each, 4.5:1 or better on the card background). "About this skill" is a 380px popover under the info button. The skills home is one column up to 820px, with the steps stacked in a `bg-sidebar` panel.
- **Doc reader** (`/docs/<id>`, [`doc-reader.tsx`](apps/web/components/doc-reader.tsx)): no sidebar. A 56px white toolbar with a 1px bottom border sits over the published snapshot, which keeps its own reading theme in a frame filling the rest of the window. Left: ghost "Docs" back button, a 20px divider, then team › title (14px, title semibold) over a 12px grey line of visibility, version and time; visitors of a public link see the Waka mark and no team. Right: icon-only copy link, an outline "Download" menu (HTML, PDF, and attachments when there are any), the primary Share button for people who can manage the doc (outline with success text once public) and a ghost "⋯" menu. Notices (historical version, new version, errors) are bands under the toolbar. Below 768px only back, title, share and "⋯" stay; the rest moves into "⋯".
- **Lists**: one white bordered panel, rows separated by 1px lines. Left: avatar or icon; title 14px medium, then a 13px grey meta line separated by `·`; right: grey time or status and actions. Above the panel: a segmented filter, a search box and dropdowns.
- **Card grid**: the integrations catalog is an auto-fill grid with columns at least 280px wide; each card is a logo, a name and a one-line description, with the status on the right.
- **Settings panel**: a section title above a white panel; each row has the label on the left (with an optional line of grey text) and a 300px control on the right.
- **Billing** (`/billing`; [`billing-view.tsx`](apps/web/components/billing-view.tsx), [`billing-plan.tsx`](apps/web/components/billing-plan.tsx), [`billing-top-ups.tsx`](apps/web/components/billing-top-ups.tsx)): two equal columns for `Credits` and `Plan`. On Free, `Credits` focuses on balance, breakdown and runway while `Plan` shows the free summary above a 1px rule and the Team `BillingOptionGrid` with a full-width primary upgrade CTA carrying the selected monthly price (plus an `Upgrade to Team` shortcut in the zero-balance paused banner). On Team, `Plan` shows the active monthly price, monthly credits and an outline `Change plan` button; opening the plan dialog embeds `BillingOptionGrid` (with a `Current` badge on the active tier) so admins can switch tiers in place with live-updated proration or next-renewal details. Top-up packs in the top-up dialog reuse the same `BillingOptionGrid`.
- **Standalone pages** (sign-in, create team, pick team, accept invitation, join link, 404; see [`auth-shell.tsx`](apps/web/components/auth-shell.tsx); the root 404's JS ships with every page, so it does not import `auth-shell` and [`not-found-view.tsx`](apps/web/components/not-found-view.tsx) draws the same layout on its own): one centered 400px column. Waka mark top left, the current account top right (not on the sign-in page), language picker in the footer.
- **Status pages** ([`status-page.tsx`](apps/web/components/status-page.tsx)): every full-page error shares one layout: the Waka mark top left (the current account top right on doc pages), then one centered column with an illustration, a 32px title (26px on a phone), one grey line on what happened, and 44px actions side by side (primary first; stacked full width on a phone), with an optional small line under them (support link, error code). Illustrations: the root 404 is "4, the Waka mark, 4" with the brand mark unchanged; doc states are a tilted doc card with a round badge, a blue lock for no access, a grey cloud-off (dashed card) for a load error and a grey trash can for a deleted doc. Access denied and not found share one message so a link does not reveal whether a doc exists; a load error (5xx or network) says so and offers Retry instead.

## Interaction Choices

- A tooltip adds text to what the pointer is on; for anything with actions, use a popover opened by click.
- Reversible actions run immediately and offer "Undo". Irreversible actions confirm in place, for example disconnecting an integration. Consequential, bulk or must-stop actions use a dialog (AlertDialog), for example cancelling a scheduled task or deleting a team.
- A short form that needs no reference to the rest of the page: dialog. A long form that needs the page for reference: drawer (the integration details on a narrow screen are a bottom sheet). A form that is the main task: its own page.

## Copy and Naming

- UI copy says Team, not Organization.
- `/` is the public landing page. The console's first page is Chat (`/chat`). When a request says "home page", confirm which page is meant.
- Roles are admin and member. There is no Owner role.
- Third-party brand marks (sign-in buttons, chat-app logos, integration cards) come from the vendor's official brand assets with their original paths and colors. Cite the source in a code comment; do not redraw marks or take them from icon libraries.

## Motion

- Animate only transform and opacity; under reduced motion keep only necessary feedback.

## Typography

- Font: Inter (`next/font`, Latin subset) first, then the system stack and Chinese system fonts, with `sans-serif` as the last fallback. Body text is 14px.
- Headings use `text-wrap: balance`; body text uses `text-wrap: pretty`. Both apply globally to `h1`–`h4`, `p`, `li`, `dd` and the `*-title` / `*-description` slots.
- Chinese uses `line-break: strict` for strict punctuation rules. Spaces between Chinese and Latin text are written by hand in the copy; `text-autospace` is off because it splits file names and dates ("10 月 28 日 .xlsx").
- Bilingual and trilingual copy is chosen to fit the layout: in the same place no language should split a word across two lines or leave a large gap.
