import type { CATEGORY_LABEL_KEYS } from "./connector-categories";
import type { Locale } from "./locale";

export type ListedPlugin = {
  /** Saved with every installation from the list. Never change it or give it to another plugin. */
  id: string;
  /** The name in the plugin's manifest. A team can install one plugin of each name. */
  packageName: string;
  name: string;
  author: string;
  license: string;
  category: keyof typeof CATEGORY_LABEL_KEYS;
  /** One plain sentence for the owner of a company. */
  summary: Record<Locale, string>;
  /** "owner/name" on GitHub, the plugin's folder there ("" for the top) and the full commit a person read. */
  repository: string;
  directory: string;
  commit: string;
  skills: string[];
  services: { name: string; domain: string }[];
  /** A file of ours under public/ whose licence is clear. Without one the card shows the package icon. */
  icon?: `/${string}`;
};

const slack = { name: "Slack", domain: "mcp.slack.com" };
const hubspot = { name: "HubSpot", domain: "mcp.hubspot.com" };
const notion = { name: "Notion", domain: "mcp.notion.com" };
const canva = { name: "Canva", domain: "mcp.canva.com" };

/**
 * The plugins we picked and read, for the Integrations page. Change it in a pull request, together with everything that
 * differs at the new commit: docs/skills.md#recommended-plugins.
 */
