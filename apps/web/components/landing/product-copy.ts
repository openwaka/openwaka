import type { SolutionPageId } from "@/lib/landing-path";

/**
 * The shape of the Product and Solutions pages' copy (`/product`, `/solutions/<page>`); the copy itself is `Product` in
 * messages/<locale>.json, read through next-intl (components/landing/messages.ts).
 *
 * `/product` says only how Waka works, as a coworker the whole team shares; the work it does for a job or an industry is
 * in Solutions: the audience pages (agencies, e-commerce brands, software and tech teams) next to the skill
 * playbooks. The task pages that used to sit under `/product/<task>` redirect to the matching Solutions page (next.config.ts).
 *
 * Like copy.ts, the copy states shipped behavior only. Where WhatsApp is set up, it works for numbers from Brazil, the EU
 * and EEA, and Türkiye; there Waka reads text, sends files back and has no scheduled tasks yet, so the copy never promises a scheduled
 * WhatsApp message. The chat samples and result tables are marked as samples and may use made-up names and numbers.
 */

/**
 * An audience page's Slack sample: who asks in which channel, Waka's reply in the thread and the spreadsheet it sends.
 * `sheet` is the first rows of that spreadsheet, shown when the file is opened: columns as the skill really writes them
 * (skills/<name>/solution.md), made-up values, and `mark` the column of a row's value the reply calls out. `note` says
 * what the rest of the sheet holds and what it leaves out.
 */
export type ChatSample = {
  label: string;
  chat: string;
  who: string;
  ask: string;
  askTime: string;
  reply: string;
  replyTime: string;
  file: string;
  sheet: { columns: readonly string[]; rows: readonly { cells: readonly string[]; mark?: number }[]; note: string };
};

type Item = { h: string; b: string };
type Qa = { q: string; a: string };

/** The `/product` sections the Product menu links to, in menu order; each is the section's id on the page. */
export const PRODUCT_SECTIONS = ["ask", "tools", "memory", "scheduled"] as const;
type ProductSectionId = (typeof PRODUCT_SECTIONS)[number];

/** How each page appears in the header menus, the footer and the cards that link to it. */
type MenuEntry = { menu: string; blurb: string };

type SolutionPageCopy = MenuEntry & {
  title: string;
  body: string;
  sample: ChatSample;
  /**
   * What the example's button puts in a new visitor's chat box. Unlike `sample.ask`, it must work with nothing connected:
   * a task from `jobs` that runs on public data, about the visitor's own business and with no made-up name.
   */
  tryPrompt: string;
  /** `href`: the playbook (`/solutions/<skill>`) or Solutions page that covers the task (lib/landing-copy.test.ts checks it). */
  jobs: { title: string; items: readonly (Item & { href: `/solutions/${string}` })[] };
  why: { title: string; items: readonly [Item, Item, Item] };
  faq: readonly Qa[];
};

/** One `/product` section: its heading and one or two sentences. */
type Section = { title: string; body: string };

/**
 * `/product`, a section per question a team asks about a new coworker. Every claim has a source in knowledge/manual
 * (overview, channel-slack, connected-accounts, memory, skills, scheduled-tasks, approvals, data-and-privacy,
 * credits-and-billing, unsupported-and-boundaries).
 *
 * WhatsApp is not live on openwaka.com yet, so this page, its metadata and the Product menu name web chat, Slack and
 * Telegram only. At WhatsApp launch, add it back:
 * - card.rows "Works in": "Web chat, Slack, Telegram and WhatsApp" / "网页聊天、Slack、Telegram、WhatsApp" /
 *   "Chat na web, Slack, Telegram e WhatsApp".
 * - ask.body, last sentence: "The same Waka is in web chat, Telegram and WhatsApp." / "网页聊天、Telegram 和 WhatsApp
 *   里也是同一位 Waka。" / "É a mesma Waka no chat da web, no Telegram e no WhatsApp."
 * - Meta.product.overview.description: "…in web chat, Slack, Telegram and WhatsApp…" / "在网页聊天、Slack、Telegram 和
 *   WhatsApp 里…" / "…no chat da web, no Slack, no Telegram e no WhatsApp…".
 * - faq "What can't Waka do yet?": "It doesn't join WhatsApp or Telegram group chats…" / "它不进 WhatsApp 和 Telegram
 *   群聊…" / "Ela não entra em grupos do WhatsApp nem do Telegram…".
 */
type ProductOverviewCopy = {
  kicker: string;
  title: string;
  body: string;
  /** The hero's job card: Waka's role, where it works, who uses it and when. */
  card: { label: string; badge: string; rows: readonly { k: string; v: string }[] };
  ask: Section;
  tools: Section & { points: readonly string[] };
  /** `ask`: what an admin says to turn a conversation into a team skill (after "@Waka"). */
  memory: Section & { ask: string; playbooks: string };
  scheduled: Section & { points: readonly string[] };
  approvals: Section;
  team: Section & { shared: { title: string; items: readonly string[] }; private: { title: string; items: readonly string[] } };
  solutions: Section;
  faq: readonly Qa[];
};

export type ProductSharedCopy = {
  /** Header menu labels and the menus' extra entries. */
  menu: {
    product: string;
    solutions: string;
    byRole: string;
    overview: MenuEntry;
    /** The Product menu's links to `/product` sections, by their anchor. */
    sections: Record<ProductSectionId, MenuEntry>;
    trust: MenuEntry;
    explore: string;
    /** The Resources menu: Docs, the homepage sections (one line on each) and Support. */
    resources: { label: string; docs: MenuEntry; channels: string; integrations: string; faq: string; support: MenuEntry; partners: MenuEntry };
  };
  sample: string;
  you: string;
  /** Where WhatsApp AI chat is available, said wherever the pages name WhatsApp. */
  whatsappMarkets: string;
  steps: { title: string; items: readonly [Item, Item, Item] };
  forWho: string;
  /** Heading over the other audience pages at the foot of an audience page. */
  alsoFor: string;
  open: string;
  playbooks: {
    title: string;
    read: string;
    seeDeliverable: string;
    promptsTitle: string;
    /** The link from the Solutions menu to the playbook library. */
    all: string;
    /** The playbook library (`/playbooks`): its title, one sentence, the "all" tab and the tabs' accessible name. */
    library: { title: string; body: string; all: string; filter: string };
  };
  cta: { title: string; body: string };
};

export type ProductMessages = {
  shared: ProductSharedCopy;
  overview: ProductOverviewCopy;
  solutions: Record<SolutionPageId, SolutionPageCopy>;
};
