import type { Locale } from "@/lib/locale";
import type { PlaybookCategory } from "@/lib/skill-categories";
import { COMPILED_SOLUTION_SLUGS, compiledSolutionOf, isSkillSolutionPage, skillSolutionLocalePath } from "@/lib/skill-solutions";

/** A Waka playbook's category, or `team` for a skill the team wrote (team skills are not in the gallery). */
type SkillCategory = PlaybookCategory | "team";
type SkillSetupKind = "aisa" | "ready" | "team";

/**
 * The brand kit launches from Team settings. It and the file-format utilities stay active
 * in the agent runtime but are hidden from the `/skills` UI gallery
 * so the page stays focused on outcome-oriented playbooks and team skills.
 */
export const HIDDEN_UTILITY_MANAGED_SKILLS: ReadonlySet<string> = new Set(["brand-kit", "docx", "pdf", "pptx", "xlsx"]);

export function isGalleryManagedSkill(name: string): boolean {
  return !HIDDEN_UTILITY_MANAGED_SKILLS.has(name);
}

type LocalizedText = Record<Locale, string>;

export type SkillShowcaseCover = {
  src: string;
  alt: string;
};

type ShowcaseTemplate = {
  category: PlaybookCategory;
  setup: Exclude<SkillSetupKind, "team">;
  featured: boolean;
  order: number;
  cover?: { src: string; alt: LocalizedText };
  title: LocalizedText;
  tagline: LocalizedText;
  deliverable: LocalizedText;
  prompts: Record<Locale, readonly string[]>;
};

export type SkillShowcaseCard = {
  name: string;
  source: "managed" | "team";
  category: SkillCategory;
  setup: SkillSetupKind;
  featured: boolean;
  enabled: boolean;
  shadowed: boolean;
  title: string;
  tagline: string;
  deliverable: string;
  prompts: readonly string[];
  filesCount: number;
  cover?: SkillShowcaseCover;
  /** Localized public `/solutions/<skill>` article URL when the skill has a published article (lib/skill-solutions.ts). */
  solutionHref?: string;
};

