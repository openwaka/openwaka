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
  /** Empty for a team skill, whose result only its own text knows. */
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
    title: { en: "Weekly ad review & client reports", zh: "每周广告回顾与客户报告", "pt-BR": "Revisão semanal de anúncios e relatórios", de: "Wöchentlicher Anzeigenrückblick & Kundenberichte" },
    tagline: {
      en: "Summarize weekly or monthly ad performance from connected Meta and Google accounts or spreadsheets, with blended ROAS, CPA and week-over-week changes.",
      zh: "从已连接的 Meta 和 Google 广告账户或表格汇总每周、每月投放表现，核算综合 ROAS、CPA 和环比变化。",
      "pt-BR": "Resuma o desempenho semanal ou mensal das contas conectadas da Meta e do Google ou de planilhas, com ROAS consolidado, CPA e variação semanal.",
      de: "Fassen Sie wöchentliche oder monatliche Anzeigenleistung aus verbundenen Meta- und Google-Konten oder Tabellen zusammen, inklusive ROAS, CPA und Vorwochenvergleich.",
    },
    deliverable: {
      en: "Client-ready review, channel table and missing-data checklist",
      zh: "可交付复盘摘要、分渠道指标表和缺数清单",
      "pt-BR": "Resumo pronto para o cliente, tabela por canal e lista de pendências",
      de: "Kundenfähiger Rückblick, Kanaltabelle und Checkliste fehlender Daten",
    },
    prompts: {
      en: ["Review last week’s Meta and Google ad performance and highlight what needs attention.", "Use last month’s layout to draft each client’s weekly report and send an Excel file."],
      zh: ["回顾上周 Meta 和 Google 广告投得怎么样，指出哪些地方需要重点管。", "沿用上月模板分客户起草本周周报，并导出成 Excel 文件。"],
      "pt-BR": ["Revise o desempenho dos anúncios da Meta e do Google na semana passada e destaque o que precisa de atenção.", "Use o modelo do mês passado para preparar o relatório semanal de cada cliente e enviar em Excel."],
      de: ["Prüfe die Meta- und Google-Anzeigen der letzten Woche und zeige, wo Handlungsbedarf besteht.", "Nutze das Format vom Vormonat für den Wochenbericht je Kunde und sende eine Excel-Datei."],
    },
  },
  "ad-creative-brief": {
    category: "ads-social",
    setup: "ready",
    featured: false,
    order: 13,
    title: { en: "Next-batch ad creative brief", zh: "下一批广告素材需求单", "pt-BR": "Briefing da próxima leva de criativos", de: "Briefing für neue Werbemittel" },
    tagline: {
      en: "Turn recent ad performance into concrete designer briefs — backed by winning formats, hooks, angles and fatigued slots to replace.",
      zh: "把近期投放数据变成设计师能直接执行的下周素材需求单，写清跑得好的形式、钩子和要替换的疲劳位。",
      "pt-BR": "Transforme o desempenho recente dos anúncios em briefings claros para designers, com formatos vencedores, ganchos e trocas prioritárias.",
      de: "Macht aus aktuellen Anzeigendaten konkrete Briefings für Design und Text – gestützt auf starke Formate, Hooks und zu ersetzende Werbemittel.",
    },
    deliverable: {
      en: "Data-backed creative breakdown and designer-ready concept specs",
      zh: "数据拆解与可直接排产的素材需求规格",
      "pt-BR": "Análise por formato e ângulo + especificações prontas para produção",
      de: "Datenbasierte Auswertung und produktionsfertige Konzept-Briefings",
    },
    prompts: {
      en: ["Based on our last 30 days of ad performance, write next week’s creative brief for our designer.", "Group this creative export by format and angle and recommend 4 new ad concepts with hooks and CTAs."],
      zh: ["根据过去 30 天的广告素材表现，给设计师写一份下周该做的素材需求单。", "按形式和切入角度汇总这张素材表，给出 4 个新素材方向、开头钩子和行动号召。"],
      "pt-BR": ["Com base no desempenho dos últimos 30 dias, escreva o briefing da próxima semana para nosso designer.", "Agrupe esta tabela de criativos por formato e ângulo e proponha 4 novos conceitos com ganchos e CTAs."],
      de: ["Schreibe auf Basis der letzten 30 Tage das Kreativ-Briefing für unser Design-Team für nächste Woche.", "Gruppiere diesen Werbemittel-Export nach Format und Winkel und schlage 4 neue Konzepte mit Hooks und CTAs vor."],
    },
  },
};

/** Turn a slug like `weekly-sales-report` into `Weekly sales report` when no curated title exists. */
export function humanizeSkillName(name: string): string {
  const words = name.split(/[-_]+/).filter(Boolean);
  if (words.length === 0) return name;
  return words.map((word, index) => (index === 0 ? word[0]!.toUpperCase() + word.slice(1) : word)).join(" ");
}

/** The name people read: the written title of a Waka playbook, or the words of the skill's own name. */
export function skillTitle(name: string, source: "managed" | "team", locale: Locale): string {
  return (source === "managed" ? managedShowcaseOf(name)?.title[locale] : undefined) ?? humanizeSkillName(name);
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
  return `@Setall ${skillCommandText(name, prompt)}`;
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
    title: skillTitle(input.name, input.source, locale),
    tagline: input.description,
    deliverable: "",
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
