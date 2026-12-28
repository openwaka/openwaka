---
name: Waka
description: Console design system: rounded corners on a fixed radius scale, flat panels, #1029D6 as the only accent
theme: console
components_source:
  - https://github.com/shadcn-ui/ui
---

# Design Specification · Waka

The console (sign-in, team pages, every page in the sidebar) follows the rules below. For what each console page does, see [Console pages](docs/architecture.md#console-pages).

## Public Pages

The public site uses a warm paper background, dark ink, cobalt for actions and a little orange in the drawings. The full-width meeting scene introduces Waka as a member of the team. The night landscape closes the page. Use the matching spot illustrations for tasks, groups and examples. Keep the artwork out of the accessibility tree when the adjacent text covers the same information. Keep real app samples in the visual language of their own chat surface.

[Editorial CSS](apps/web/components/landing/editorial.css) scopes these styles to marketing. DM Sans is the reading face and Instrument Serif sets headings. The Chinese display stack uses system serif fonts. A heading on a marketing page and the title of a documentation page pass their copy through [`keepWords`](apps/web/components/landing/keep-words.tsx), which keeps each Chinese word on one line; a test fails for a heading that does not. It joins only the characters its lists name, so add a word it cuts to `EXTRA` there. The headings inside a documentation article do not go through it. Font files and licenses ship locally. Keep the console on Inter. Marketing stays light, while the [documentation](apps/web/app/docs.css) has a white light theme and a dark theme.

The pages are Server Components rendered per locale. English, Chinese and Brazilian Portuguese copy lives in `messages/<locale>.json`, the product manual and the skill sources. Keep large data sets and long articles on the server. Interactive controls receive only the copy they need.

| [Homepage](docs/images/marketing-home.webp) | [Monthly allowance picker](docs/images/pricing-picker.webp) |
| --- | --- |
| ![Waka at the whiteboard with the team above the introduction and launch film](docs/images/marketing-home.webp) | ![All five monthly credit options visible on a 720px-tall screen](docs/images/pricing-picker.webp) |

### Share cards

[Card headlines](apps/web/i18n/share-cards.json) use the unprefixed public path as their key. Each translation has two lines separated by `\n`. The [template](scripts/share-cards/card.html) sets the second line in cobalt and pairs the text with the corresponding editorial illustration. The homepage, integrations and Docs have dedicated artwork alongside the template.

With Chrome and Noto Serif CJK SC installed, run `pnpm og:render / /pricing` to render specific paths or omit the paths to render every translation. Check the results at thumbnail size and commit the JPEGs under [public/og](apps/web/public/og) with their sources. Neither the application build nor a crawler request needs a browser or external fonts.

### Navigation

The [sticky header](apps/web/components/landing/landing-nav.tsx) has Product, Solutions and Resources disclosures, followed by Integrations and Pricing. When partner applications are enabled, show the localized Partner program link immediately after Pricing in both the header and the mobile drawer. The Product overview links to product sections and security. Solutions groups the audience pages and up to four playbooks per category. Resources links to documentation, help, homepage sections and the library. Disclosure panels support hover, click, Escape, focus exit and outside clicks. The mobile drawer loads on demand. Preserve language switching, social links and session-aware entry points. The [footer](apps/web/components/landing/channel-links.tsx) includes language links for crawlers.

### Homepage

1. The [panoramic hero](apps/web/components/landing/landing-view.tsx) includes a repository link, a two-line headline, an introduction with inline chat logos and a primary action. The launch video loads on demand in a native dialog.
2. The [interactive demo](apps/web/components/landing/home-demo.tsx) shows Slack, WhatsApp and Telegram. Each app has its own sample conversations. The demo pauses off screen and respects reduced motion. Preserve the chat app anchors.
3. The integration wall links to the searchable directory. Follow it with the rotating headline, collaboration sample, coworker capabilities, chat apps and setup steps.
4. [Team examples](apps/web/components/landing/team-examples.tsx) pair a real task prompt with an expandable spreadsheet sample. Users can open the relevant audience page or take that prompt to chat.
5. Task comparisons, an [open-source section](apps/web/components/landing/open-source.tsx) with deployment and release links, an approval example and the shared plan grid lead to the FAQ and closing call to action. Keep the answers visible to crawlers and consistent with structured data.

When [live demo booking](docs/deploy/env.md#auth-and-email) is configured, pair the primary hero action with an outlined booking link and put the video below them. Between the plans and FAQ, explain the session and offer the same booking link and a sales contact. With two hosts, both links open the booking page of the host whose working day fits the visitor's clock, and a text link offers the other host's times. Every booking page opens in a new tab.

### Product and resources

- [Product](apps/web/components/landing/product-view.tsx) covers how to ask, tools, memory and skills, scheduled work, approvals, shared and private spaces, and the team profile. Link into relevant solutions and security. Old task pages under `/product` redirect to Solutions.
- Audience pages under `/solutions` pair a scene from each industry with a Slack handoff and expandable spreadsheet. Follow with relevant tasks, playbooks, reasons, setup, FAQ and related audiences.
- The [playbook library](apps/web/components/landing/playbook-library-view.tsx) filters by [category](apps/web/lib/skill-categories.ts). Its pictures match [skill pages](apps/web/components/landing/skill-solution-view.tsx). Supply a task drawing in `public/editorial/tasks` and register it in [illustration.tsx](apps/web/components/landing/illustration.tsx) or use category art. Console covers stay independent. Keep outcome summaries, report samples, steps, prompts and FAQs in `skills/<slug>/solution.md`. An article named in `UNPUBLISHED_SOLUTION_SLUGS` ([skill-solutions.ts](apps/web/lib/skill-solutions.ts)) has no public page, menu or library entry and redirects to the library; its console card stays. The playbook CTA opens chat with a prompt, preserving it through login.
- [Integrations](apps/web/app/(landing)/[locale]/integrations/page.tsx) combines text search with categories. Choosing a tool opens a chat prompt about connecting it. Include a link to the full catalog, setup guides and team examples.
- [Slack](apps/web/app/(landing)/[locale]/slack/page.tsx) pairs Add to Slack and localized help with the product page’s still Slack thread. Keep the three setup steps, AI accuracy warning and Slack plan requirements visible without expanding anything. Show the team card first during installation and four dismissible next steps after consent.
- [Partner program](apps/web/app/(landing)/[locale]/experts/page.tsx) uses the handshake illustration on the page and its share cards. The opening example matches the calculator defaults. Link the two audience examples to the Slack demo and prospecting playbook. Calculate commission using the public Team tiers and combined manual and automatic top-ups. Keep the blank email template inside the referral step, separate from the partner application. Show the time to reach the payout threshold separately from accrued commission, then show the referral process, partner kit, FAQ and night scene. All application links use the same destination.
- The support directory searches titles, summaries and groups from published documentation. Security explains permissions and approvals. Mobile and desktop readers can jump to document sections on security, support and legal pages. Documentation uses the Fumadocs notebook layout and keeps its own search, article navigation and Markdown links.

### Pricing

The [plan grid](apps/web/components/landing/pricing-view.tsx) compares Free, hosted Team and Self-Hosted. Reuse it on the homepage. The [tier picker](apps/web/components/landing/pricing-tier-picker.tsx) opens a radio group with five monthly credit amounts and prices. Use arrows, Home and End to change the selection. Enter commits the choice and Escape closes the menu. Reveal the entire menu when it opens near the bottom of the screen. The price and billing action reflect the selected allowance. The link preserves the tier through sign-in and preselects the matching allowance when available to a free team. Actual plan changes happen in Billing. The self-hosted option links to the repository.

Show how model work, paid lookups and scheduling affect usage, followed by top-ups, spend order, rollover, the shared balance, FAQs and a billing link. Do not present variable work as having a guaranteed credit price.

### Public content rules

- Copy states shipped behavior only. Samples are marked as samples and may use made-up names, files and numbers, but what Waka does in them is what it really does.
- Present Waka as a coworker in web chat, WhatsApp, Telegram and Slack. Show Slack channels for group conversations and identify sample reports as examples.
- WhatsApp copy says what ships: AI chat works for numbers from Brazil, the EU and EEA, and Türkiye; Waka reads photos and PDFs, transcribes voice notes and sends files back; scheduled results arrive only within 24 hours of the member's last message, and every page that offers a scheduled WhatsApp result says so.
- No customer quotes, ratings, outcome numbers or catalog counts.

## Design Principles

1. **Real component behavior**: interaction uses shadcn `base-nova` and the accessible primitives of `@base-ui/react` (Dialog, AlertDialog, Select, Tabs, Switch, Sidebar, Table), styled with Tailwind CSS v4. The primitives handle Escape, focus trapping and focus return.
2. **Rounded, flat, one accent**: corners follow the radius scale below; panels are white with a 1px border and no shadow; only overlays (dialogs, menus, dropdowns, toasts) have a shadow. The accent is used only for primary buttons, selected states, focus rings and the current value in charts. One exception: an applied discount at checkout, where the coupon stub and the amount saved are blue.
3. **Show real state**: pages show the team's data and say what matters once, where it matters: a chat app that is not linked says so; a connection says whether it is personal or shared with the team. No "demo" or "local" badges.
4. **Three languages**: the whole console is available in English, Chinese and Brazilian Portuguese, and the first visit follows the browser language. The switch is in the account menu and on the Profile page and does not reload the page. Text people write stays as written.

## Tokens

Values live in the variables of [`globals.css`](apps/web/app/globals.css). Components use them through Tailwind class names; business components do not define their own colors.

| Purpose | Variable / class | Light |
| --- | --- | --- |
| Canvas | `bg-background` | `#FBFBFB` |
| Panel, input | `bg-card` | `#FFFFFF` |
| Sidebar / selected row of a second column | `bg-sidebar` / `bg-sidebar-accent` | `#F7F7F7` / `#EAEAEA` |
| Open page in the main navigation: block / hover / text and icon | `bg-sidebar-selected` / `bg-sidebar-selected-hover` / `text-sidebar-selected-foreground` | `#E6EAFD` / `#DCE2FC` / `#1029D6` |
| Daily pages in the narrow sidebar | `text-sidebar-strong` | `#2B2B2B` |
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

The [native client](apps/client/nsh.json) keeps its own light and dark set in the same greys. Its accent marks Waka itself and what the person can act on: the main button, a tick, a link, and news that waits for them. A pale tint of it marks the person's own messages, chosen days and second-choice buttons. Only the sign-in page is a blue area, on a wide window a panel beside the buttons. Sidebar, sheets and bars stay grey.

### Spacing

Padding, margins and gaps use these steps and nothing between them: 0, 2, 4, 6, 8, 12, 16, 20, 24, 32, 40, 48, 64 and 80px (Tailwind `0`, `0.5`, `1`, `1.5`, `2`, `3`, `4`, `5`, `6`, `8`, `10`, `12`, `16`, `20`), the steps of [Atlassian's spacing scale](https://atlassian.design/foundations/spacing/). The closer two things belong, the smaller the step between them ([Carbon](https://carbondesignsystem.com/building-blocks/foundations/spacing/overview) and [Fluent](https://fluent2.microsoft.design/layout) rest on the same idea), so a gap inside a group is always smaller than the gap around it. The same role takes the same step on every page:

| Step | Used for |
| --- | --- |
| 2, 6 | inside a small control, or an icon beside 12px text: badges, compact buttons, captions |
| 4 | title to its description, label to its hint |
| 8 | icon or dot to its label, buttons and badges side by side, choices of one set, page title to its description |
| 12 | section title to its content, tiles of one set, an icon beside a block of text |
| 16 | the title and groups of a panel, both sides of a divider in it, view tabs to their content, panel padding on a phone |
| 20 | panel padding |
| 24 | between panels and cards, page header to a line under it |
| 32 | page header to content, between page sections |
| 40, 48 | page edges on a wide screen: sides, top and bottom |
| 64, 80 | around a page with little on it |

Component heights, icon sizes, column widths and the fixed measures under Layout Patterns are not spacing. A `px` step (1px) only lines up borders.

### Type size

| Class | Size | Used for |
| --- | --- | --- |
| `text-xs` | 12px | chart axes, badges, counts, captions |
| `text-2sm` | 13px | hints, details, table rows |
| `text-sm` | 14px | body text, controls, page descriptions |
| `text-md` | 15px | chat and long reading, the title of an option |
| `text-lg` | 18px | titles of sections, cards and dialogs |
| `text-2.5xl` | 26px | page title, the figure in a small card |
| `text-3xl` | 30px | the one large figure of a panel |

`text-2sm`, `text-md` and `text-2.5xl` are ours, defined once in the theme of `globals.css`. Weight and color separate two texts of the same size; do not add a size between two steps.

`pnpm lint` fails on a spacing or font-size class off these scales and names the nearest step ([`console-scale.mjs`](apps/web/eslint/console-scale.mjs)). Files written before the scales are in its `NOT_CONVERTED` list, which only gets shorter: convert a file and take it off. The public site is not checked.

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
- **Billing usage** ([`billing-usage-view.tsx`](apps/web/components/billing-usage-view.tsx)) uses the same segmented tabs as channel filters, once for the page and once for its Overview, Team, Activity and Automations views. A row of figure cards comes first. Bar charts use `chart-1` with the value on hover or focus, and arrow keys move between bars. Member, task, channel and model tables share a row layout with a proportional bar, runs, share of period spend and credits. Activity rows lead with the channel icon and link only what the reader can open. On narrow screens the tables stack. Profile's Usage reuses the [same parts](apps/web/components/usage-parts.tsx). Usage shows credits with `tabular-nums`, never money.
- **Billing option grid** ([`billing-option-grid.tsx`](apps/web/components/billing-option-grid.tsx)): `rounded-lg` `@base-ui/react` `RadioGroup` / `Radio` grid for choosing plan tiers and credit top-up packs. Each cell leads with a `tabular-nums` primary figure (with an optional inline unit such as `/mo`), a supporting line below, and an optional quiet `secondary` badge (such as `Current`). Selected cells use `#1029D6` border, a 1px inset stroke and `bg-primary/5`; focus uses the standard `#1029D6` outline. `layout="list"` (checkout) puts one option per row in a single `rounded-xl` panel: radio, credits, then the price at the right edge, with the regular price struck through beside a discounted one, or under it on a phone. The selected row uses `bg-primary/5` without a border.
- **Focus**: controls (buttons, tabs, switches, links) show a 2px `ring` outline 2px outside; fields (input, textarea, select) turn their border `ring` with a 1px ring.
- **Connector credentials** use [`SecretField`](apps/web/components/connector-shared.tsx) for a label, optional help and a single-line or multiline control. Secret values always use a password input. Provider-specific application fields sit between Client Secret and permissions.
- **Avatars**: members use [`PersonAvatar`](apps/web/components/person-avatar.tsx) (solid colored circle, white initial, color chosen from the id); teams use `OrgAvatar` (`rounded-md` block, `rounded-sm` at 28px and below, inverted initial, or the uploaded image). The brand mark is [`WakaMark`](apps/web/components/waka-mark.tsx): a brand-blue circle with one open eye and one winking eye. `app/icon.svg`, `favicon.ico` and `apple-icon.png` use the same shape.
- **Icons**: [Lucide](https://lucide.dev); 18px with stroke 1.7 in the sidebar, 16px inline. In the narrow sidebar the daily pages use 1.9 and the open page 2.1, so an icon gets heavier with the name under it.

## Layout Patterns

- **Automations** use one row for every kind ([`reminder-parts.tsx`](apps/web/components/reminder-parts.tsx)). A clock marks a schedule and a bolt marks an event. Then come the title, what starts it, the destination, the creator, the last or next run and the status. Paused and failing rows keep their place. The trigger filter sits beside search, and the status tabs count both kinds. Creation is one form. **When should it start?** is a segmented control below the instruction, and its two choices swap only the fields that differ.
- **The automation form** uses a single muted 13px line above the form actions for the local run time, time zone and destination. Let it wrap on phones.
- **Unread automation** ([detail page](apps/web/components/reminder-detail-view.tsx)). The question uses the muted banner of a paused automation, with **Keep** first and **Pause** as an outline button. Once it runs weekly, the same banner has one button, **Back to the usual schedule**. The buttons wrap under the text on narrow screens.
- **Automation runs** keep recovery actions inside the affected row. Show the small outline **Send again** button below the saved result notice. While sending, disable the button. If delivery is uncertain, direct the reader to check the chat and omit the button.
- **Automations started by an event** open their details in place, while scheduled ones open their own page. App sources show the app and account together, with the last event time and any source error in the expanded row. A page watch names the site and the interval as its trigger and shows its last check in place of the last run. Actions sit in a menu at the end of the row. Expanded rows leave 12 px above the first detail and wrap actions and long values on narrow screens. A reconnected source shows a paused badge and a reminder to check the account before resuming. A script appears in a read-only monospace block that scrolls inside its own `rounded-lg` border. Keep the segmented control for handler type. Creation and editing share the **Send results to** select, with app logos and available destinations only. Slack channel selection adds a channel picker and a one-line audience warning. For Script, a disclosure below the editor opens a JSON sample and a scrollable preview. Editing either input hides stale results. Credential fields pair a selectable value with a copy button. Destructive removal uses the shared alert dialog.
- **Activity** ([activity-view.tsx](apps/web/components/activity-view.tsx)) has two lists. **Waiting for you** is one bordered card, longest wait first, with a semibold title and what is needed on the second line. **Handled** stands below without a card, in muted text under a heading per day, with an icon and a word for how each item ended. The whole row is the link. A primary dot marks what the member has not opened. Dismiss and Remove appear on hover and keyboard focus. On narrow screens Dismiss is always visible, Remove is left out, and the filters scroll sideways in one line.
- **System routines** ([system-routines-view.tsx](apps/web/components/system-routines-view.tsx)) are the last choice in the trigger filter. Each row has the title, one line on what the routine does and the next check or pause reason. Admins get one button: turn on, pause or resume. The list has no search, calendar or create action.

- **Shell** ([`shell.tsx`](apps/web/components/shell.tsx)): an 88px sidebar on the left that is the same on every page. There is no top bar on desktop. It is narrow to leave the width to the pages.
  - **Items** ([`sidebar-rail.tsx`](apps/web/components/sidebar-rail.tsx)): 76px wide and at least 50px high, an 18px icon over a 12px name. A name breaks only between words, onto two lines at most, and is never cut. A word that does not fit in bold gets a shorter name here only (`navRemindersShort`, `navConnectorShort`, `navSettingsShort`), with the full one in a tooltip, for screen readers and as the page title.
  - **Order**: the team menu; Chat, Activity while its flag is on, Goals when they are on for the team in Slack or web chat or the member can see one, Docs; a line; Chat apps, Automations, Integrations, Skills; then **Set up Waka** while a setup step is left, Settings and the account menu. The first group is daily work, so it is darker and heavier (`text-sidebar-strong`, medium). The line has 10px above and below and 14px at its sides.
  - **Open page**: a light blue block with the name and icon in the accent, semibold. Here blue and not the usual grey: with a small name under each icon, a grey block is hard to tell from hover. Lists in a second column keep the grey, so one blue block on the screen says where you are.
  - **Counts** sit at the top right corner of the icon, 16px high, up to `99+`. Activity counts the waiting items the member has not opened, white on `bg-primary-hover`. Goals is amber. They are not the grey count pill, because they ask the member to do something. While setup holds an admin, items that are not open yet have a small lock there and the lighter style of the second group.
  - **Menus** open to the right, 6px from the sidebar. **Set up Waka** ([`setup-card.tsx`](apps/web/components/setup-card.tsx)) shows the steps done in a ring. Its popover has the progress bar, the credits left to unlock and one button, and a close button once the required steps are done.
  - **Short screens**: only the navigation scrolls, with the browser's thin scrollbar, and the open page's item is brought into view. The team menu and everything below the navigation stay.
  - **Second column**: settings (200px: Team, Members, Billing when enabled, Profile) and skills (248px).
  - **Narrow screens**: a bar with only the navigation toggle, and a 288px drawer with the same groups as 44px rows, name beside icon and count at the right. It has the setup card, and the account menu and Settings side by side. In settings and skills their list takes the place of the main navigation, with a way back on top.
- **Model picker** ([`ModelPicker`](apps/web/components/model-picker.tsx)) uses the shared Select in settings rows and Slack channel dialogs. Show the inherited choice first and tier labels only in the open list. Members see shared settings as text.
- **Slack connection notice** ([Chat apps](apps/web/components/bots-view.tsx)). Keep retry first for admins. Show Web chat as a quieter underlined link when setup allows it. Let the actions wrap on narrow screens.
- **Slack channel picker** ([dialog](apps/web/components/slack-channel-onboarding-dialog.tsx)). Reuse the same search, checkbox list and count action during setup and on the Slack settings page. Keep joined rows disabled, label shared channels, and stack actions on small screens.
- **Chat composer** ([chat](apps/web/components/chat-view.tsx)). During a turn, show the two send modes above the text field and keep Stop beside Send. Place queued drafts above the composer, with a single preview line and explicit actions. Use one dashed drop target across the conversation and keep the inline paste action on its file chip. A suggested next message stands in the empty box in the placeholder color and wraps in full, followed by a `Tab` key hint, or a fill arrow on touch screens, the only part that takes a tap.
- **Chat app row** ([`ChannelRow`](apps/web/components/channel-card.tsx)). Every app on Chat apps is one row in its group's panel: 40px logo tile, name, one status line, actions on the right. Connected is a `success` dot and label with one detail after it. The actions are primary `Open chat` then outline `Manage`, or one outline `Connect`; only Slack keeps its branded button. Rows are equally high, and on a phone the actions wrap under the status. Settings, notes and Disconnect go behind Manage, never on the row. A new app uses `ChannelRow` and joins the [consistency spec](scripts/e2e/specs/web-chat-apps-consistency.spec.mjs).
- **Manage a chat app.** A team app opens a page on [`ChannelSettingsPage`](apps/web/components/channel-settings.tsx) with Connection, Access and Channels in that order; actions for one section sit beside its heading. A personal app opens [`ChatAppDialog`](apps/web/components/chat-app-dialog.tsx). Both use one [`DisconnectButton`](apps/web/components/disconnect-button.tsx), which always asks first and says what is lost. Settings on these pages and in their dialogs save when chosen, so there is no Save button; a choice that opens access or costs credits everywhere asks first, and the confirming button names the action.
- **Content area**: max width 1040px, 48px from the top. Docs list 976px; settings, Chat apps and integration pages 896px; Chat 768px.
- **Page header**: title 26px semibold, primary action at the top right.
- **Skills pages** (`/skills`, `/skills/[name]`; [`skills-sidebar.tsx`](apps/web/components/skills-sidebar.tsx), [`skill-file.tsx`](apps/web/components/skill-file.tsx)): a 248px skills list stands beside the narrow sidebar and the content area is a full-width white surface. Sidebar rows are 40px (skill rows 36px, file rows 34px, no icons); the selected row is grey with medium weight, not blue. The skills label is 13px grey with the count in a 20px-high grey block on the right. The reading page has one top bar of at least 60px (breadcrumb and actions). Markdown renders as body text in a column up to 760px; other text files go in a code viewer (a bordered panel up to 1040px wide whose header has the file name, language and line count, wrap and copy; the 52px line-number column cannot be selected). Code coloring has four classes, keyword, string, number and comment, set by `--code-keyword`, `--code-string`, `--code-number` and `--code-comment` in `globals.css` (a light and a dark value each, 4.5:1 or better on the card background). "About this skill" is a 380px popover under the info button. The skills home is at most 980px wide. The sidebar has a My preferences row on top, under Upload for admins, then the team and provided skills in two groups. It has no row for the skills home: Skills in the main navigation opens it. My preferences is read-only, in a column up to 768px, aligned left with the skills home, with a lock and "Only you can see this" beside its title. Admins see teaching and upload cards above recent skill counts and the gallery. The Web chat menu puts the admin credit shortcut first with a localized description.
- **Doc sharing** ([dialog](apps/web/components/doc-share-dialog.tsx)): show Specific people, Team members and Public link in one bordered radio group. Specific people expands the shared [teammate picker](apps/web/components/connector-access.tsx) with three 56px rows, dividers and border (172px). Keep the saved link until a change succeeds. Confirm public access changes inline. When more people would see live data, a warning-tinted review panel names each account and shows its fields with up to three rows in a 12px bordered table that scrolls sideways. The primary button then reads **Share live data**.
- **Doc reader** (`/p/<id>`, [`doc-reader.tsx`](apps/web/components/doc-reader.tsx)): no sidebar. A 56px white toolbar with a 1px bottom border sits over the published snapshot, which keeps its own reading theme in a frame filling the rest of the window. Left: ghost "Docs" back button, a 20px divider, then team › title (14px, title semibold) over a 12px grey line of visibility, version and time; visitors of a public link see the Waka mark and no team. Right: icon-only copy link, an outline "Download" menu (HTML, PDF, and attachments when there are any), the primary Share button for people who can manage the doc (outline with success text once public) and a ghost "⋯" menu. Notices (historical version, new version, errors) are bands under the toolbar. Below 768px only back, title, share and "⋯" stay; the rest moves into "⋯". A site adds its data status to the grey line: "Data updated 14:05", and in warning text "Data out of date, from 11:05" or "Live data unavailable". It has no icon and stays beside visibility below 768px, where version and time hide. A link on a site first opens an alert dialog with the whole address in a monospace block.
- **Sites in the Docs list** ([`docs-view.tsx`](apps/web/components/docs-view.tsx)): a Doc whose current version has live data carries a secondary **Site** badge beside its title and says "site" in its menu. Sites have no filter, icon or page of their own.
- **Interactive HTML Docs** ([`doc-ui-kit.ts`](packages/db/src/doc-ui-kit.ts)): Docs published from HTML carry an inline kit with its own `--waka-*` tokens and `--chart-1` to `--chart-5`, separate from the console tokens. It is white and slate with one cobalt accent (`#2563EB`). Cards and tables have a 1px border, a 12px radius and no shadow. Controls are 36px high with an 8px radius, pills 32px, badges 22px with a soft tint, matching border and optional dot. Only the dropdown menu floats. Every `<select>` becomes a keyboard-accessible menu unless it is `multiple` or has `data-native`. Page defaults have no specificity, so an author's own styles win. Four-column grids drop to two columns at 900px. Two and three columns stack at 640px.
- **Tables in chat** (`[data-streamdown="table"]` in [`globals.css`](apps/web/app/globals.css)): one white bordered panel with a grey header row and no height limit; copy, download and full screen sit above its right edge. Each cell reserves up to 24 characters of width, so a wide table scrolls sideways, with a fade on the edge that hides more columns.
- **Replies in chat** (`.chat-reply` in [`globals.css`](apps/web/app/globals.css), [`chat-reply-parts.tsx`](apps/web/components/chat-reply-parts.tsx)): 15px body; headings 17px and 15px semibold with 20–24px above; lists hang their grey markers outside the text; quotes are upright grey text with a 2px left rule; links keep the body weight with a light underline; code blocks are one panel with a grey header like tables. Files and Docs that stand alone are 12px cards up to 384px wide: a 40px tinted type tile, the name, a 12px grey type line, and a download or open icon. Email addresses read as body text with a dotted underline and copy on click. A ghost Copy icon button sits under each finished reply.
- **Lists**: one white bordered panel, rows separated by 1px lines. Left: avatar or icon; title 14px medium, then a 13px grey meta line separated by `·`; right: grey time or status and actions. Above the panel: a segmented filter, a search box and dropdowns.
- [Account tool permissions](apps/web/components/tool-policy-table.tsx) use a flat divided panel and a three-way segmented control. On narrow screens the control sits below the tool name and description.
- The [integrations catalog](apps/web/components/connector-view.tsx) uses one **card grid** per tab with auto-fill columns at least 280px wide. **All** and **Connected** each show a service once. **All** has no pages: cards keep coming as the list scrolls, and Back returns to the same card. The result heading and sort stay at the top of the screen. Categories sit in a sticky column beside the results where two cards still fit next to it, and become a select in the heading's place otherwise. Keep the name above a one-line description that truncates before the status. Show active counts in **Team**, **Shared**, **Private** order, separated by a middle dot, and omit zero counts. The **Custom** tab combines team REST APIs and MCP servers. **Add Custom** in the header offers both types. [API details](apps/web/components/custom-api-detail.tsx) use **Tools** and **Settings**. Reuse the account permission controls and [credential fields](apps/web/components/custom-api-form.tsx) on the private setup page. Keep secrets blank on edit and show the replacement warning before saving.
- On the [Integrations page](docs/integrations.md#integration-tools), the built-in AIsa card spans the whole grid, stays first in every order and carries an info badge on a light accent background. Only this card wraps its description. [Platform and account pages](apps/web/components/unified-integrations.tsx) reuse the account panels, status badges, tool permissions and settings rows of the detail page. Each row names the kind of account, never its provider, and a page has one **Add account** button.
- The [integration detail page](apps/web/components/connector-accounts.tsx) groups visible accounts into **Team**, **Shared** and **Private** panels in that order. Shared rows say how many teammates have the account, or who shares it. Each nonempty panel has a heading and a [count pill](apps/web/components/connector-shared.tsx) covering all statuses. Leave 24px between panels and keep the scope in the heading. On narrow screens, place status badges and the reconnect action below the account details. With no accounts, show the zero count and a single dashed empty state. After an account is added, one dismissible panel of example requests may sit above the groups, with the same rows and spacing.
- **Automation templates** ([shared browser and setup](apps/web/components/automation-templates.tsx)) use a ruled grid on the public gallery and a single column of bordered cards in New automation. Search and category filters stack on phones. Scope and installation status stay with the title. Offer one optional connection at a time, then a chat handoff. Keep Custom selected on entry and preserve the draft across tab switches.
- **Settings panel** ([`settings-panel.tsx`](apps/web/components/settings-panel.tsx)): a section title above a white panel; each row has the label on the left (with an optional line of grey text) and a 300px control, a button or a `Switch` on the right. Fields and buttons stack under the text on a phone; a switch stays beside it. Use `SwitchRow` for anything that is on or off, with what it allows or costs under the label. Settings that need no text input save on change with a "Saved" toast, disable only their own control meanwhile and return to the saved value on failure ([`useAutoSave`](apps/web/lib/use-auto-save.ts)). In [Team settings](apps/web/components/team-settings-view.tsx), use the shared Select for immediate tone changes. Pair the resizable Textarea with a character count and explicit Save button. Hide Save for members with read-only access. An outline link opens brand setup in chat.
- **Billing** (`/billing`; [`billing-view.tsx`](apps/web/components/billing-view.tsx), [`billing-plan.tsx`](apps/web/components/billing-plan.tsx), [`billing-top-ups.tsx`](apps/web/components/billing-top-ups.tsx)): two equal columns for `Credits` and `Plan`. On Free, `Credits` focuses on balance, breakdown and runway while `Plan` shows the free summary above a 1px rule and the Team `BillingOptionGrid` with a full-width primary upgrade CTA carrying the selected monthly price (plus an `Upgrade to Team` shortcut in the zero-balance paused banner). On Team, `Plan` shows the active monthly price, monthly credits and an outline `Change plan` button; opening the plan dialog embeds `BillingOptionGrid` (with a `Current` badge on the active tier) so admins can switch tiers in place with live-updated proration or next-renewal details. Top-up packs in the top-up dialog reuse the same `BillingOptionGrid`.
- **Setup** (`/setup`; [`setup-view.tsx`](apps/web/components/setup-view.tsx), [`starter-reward.tsx`](apps/web/components/starter-reward.tsx)): 720px column. With starter credits, a panel on top holds the blinking Waka mark, the unlocked credits as the one large number, and an 8px track with a part per stage, sized by its credits. The steps are one list panel: number (a check on `success-dot` when done), title, what the step brings, action at the right; only the next step's action is solid blue. What a step brings is an `info` badge (`+4,000 credits`) until it unlocks and a `success` badge after, or grey text when it is not credits. A grey row with a lock between the required steps and the rest names what they open and turns green once they do. New credits pop in once with a few sparks; elsewhere in the console a toast with the same sparks announces them.
- **Checkout** (`/checkout`; [`checkout-view.tsx`](apps/web/components/checkout-view.tsx), [`billing-promotion.tsx`](apps/web/components/billing-promotion.tsx)): the standalone page layout with a content width up to 880px, a Billing link top right and the same 28px title and language picker. Left: the title, the team (the shared Select when there are several) and the tiers as a list. Right: the bill in one white panel, with the amount due as the one large number and a full-width button to Stripe. An applied offer turns the bill into a coupon. Its `bg-primary/5` stub shows the Waka mark, the money saved and the code, above a dashed line with a notch at each edge. Without an offer the stub holds the code input and the line is solid. Only a real discount gets the coupon. On a phone the bill follows the tiers. Members and subscribed teams see a title, one grey line on what to do next and the team picker, without a panel.
- **Standalone pages** (sign-in, create team, pick team, accept invitation, join link, 404; see [`auth-shell.tsx`](apps/web/components/auth-shell.tsx); the root 404's JS ships with every page, so it does not import `auth-shell` and [`not-found-view.tsx`](apps/web/components/not-found-view.tsx) draws the same layout on its own): one centered 400px column. Waka mark top left, the current account top right (not on the sign-in page), language picker in the footer.
- **Status pages** ([`status-page.tsx`](apps/web/components/status-page.tsx)): every full-page error shares one layout: the Waka mark top left (the current account top right on doc pages), then one centered column with an illustration, a 32px title (26px on a phone), one grey line on what happened, and 44px actions side by side (primary first; stacked full width on a phone), with an optional small line under them (support link, error code). Illustrations: the root 404 is "4, the Waka mark, 4" with the brand mark unchanged; doc states are a tilted doc card with a round badge, a blue lock for no access, a grey cloud-off (dashed card) for a load error and a grey trash can for a deleted doc. Access denied and not found share one message so a link does not reveal whether a doc exists; a load error (5xx or network) says so and offers Retry instead.

- **Live browser** (`/browser/<session>`; [`live-browser-view.tsx`](apps/web/components/live-browser-view.tsx)): the website fills the window under one header row with the site's address, a status line and the actions, the one that gives the browser back in solid blue. On a phone, the status line takes a full row under the address and is never cut, and a keyboard and a paste button join the actions. Escape leaves the website for keyboard users.

### Goals

One idea carries the goal pages ([`goal-pane.tsx`](apps/web/components/goal-pane.tsx), [`goal-parts.tsx`](apps/web/components/goal-parts.tsx)): the conversation is the main chat, and the plan runs down the right beside it.

- **Conversation**: `/chat` and the goal pages render the same list (`ChatMessages` in [`chat-view.tsx`](apps/web/components/chat-view.tsx)), with the same avatar, text, bubbles, cards, message box and scrolling. Change it there and never restyle it for goals. It fills the space between the header and the message box and opens at its end.
- **What a goal adds to it**: what Waka wrote down is a quiet line at its time (`ChatLine`), like the one for a clicked option, and so is how the goal ended, under the result. Where the conversation goes from one day to another, the date stands centred between the messages at 12px muted. A conversation of today has no date, and no message has a clock time. What the main chat has no place for follows the last message as body text in line with Waka’s words: why the goal is paused, with **Resume**, or the reached cap, with the field that raises it. No headline, panel or label that says what it is.
- **Step line** (`GoalRoute`): a vertical 2px line with a dot per step. Done steps are solid and muted, the current one is a larger dot in the color of the state with its name in semibold, later ones are hollow. A short tick below the current step says when the next check is. The end point is what done means. A plan of more than six steps folds: the step before the current one and the next two stay. A single step is never folded. `GoalTrack` is the same line lying down, for rows and the phone bar.
- **State color** (`--now`): blue while Waka works, amber while it waits for a person, grey while paused, green when done. It colors the current dot and nothing else on the page except the state badge.
- **Side column**: 280px with the step line, credits as a 2px bar, and who can see the goal as three plain radio rows. The names of chosen people stand under the current choice with **Change**, up to three and then a count. No cards. It scrolls by itself when it is taller than the page. Below 900px it folds into one line above the conversation (current step, next check or credits, and the horizontal line under them) and opens over the page on tap. Escape closes it.
- **List**: goals that wait for the member are open rows between hairlines, led by their question at 18px. The others are the usual list panel with title, progress, horizontal step line and next check. Ended goals are muted. Only an admin has the segmented **Mine / Team** switch, which keeps its place above the headline.
- **The team’s goals** use the same rows. Each also names its owner, how long it has waited and the credits it used. The headline counts what has waited longer than a day, and that wait is the only text in a row’s grey that is foreground and medium. Private goals are one row per person with numbers, and nothing to open.
- **Plan card** ([`goal-plan-card.tsx`](apps/web/components/goal-plan-card.tsx)): the step line in a white card with accounts, credits and first check below it. Each account is a row led by its label; the service stands on the right only when the label does not end with it. The cap is edited in place. The same card appears in the main chat.
- **New goal**: one question as the title, one message box and three examples that fill it.
- **An added person** gets the same page without its controls. The owner’s name stands where the buttons are, the choices of an open question are a numbered list, a card has no buttons, and one line at the end says whether they can answer or whom Waka waits for. In a paused or ended goal one muted line takes the place of the message box.
- **Anyone in the team** gets the added person’s page for a goal that is open to the team. The muted line in place of the message box names the owner, who can add them. Nothing asks them for an answer.
- **Names in the conversation** appear once others can write: 13px muted above what someone else wrote, on the left, once for lines in a row. The member’s own words stay on the right without a name.
- **A handover** is the last line of the conversation. The owner reads one line with **Take back**. The person it is offered to reads what changes above **Accept** and **Decline**. Nobody else sees it. An admin reads the goal of someone who left the team in the same place, above a single **Take over**. A muted line replaces the message box, and the panel beside it leaves out who can see the goal. The new goal starts with one quiet line, the underlined link **Earlier conversation**.
- **A teammate’s goal from Slack** is the same page with one message: Waka’s words on how far it is, or the result. The owner’s name stands where the buttons are. It has no empty places where controls would be. The button to its thread stands in place of the message box.

### Custom domains in Share

The [domain controls](apps/web/components/doc-domains.tsx) follow the link in Share. The saved access and the selected option must both be public to add or check an address. Otherwise show only connected addresses, with a Paused badge and Remove. Use an Input and an outline Add button. Give each address a flat bordered panel with a wrapping hostname and a status badge. Use warning for DNS and a failed check, secondary for certificate issuance and success for a live link. Each pending record has selectable, wrapping name and value fields with separate copy buttons. Keep Check again and Remove together and confirm removal in place. Let the dialog scroll vertically at phone widths.

## Interaction Choices

- Keep a failed message together with its attachments. If the composer already contains a new draft, show the failed one separately above it and enable Restore when the composer is empty.
- A tooltip adds text to what the pointer is on; for anything with actions, use a popover opened by click.
- Reversible actions run immediately and offer "Undo". Irreversible actions confirm in place, for example disconnecting an integration. Consequential, bulk or must-stop actions use a dialog (AlertDialog), for example cancelling an automation or deleting a team.
- A short form that needs no reference to the rest of the page: dialog. A long form that needs the page for reference: drawer (the integration details on a narrow screen are a bottom sheet). A form that is the main task: its own page.

## Copy and Naming

- UI copy says Team, not Organization.
- `/` is the public landing page. The console's first page is Chat (`/chat`). When a request says "home page", confirm which page is meant.
- Roles are admin and member. There is no Owner role.
- Third-party brand marks (sign-in buttons, chat-app logos, integration cards) come from the vendor's official brand assets with their original paths and colors. Cite the source in a code comment; do not redraw marks or take them from icon libraries.

## Motion

- Animate only transform and opacity; under reduced motion keep only necessary feedback.
- When something changes its place, move it there. [`Glide`](apps/web/components/goal-parts.tsx) moves elements that keep their `data-flip` name between two arrangements (240ms, no overshoot) and fades in new ones (180ms). Text that only grows moves nothing.

## Typography

- Font: Inter (`next/font`, Latin subset) first, then the system stack and Chinese system fonts, with `sans-serif` as the last fallback. Body text is 14px.
- Headings use `text-wrap: balance`; body text uses `text-wrap: pretty`. Both apply globally to `h1`–`h4`, `p`, `li`, `dd` and the `*-title` / `*-description` slots.
- Chinese uses `line-break: strict` for strict punctuation rules. Spaces between Chinese and Latin text are written by hand in the copy; `text-autospace` is off because it splits file names and dates ("10 月 28 日 .xlsx").
- Bilingual and trilingual copy is chosen to fit the layout: in the same place no language should split a word across two lines or leave a large gap.