/** Fallback metadata for managed skills that do not yet have a `skills/<name>/solution.md`. */
const MANAGED_SHOWCASE_FALLBACK: Record<string, ShowcaseTemplate> = {
  "client-report": {
    category: "ads-social",
    setup: "ready",
    featured: false,
    order: 12,
    title: { en: "Client reports", zh: "客户周报与月报", "pt-BR": "Relatórios por cliente", de: "Kundenberichte" },
    tagline: {
      en: "Draft each client’s weekly or monthly report using their previous layout and combined return on ad spend.",
      zh: "沿用每位客户上次的格式，分客户起草周报或月报，汇总各渠道的广告支出回报率。",
      "pt-BR": "Prepare relatórios semanais ou mensais no modelo de cada cliente, com o retorno consolidado sobre o investimento em anúncios.",
      de: "Erstellen Sie Wochen- oder Monatsberichte im bisherigen Format jedes Kunden mit dem kanalübergreifenden ROAS.",
    },
    deliverable: {
      en: "Separate drafts and a list of missing inputs",
      zh: "分客户报告草稿和缺件清单",
      "pt-BR": "Rascunhos separados e lista de dados faltantes",
      de: "Ein Entwurf pro Kunde und eine Liste fehlender Angaben",
    },
    prompts: {
      en: ["Draft this week’s reports from the attached templates. Put clients with missing files on hold.", "Use last month’s layout. Calculate blended ROAS from total attributed revenue and total spend for each client."],
      zh: ["按附件里的历史模板分客户起草本周周报，资料不齐的客户先暂停。", "沿用上月格式，按客户汇总归因收入和广告花费，再算综合 ROAS。"],
      "pt-BR": ["Prepare os relatórios desta semana com os modelos anexos. Deixe em espera os clientes com arquivos faltantes.", "Use o modelo do mês passado. Calcule o ROAS de cada cliente com a receita atribuída total e o gasto total."],
      de: ["Nutze die beigefügten Vorlagen für die Wochenberichte. Stelle Kunden mit fehlenden Dateien zurück.", "Nutze das Format vom Vormonat. Berechne den ROAS je Kunde aus dem gesamten zugeordneten Umsatz und den gesamten Werbekosten."],
    },
  },
  "contract-reconciliation": {
    category: "commerce",
    setup: "ready",
    featured: false,
    order: 13,
    title: { en: "Contract reconciliation", zh: "合同与应收核对", "pt-BR": "Conciliação de contratos", de: "Vertragsabgleich" },
    tagline: {
      en: "Check signatures, media orders and outstanding balances as of a date you choose.",
      zh: "按指定截止日核对合同签署状态、媒体订单和应收余额。",
      "pt-BR": "Confira assinaturas, pedidos de mídia e saldos a receber na data escolhida.",
      de: "Prüfen Sie Unterschriften, Mediabuchungen und offene Forderungen zum gewählten Stichtag.",
    },
    deliverable: {
      en: "Discrepancies and missing records by contract",
      zh: "逐份合同的差异和待补凭证",
      "pt-BR": "Divergências e documentos faltantes por contrato",
      de: "Abweichungen und fehlende Belege je Vertrag",
    },
    prompts: {
      en: ["Which contracts lacked a signature at month-end? Compare them with the media orders.", "Reconcile receivables as of June 30. List later payments separately."],
      zh: ["截至月末，哪些合同还缺签？请和媒体订单逐一核对。", "核对截至 6 月 30 日的应收余额，之后到账的款项另列。"],
      "pt-BR": ["Quais contratos estavam sem assinatura no fim do mês? Compare com os pedidos de mídia.", "Confira os valores a receber em 30 de junho. Liste à parte os pagamentos posteriores."],
      de: ["Bei welchen Verträgen fehlten zum Monatsende Unterschriften? Vergleiche sie mit den Mediabuchungen.", "Prüfe die offenen Forderungen zum 30. Juni. Liste spätere Zahlungen getrennt auf."],
    },
  },
  "client-profitability": {
    category: "commerce",
    setup: "ready",
    featured: false,
    order: 14,
    title: { en: "Client profitability", zh: "客户项目损益", "pt-BR": "Rentabilidade por cliente", de: "Rentabilität je Kunde" },
    tagline: {
      en: "Check what each project earned after actual hours, labor rates and other costs.",
      zh: "按实际工时、对应费率和其他成本核算每个客户项目的盈亏。",
      "pt-BR": "Calcule o resultado de cada projeto com as horas trabalhadas, o custo por hora e as demais despesas.",
      de: "Ermitteln Sie Gewinn oder Verlust je Projekt anhand der geleisteten Stunden, Kostensätze und weiteren Ausgaben.",
    },
    deliverable: {
      en: "Project results and gaps in cost data",
      zh: "分项目损益和待补成本项",
      "pt-BR": "Resultado por projeto e custos a confirmar",
      de: "Projektergebnisse und fehlende Kostenangaben",
    },
    prompts: {
      en: ["Use the approved timesheets and rates to check project margins. Omit individual rates from the summary.", "Which projects lost money last month? Flag missing costs separately."],
      zh: ["用获准使用的工时表和费率核算项目利润率，摘要里不要列出个人费率。", "上月哪些项目亏损？成本数据不全的项目请单列。"],
      "pt-BR": ["Calcule as margens com as horas e taxas autorizadas. Omita os valores individuais no resumo.", "Quais projetos deram prejuízo no mês passado? Separe os que têm custos incompletos."],
      de: ["Berechne die Projektmargen mit den freigegebenen Zeiten und Sätzen. Lass persönliche Stundensätze in der Übersicht weg.", "Welche Projekte machten letzten Monat Verlust? Führe Projekte mit fehlenden Kostendaten getrennt auf."],
    },
  },
  "renewal-triage": {
    category: "leads",
    setup: "ready",
    featured: false,
    order: 15,
    title: { en: "Renewal priorities", zh: "续约风险排查", "pt-BR": "Prioridades de renovação", de: "Anstehende Verlängerungen" },
    tagline: {
      en: "Review signs of churn using your renewal window, price increase rules and contact restrictions.",
      zh: "按你指定的续约时间范围和涨价规则排查流失信号，标注联系限制。",
      "pt-BR": "Avalie sinais de perda de clientes conforme o prazo de renovação, as regras de reajuste e as restrições de contato.",
      de: "Prüfen Sie Kündigungssignale anhand Ihrer Verlängerungsfristen, Preisgrenzen und Kontaktvorgaben.",
    },
    deliverable: {
      en: "Renewal groups with reasons and contact restrictions",
      zh: "续约分组、判断依据和联系限制",
      "pt-BR": "Grupos de renovação com motivos e restrições de contato",
      de: "Verlängerungen nach Gruppe mit Begründung und Kontaktvorgaben",
    },
    prompts: {
      en: ["Review renewals in the next 30 days. Flag price increases strictly above 5%.", "Group upcoming renewals by churn signals and flag anyone we must not contact. Draft only."],
      zh: ["检查未来 30 天内的续约，只标记涨幅严格超过 5% 的项目。", "按流失信号给即将续约的客户分组，标明禁止联系的客户，只起草清单。"],
      "pt-BR": ["Confira as renovações dos próximos 30 dias. Marque apenas reajustes acima de 5%.", "Agrupe as renovações por sinais de cancelamento e destaque clientes que não podemos contatar. Prepare só a lista."],
      de: ["Prüfe die Verlängerungen der nächsten 30 Tage. Markiere nur Preiserhöhungen von mehr als 5 %.", "Gruppiere anstehende Verlängerungen nach Kündigungssignalen und markiere Kontaktsperren. Erstelle nur die Liste."],
    },
  },
  "ad-spend-audit": {
    category: "ads-social",
    setup: "ready",
    featured: false,
    order: 16,
    title: { en: "Ad spend check", zh: "广告花费巡检", "pt-BR": "Conferência de gastos com anúncios", de: "Werbeausgaben prüfen" },
    tagline: {
      en: "Compare daily spend with account limits, the overall cap and the planned pace.",
      zh: "对照各账户上限和总限额，检查当天广告花费及消耗进度。",
      "pt-BR": "Compare o gasto diário com os limites por conta, o teto total e o ritmo previsto.",
      de: "Vergleichen Sie die Tagesausgaben mit den Kontolimits, dem Gesamtlimit und dem geplanten Verlauf.",
    },
    deliverable: {
      en: "Limit breaches, pacing gaps and unknowns",
      zh: "超限项、进度偏差和无法判断的项目",
      "pt-BR": "Limites excedidos, desvios de ritmo e dados pendentes",
      de: "Überschreitungen, Planabweichungen und offene Punkte",
    },
    prompts: {
      en: ["Check today’s spend against each account’s limit and the combined cap. Leave budgets unchanged.", "Compare spend through noon with the planned pace. Mark missing figures as unknown."],
      zh: ["核对今天各账户花费和合计花费是否超限，不调整预算。", "检查截至中午的花费是否符合计划进度，缺数据的地方标为未知。"],
      "pt-BR": ["Confira os gastos de hoje por conta e no total contra os respectivos limites. Mantenha os orçamentos.", "Compare o gasto até o meio-dia com o ritmo planejado. Marque dados ausentes como desconhecidos."],
      de: ["Prüfe die heutigen Ausgaben je Konto und insgesamt gegen die jeweiligen Limits. Lass die Budgets unverändert.", "Vergleiche die Ausgaben bis Mittag mit dem Plan. Kennzeichne fehlende Werte als unbekannt."],
    },
  },
};