export const listedPlugins: ListedPlugin[] = [
  {
    id: "marketing", packageName: "marketing", name: "Marketing", author: "Anthropic", license: "Apache-2.0", category: "marketing",
    summary: {
      en: "Plan campaigns, write posts and emails, and report on what worked.",
      zh: "策划营销活动，撰写帖子和邮件，并总结哪些做法有效。",
      "pt-BR": "Planeje campanhas, escreva posts e e-mails e veja o que funcionou.",
      de: "Kampagnen planen, Beiträge und E-Mails schreiben und auswerten, was funktioniert hat.",
    },
    repository: "anthropics/knowledge-work-plugins", directory: "marketing", commit: "cda82fc853026cda5cfac488ea6d931cf5c89859",
    skills: ["brand-review", "campaign-plan", "competitive-brief", "content-creation", "draft-content", "email-sequence", "performance-report", "seo-audit"],
    services: [
      slack, canva, { name: "Figma", domain: "mcp.figma.com" }, hubspot, { name: "Amplitude", domain: "mcp.amplitude.com" },
      { name: "Amplitude EU", domain: "mcp.eu.amplitude.com" }, notion, { name: "Ahrefs", domain: "api.ahrefs.com" },
      { name: "Similarweb", domain: "mcp.similarweb.com" }, { name: "Klaviyo", domain: "mcp.klaviyo.com" },
      { name: "Supermetrics", domain: "mcp.supermetrics.com" },
    ],
  },
  {
    id: "customer-support", packageName: "customer-support", name: "Customer support", author: "Anthropic", license: "Apache-2.0", category: "communication",
    summary: {
      en: "Sort customer requests, draft replies, and turn solved cases into help articles.",
      zh: "整理客户请求，起草回复，并把已解决的问题写成帮助文章。",
      "pt-BR": "Organize os pedidos dos clientes, prepare respostas e transforme casos resolvidos em artigos de ajuda.",
      de: "Kundenanfragen sortieren, Antworten entwerfen und aus gelösten Fällen Hilfeartikel machen.",
    },
    repository: "anthropics/knowledge-work-plugins", directory: "customer-support", commit: "cda82fc853026cda5cfac488ea6d931cf5c89859",
    skills: ["customer-escalation", "customer-research", "draft-response", "kb-article", "ticket-triage"],
    services: [
      slack, { name: "Intercom", domain: "mcp.intercom.com" }, hubspot, { name: "Guru", domain: "mcp.api.getguru.com" },
      { name: "Atlassian", domain: "mcp.atlassian.com" }, notion,
    ],
  },
  {
    id: "finance", packageName: "finance", name: "Finance", author: "Anthropic", license: "Apache-2.0", category: "finance",
    summary: {
      en: "Prepare the month-end close, compare accounts, and explain changes in your numbers. US accounting rules.",
      zh: "准备月末结账，核对账目，并解释数字的变化。以美国会计准则为准。",
      "pt-BR": "Prepare o fechamento do mês, confira as contas e explique as variações nos números. Segue as regras contábeis dos EUA.",
      de: "Den Monatsabschluss vorbereiten, Konten abgleichen und Veränderungen erklären. Nach US-Rechnungslegung.",
    },
    repository: "anthropics/knowledge-work-plugins", directory: "finance", commit: "cda82fc853026cda5cfac488ea6d931cf5c89859",
    skills: ["audit-support", "close-management", "financial-statements", "journal-entry", "journal-entry-prep", "reconciliation", "sox-testing", "variance-analysis"],
    services: [{ name: "BigQuery", domain: "bigquery.googleapis.com" }, slack],
  },
  {
    id: "canva", packageName: "canva", name: "Canva", author: "Canva", license: "Apache-2.0", category: "design_media",
    summary: {
      en: "Create, edit and resize Canva designs such as flyers, social posts and thumbnails.",
      zh: "在 Canva 中制作、修改传单、社交帖子和视频封面等设计，并调整尺寸。",
      "pt-BR": "Crie, edite e redimensione designs no Canva, como panfletos, posts e miniaturas.",
      de: "Canva-Designs wie Flyer, Social-Media-Beiträge und Vorschaubilder erstellen, bearbeiten und in der Größe anpassen.",
    },
    repository: "canva-sdks/canva-skills", directory: "plugins/canva", commit: "ffc3ebd735436f53bd6c5bf2e4cb2dc188b613cf",
    skills: [
      "canva-agent-guide", "canva-autofill", "canva-brand-check", "canva-bulk-create", "canva-cli", "canva-create-flyer", "canva-design-feedback",
      "canva-edit-design", "canva-implement-feedback", "canva-instagram-post", "canva-resize-for-social-media", "canva-social-media-campaign",
      "canva-template-autofill-setup", "canva-thumbnail-maker",
    ],
    services: [canva],
  },
  {
    id: "stripe", packageName: "stripe", name: "Stripe", author: "Stripe", license: "MIT", category: "finance",
    summary: {
      en: "Choose and set up a way to take payments with Stripe. Mostly for people who build your website or app.",
      zh: "选择并设置 Stripe 收款方式。主要适合负责开发网站或应用的人。",
      "pt-BR": "Escolha e configure como receber pagamentos com o Stripe. Indicado principalmente para quem desenvolve seu site ou app.",
      de: "Zahlungen mit Stripe auswählen und einrichten. Vor allem für alle, die Ihre Website oder App entwickeln.",
    },
    repository: "stripe/ai", directory: "providers/agent-plugins/plugin", commit: "335fe82ee80360ef58431ed621446dcc5ecad105",
    skills: [
      "connect-recommend", "connect-required-verification-information", "metronome", "stripe-apps", "stripe-best-practices", "stripe-bfcm-dashboard",
      "stripe-directory", "stripe-docs", "stripe-implementation-planner", "stripe-pay", "stripe-projects",
    ],
    services: [{ name: "Stripe", domain: "mcp.stripe.com" }],
  },
  {
    id: "amazon-seller", packageName: "amazon-selling-partner", name: "Amazon seller", author: "Amazon", license: "Apache-2.0", category: "cross_border_ecommerce",
    summary: {
      en: "Check sales, stock and listings in your Amazon seller account, and prepare fixes for you to approve.",
      zh: "查看亚马逊卖家账号的销量、库存和商品页，并准备好修改供你确认。",
      "pt-BR": "Consulte vendas, estoque e anúncios da sua conta de vendedor na Amazon e prepare correções para você aprovar.",
      de: "Verkäufe, Bestand und Angebote in Ihrem Amazon-Verkäuferkonto prüfen und Korrekturen zur Freigabe vorbereiten.",
    },
    repository: "amzn/selling-partner-agentic-toolkit", directory: "", commit: "4563bfcb17ff4d921361530053118a8ca9eeaa67",
    skills: [
      "fba-inbound-management", "finance-month-end-closer", "invite-secondary-users", "listing-buyability", "listing-compliance", "listing-issues",
      "listing-searchability", "listing-troubleshooter", "seller-analytics", "sp-api-knowledge", "stockout-prevention", "support-case-helper",
    ],
    services: [{ name: "Amazon Selling Partner", domain: "sellingpartner-ai.amazon.com" }],
  },
];

/** The address of exactly what was read. */
export const listedSource = ({ repository, directory, commit }: ListedPlugin) =>
  "https://github.com/" + repository + "/tree/" + commit + (directory && "/" + directory);

/** The entry a plugin was installed from, once the list names another commit for it. */
export const reviewedUpdate = (item: { listed?: string; commit?: string }) =>
  listedPlugins.find(plugin => plugin.id === item.listed && plugin.commit !== item.commit);