/** Turn a slug like `weekly-sales-report` into `Weekly sales report` when no curated title exists. */
export function humanizeSkillName(name: string): string {
  const words = name.split(/[-_]+/).filter(Boolean);
  if (words.length === 0) return name;
  return words.map((word, index) => (index === 0 ? word[0]!.toUpperCase() + word.slice(1) : word)).join(" ");
}

/** Build a `/chat?prompt=...` URL that prefills the Web Chat composer with `/<skill-name> <request>`. */
export function skillChatHref(name: string, prompt?: string): string {
  const text = prompt?.trim() ? `/${name} ${prompt.trim()}` : `/${name} `;
  return `/chat?${new URLSearchParams({ prompt: text }).toString()}`;
}

/** Command text to copy into WhatsApp or Telegram. */
export function skillCommandText(name: string, prompt?: string): string {
  return prompt?.trim() ? `/${name} ${prompt.trim()}` : `/${name}`;
}

/** The same for a Slack message. Slack takes a message that starts with a slash as one of its own commands and refuses to send it. */
export function slackSkillText(name: string, prompt?: string): string {
  return `@Waka ${skillCommandText(name, prompt)}`;
}

export type ConnectedSkillChannel = {
  id: "whatsapp" | "telegram" | "slack";
  openUrl: string;
};

function validWhatsappChannelUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return /^https:\/\/wa\.me\/\d+$/.test(trimmed) ? trimmed : null;
}

function validTelegramChannelUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return /^https:\/\/t\.me\/[a-z0-9_]+$/i.test(trimmed) ? trimmed : null;
}

function validSlackChannelUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value.trim());
    if (url.origin !== "https://slack.com" || url.pathname !== "/app_redirect") return null;
    const app = url.searchParams.get("app")?.trim() ?? "";
    const team = url.searchParams.get("team")?.trim() ?? "";
    if (!/^[A-Za-z0-9_-]+$/.test(app) || !/^[A-Za-z0-9_-]+$/.test(team)) return null;
    return `https://slack.com/app_redirect?${new URLSearchParams({ app, team })}`;
  } catch {
    return null;
  }
}

/** Combine connected WhatsApp, Telegram, and Slack channel states into launchable skill targets. */
export function resolveConnectedSkillChannels(input: {
  channelViews: readonly { platform: string; phase: string; openUrl: string | null }[];
  telegram?: { linked?: unknown; openUrl?: unknown } | null;
  slack?: { connected?: unknown; openUrl?: unknown } | null;
}): ConnectedSkillChannel[] {
  const result: ConnectedSkillChannel[] = [];
  const whatsapp = input.channelViews.find((view) => view.platform === "whatsapp" && view.phase === "connected");
  const waUrl = whatsapp ? validWhatsappChannelUrl(whatsapp.openUrl) : null;
  if (waUrl) result.push({ id: "whatsapp", openUrl: waUrl });

  const tgUrl = input.telegram?.linked === true ? validTelegramChannelUrl(input.telegram.openUrl) : null;
  if (tgUrl) result.push({ id: "telegram", openUrl: tgUrl });

  const slackUrl = input.slack?.connected === true ? validSlackChannelUrl(input.slack.openUrl) : null;
  if (slackUrl) result.push({ id: "slack", openUrl: slackUrl });

  return result;
}

/** Build a deep link that opens Waka in a connected external chat app, prefilling the skill command where supported. */
export function skillChannelHref(channel: ConnectedSkillChannel, name: string, prompt?: string): string {
  const command = skillCommandText(name, prompt);
  const url = new URL(channel.openUrl);
  url.searchParams.set("text", command);
  return url.toString();
}

function managedShowcaseOf(name: string): (ShowcaseTemplate & { hasSolutionArticle: boolean }) | undefined {
  const solution = compiledSolutionOf(name);
  if (solution) {
    const coverSrc = solution.locales.en.cover?.src;
    return {
      category: solution.category,
      setup: solution.setup,
      featured: solution.featured,
      order: solution.order,
      ...(coverSrc
        ? {
            cover: {
              src: coverSrc,
              alt: {
                en: solution.locales.en.cover?.alt ?? solution.locales.en.title,
                zh: solution.locales.zh.cover?.alt ?? solution.locales.zh.title,
                "pt-BR": solution.locales["pt-BR"].cover?.alt ?? solution.locales["pt-BR"].title,
                de: solution.locales.de.cover?.alt ?? solution.locales.de.title,
              },
            },
          }
        : {}),
      title: {
        en: solution.locales.en.title,
        zh: solution.locales.zh.title,
        "pt-BR": solution.locales["pt-BR"].title,
        de: solution.locales.de.title,
      },
      tagline: {
        en: solution.locales.en.tagline,
        zh: solution.locales.zh.tagline,
        "pt-BR": solution.locales["pt-BR"].tagline,
        de: solution.locales.de.tagline,
      },
      deliverable: {
        en: solution.locales.en.deliverable,
        zh: solution.locales.zh.deliverable,
        "pt-BR": solution.locales["pt-BR"].deliverable,
        de: solution.locales.de.deliverable,
      },
      prompts: {
        en: solution.locales.en.prompts,
        zh: solution.locales.zh.prompts,
        "pt-BR": solution.locales["pt-BR"].prompts,
        de: solution.locales.de.prompts,
      },
      hasSolutionArticle: isSkillSolutionPage(name),
    };
  }
  if (Object.hasOwn(MANAGED_SHOWCASE_FALLBACK, name)) {
    return { ...MANAGED_SHOWCASE_FALLBACK[name]!, hasSolutionArticle: false };
  }
  return undefined;
}

/** Resolve curated or fallback presentation metadata for any managed or team skill. */
export function showcaseForSkill(input: {
  name: string;
  description: string;
  source: "managed" | "team";
  enabled: boolean;
  shadowed?: boolean;
  filesCount: number;
}, locale: Locale): SkillShowcaseCard {
  const curated = input.source === "managed" ? managedShowcaseOf(input.name) : undefined;
  if (curated) {
    return {
      name: input.name,
      source: "managed",
      category: curated.category,
      setup: curated.setup,
      featured: curated.featured,
      enabled: input.enabled,
      shadowed: Boolean(input.shadowed),
      title: curated.title[locale],
      tagline: curated.tagline[locale],
      deliverable: curated.deliverable[locale],
      prompts: curated.prompts[locale],
      filesCount: input.filesCount,
      ...(curated.cover ? { cover: { src: curated.cover.src, alt: curated.cover.alt[locale] } } : {}),
      ...(curated.hasSolutionArticle ? { solutionHref: skillSolutionLocalePath(input.name, locale) } : {}),
    };
  }
  return {
    name: input.name,
    source: input.source,
    category: "team",
    setup: "team",
    featured: false,
    enabled: input.enabled,
    shadowed: Boolean(input.shadowed),
    title: humanizeSkillName(input.name),
    tagline: input.description,
    deliverable: locale === "zh" ? "按团队技能约定交付" : locale === "pt-BR" ? "Entregável definido pela equipe" : locale === "de" ? "Vom Team festgelegtes Ergebnis" : "Team-defined output",
    prompts: [],
    filesCount: input.filesCount,
  };
}

/** Order cards so enabled flagship playbooks lead, followed by team skills, then other ready skills, then disabled ones. */
export function sortShowcaseCards(cards: readonly SkillShowcaseCard[]): SkillShowcaseCard[] {
  return [...cards].sort((a, b) => {
    if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
    const orderA = a.source === "managed" ? (managedShowcaseOf(a.name)?.order ?? 90) : 50;
    const orderB = b.source === "managed" ? (managedShowcaseOf(b.name)?.order ?? 90) : 50;
    if (orderA !== orderB) return orderA - orderB;
    return a.name.localeCompare(b.name);
  });
}

/** Pick up to `limit` featured Waka playbooks for the Web Chat quick-start strip; team skills are not listed. */
export function featuredChatStarters(
  managed: readonly { name: string; description: string; files: string[]; enabled: boolean; shadowed: boolean }[],
  team: readonly { name: string; description: string; paths: string[]; enabled: boolean }[],
  locale: Locale,
  limit = 4,
): SkillShowcaseCard[] {
  const teamNames = new Set(team.filter((skill) => skill.enabled).map((skill) => skill.name));
  const cards = managed
    .filter((skill) => skill.enabled && isGalleryManagedSkill(skill.name) && !teamNames.has(skill.name))
    .map((skill) =>
      showcaseForSkill({ name: skill.name, description: skill.description, source: "managed", enabled: true, shadowed: skill.shadowed, filesCount: skill.files.length }, locale),
    );
  return sortShowcaseCards(cards)
    .filter((card) => card.featured)
    .slice(0, limit);
}

export const CURATED_MANAGED_SKILL_NAMES = [...new Set([...Object.keys(MANAGED_SHOWCASE_FALLBACK), ...COMPILED_SOLUTION_SLUGS])];
