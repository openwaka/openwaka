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
  "ad-spend-audit": {
    category: "ads-social",
    setup: "ready",
    featured: false,
    order: 13,
    title: { en: "Ad spend & pacing check", zh: "广告花费与进度核对", "pt-BR": "Conferência de gastos e ritmo de anúncios", de: "Werbeausgaben & Budgetverlauf prüfen" },
    tagline: {
      en: "Compare actual spend against individual limits, shared caps and planned pace across connected ad accounts or spend exports.",
      zh: "对照单个账户上限、多账户合计限额和计划消耗进度，核查实际广告花费是否超支或偏慢。",
      "pt-BR": "Compare o gasto real com limites individuais, tetos compartilhados e o ritmo planejado nas contas conectadas ou planilhas.",
      de: "Vergleichen Sie tatsächliche Ausgaben mit Einzel- und Gesamtlimits sowie dem geplanten Verlauf über verbundene Konten oder Exporte.",
    },
    deliverable: {
      en: "Cap breaches, pacing gaps and missing-limit flags",
      zh: "超限告警、进度偏差和缺限额清单",
      "pt-BR": "Limites excedidos, desvios de ritmo e regras pendentes",
      de: "Limitüberschreitungen, Planabweichungen und offene Prüfungen",
    },
    prompts: {
      en: ["Check this week’s spend against each account limit and our combined cap without changing budgets.", "Compare spend through midday against the planned pace and set up a daily morning check."],
      zh: ["核对本周各账户花费和合计花费有没有超限，不要改预算。", "对照计划进度查一下截至中午的消耗，并设成每天早上自动检查。"],
      "pt-BR": ["Confira o gasto desta semana contra o limite de cada conta e o teto total, sem alterar orçamentos.", "Compare o gasto até o meio-dia com o ritmo planejado e agende uma checagem diária pela manhã."],
      de: ["Prüfe die Ausgaben dieser Woche gegen jedes Kontolimit und das Gesamtlimit, ohne Budgets zu ändern.", "Vergleiche die Ausgaben bis Mittag mit dem Plan und richte eine tägliche Morgenprüfung ein."],
    },
  },
  "ad-performance-drop": {
    category: "ads-social",
    setup: "ready",
    featured: false,
    order: 14,
    title: { en: "Diagnose ad performance drop", zh: "找广告效果变差的原因", "pt-BR": "Diagnosticar queda de desempenho em anúncios", de: "Ursachen für schlechtere Anzeigenleistung finden" },
    tagline: {
      en: "Pinpoint why CPA rose or ROAS dropped by breaking changes down into auction cost (CPM), click rate (CTR), conversion rate (CVR) and campaign mix.",
      zh: "拆解竞价成本（CPM）、点击率（CTR）、转化率（CVR）和计划结构变化，定位为什么广告系列变贵了。",
      "pt-BR": "Descubra por que o CPA subiu ou o ROAS caiu separando custo de leilão (CPM), cliques (CTR), conversão (CVR) e mix de campanhas.",
      de: "Finden Sie heraus, warum der CPA gestiegen oder der ROAS gefallen ist – aufgeschlüsselt nach CPM, CTR, CVR und Kampagnenmix.",
    },
    deliverable: {
      en: "Root-cause funnel breakdown and culprit campaign table",
      zh: "漏斗归因拆解和拖累计划清单",
      "pt-BR": "Diagnóstico por etapa do funil e campanhas responsáveis",
      de: "Ursachenanalyse nach Funnel-Stufe und betroffenen Kampagnen",
    },
    prompts: {
      en: ["Why did our CPA jump this week compared with last week? Break down CPM, CTR and CVR.", "Investigate why our Meta prospecting campaign got more expensive and tell me what to check first."],
      zh: ["为什么这周 CPA 比上周涨了这么多？把 CPM、CTR 和 CVR 拆开看看。", "查一下为什么这个 Meta 获客广告系列变贵了，先该排查哪一步？"],
      "pt-BR": ["Por que nosso CPA subiu esta semana em relação à anterior? Separe CPM, CTR e CVR.", "Investigue por que nossa campanha de prospecção na Meta ficou mais cara e o que checar primeiro."],
      de: ["Warum ist unser CPA diese Woche im Vergleich zur Vorwoche gestiegen? Zerlege CPM, CTR und CVR.", "Prüfe, warum unsere Meta-Neukundenkampagne teurer geworden ist und was wir zuerst prüfen sollten."],
    },
  },
  "ad-creative-fatigue": {
    category: "ads-social",
    setup: "ready",
    featured: false,
    order: 15,
    title: { en: "Ad creative fatigue check", zh: "素材疲劳检查", "pt-BR": "Checagem de fadiga criativa", de: "Werbemittel-Ermüdung prüfen" },
    tagline: {
      en: "Spot images and videos losing steam from falling CTR, rising frequency and higher CPA while filtering out low-volume noise.",
      zh: "结合点击率下滑、频次升高和获客成本上升，找出该换掉的图和视频，排除小样本波动。",
      "pt-BR": "Identifique imagens e vídeos saturados pela queda de CTR, aumento de frequência e alta no CPA, filtrando baixo volume.",
      de: "Erkennen Sie nachlassende Bilder und Videos anhand sinkender CTR, steigender Frequenz und höherem CPA – ohne Rauschen durch kleine Fallzahlen.",
    },
    deliverable: {
      en: "Ranked creative rotation queue and fatigued spend share",
      zh: "按优先级排序的素材替换清单与疲劳花费占比",
      "pt-BR": "Fila priorizada de troca de criativos e fatia de gasto saturado",
      de: "Priorisierte Austauschliste für Werbemittel und betroffener Budgetanteil",
    },
    prompts: {
      en: ["Which active images and videos are showing creative fatigue and should be replaced first?", "Compare our ad creatives over the last 7 days vs the prior 14 days and flag fatigued spend."],
      zh: ["看看在投的哪些图和视频已经素材疲劳、最该先换掉？", "对比最近 7 天和前 14 天的素材表现，标出疲劳素材占了多少花费。"],
      "pt-BR": ["Quais imagens e vídeos ativos mostram fadiga criativa e devem ser trocados primeiro?", "Compare os criativos dos últimos 7 dias com os 14 dias anteriores e destaque o gasto saturado."],
      de: ["Welche aktiven Bilder und Videos zeigen Ermüdung und sollten zuerst ersetzt werden?", "Vergleiche unsere Werbemittel der letzten 7 Tage mit den 14 Tagen davor und markiere den betroffenen Spend."],
    },
  },
  "wasted-search-terms": {
    category: "ads-social",
    setup: "ready",
    featured: false,
    order: 16,
    title: { en: "Wasted Google search terms", zh: "浪费的搜索词排查", "pt-BR": "Termos de pesquisa desperdiçados no Google", de: "Unrentable Google-Suchbegriffe finden" },
    tagline: {
      en: "Find Google Ads search queries burning spend with zero conversions or high CPA, group repeated waste words and propose negative keywords.",
      zh: "找出 Google 广告里零转化或成本过高的搜索词，汇总高频浪费词根，给出否定关键词建议。",
      "pt-BR": "Encontre pesquisas no Google Ads gastando sem conversão ou com CPA alto, agrupe palavras repetidas e sugira negativas.",
      de: "Finden Sie Google-Suchanfragen ohne Conversions oder mit zu hohem CPA, bündeln Sie wiederkehrende Streuverluste und erhalten Sie Ausschluss-Vorschläge.",
    },
    deliverable: {
      en: "Wasted-term table, n-gram themes and negative keyword list",
      zh: "浪费搜索词清单、高频浪费词根和否词建议表",
      "pt-BR": "Tabela de termos desperdiçados, temas recorrentes e lista de palavras negativas",
      de: "Liste unrentabler Suchbegriffe, Wortgruppen-Analyse und Vorschläge für auszuschließende Keywords",
    },
    prompts: {
      en: ["Which Google Ads search terms wasted budget over the last 30 days? Suggest negative keywords.", "Audit our attached Google search terms CSV against a $25 target CPA without making live edits."],
      zh: ["查一下过去 30 天 Google 广告里哪些搜索词在白花钱，给我一份否词建议。", "按 25 美元目标 CPA 核对附件里的 Google 搜索词表，只给建议不直接改账户。"],
      "pt-BR": ["Quais termos de pesquisa no Google Ads desperdiçaram verba nos últimos 30 dias? Sugira palavras negativas.", "Audite o CSV de termos do Google em anexo com CPA alvo de US$ 25, sem alterar a conta."],
      de: ["Welche Google-Suchbegriffe haben in den letzten 30 Tagen Budget verschwendet? Schlage auszuschließende Keywords vor.", "Prüfe die angehängte Google-Suchbegriffs-CSV gegen einen Ziel-CPA von 25 $, ohne live Änderungen vorzunehmen."],
    },
  },
  "ad-budget-reallocation": {
    category: "ads-social",
    setup: "ready",
    featured: false,
    order: 17,
    title: { en: "Ad budget reallocation", zh: "广告预算挪动建议", "pt-BR": "Realocação de orçamento de anúncios", de: "Werbebudget sinnvoll umschichten" },
    tagline: {
      en: "Recommend budget-neutral shifts from inefficient campaigns to high-performing ones with headroom, respecting shift caps and learning phases.",
      zh: "在总预算不变且单次调整不超上限的前提下，给出从低效计划挪向高效计划的预算分配建议。",
      "pt-BR": "Sugira realocações neutras no orçamento total, movendo verba de campanhas ineficientes para as melhores, respeitando limites e fase de aprendizado.",
      de: "Empfiehlt budgetneutrale Umschichtungen von schwächeren zu starken Kampagnen – mit klaren Änderungsgrenzen und Schutz der Lernphase.",
    },
    deliverable: {
      en: "Budget-neutral shift table with exact amounts and safeguards",
      zh: "总预算不变的增减明细表与风控说明",
      "pt-BR": "Tabela neutra de realocação com valores exatos e salvaguardas",
      de: "Budgetneutrale Umschichtungstabelle mit genauen Beträgen und Schutzregeln",
    },
    prompts: {
      en: ["Where should we move budget across our Meta and Google campaigns? Keep total spend unchanged and cap shifts at 20%.", "Review our campaign performance table against a 3.0x ROAS target and draft a budget reallocation plan."],
      zh: ["帮我看看 Meta 和 Google 计划的预算该从哪里挪到哪里，总预算不变、单个计划最多调 20%。", "按 3.0 倍 ROAS 目标看看这张投放表，给一份预算调整建议，先不要直接修改。"],
      "pt-BR": ["De onde para onde devemos mover o orçamento nas campanhas da Meta e do Google? Mantenha o total igual e limite ajustes a 20%.", "Revise a tabela de campanhas com meta de ROAS 3,0x e monte um plano de realocação."],
      de: ["Wohin sollten wir Budget zwischen unseren Meta- und Google-Kampagnen umschichten? Gesamtbudget beibehalten und maximal 20 % je Kampagne ändern.", "Prüfe die Kampagnentabelle gegen ein ROAS-Ziel von 3,0x und erstelle einen Umschichtungsplan."],
    },
  },
  "ad-landing-page-check": {
    category: "ads-social",
    setup: "ready",
    featured: false,
    order: 18,
    title: { en: "Ad landing page check", zh: "广告落地页一致性检查", "pt-BR": "Checagem de página de destino de anúncios", de: "Anzeigen-Zielseiten prüfen" },
    tagline: {
      en: "Verify whether active ad headlines, offers, pricing and CTAs match their destination landing pages, prioritized by ad spend.",
      zh: "核对广告文案承诺的标题、优惠、价格和行动号召与落地页实际内容是否一致，按花费高低排序修复。",
      "pt-BR": "Verifique se títulos, ofertas, preços e CTAs dos anúncios batem com as páginas de destino, priorizados por gasto.",
      de: "Prüft, ob Überschriften, Angebote, Preise und CTAs der Anzeigen zur Zielseite passen – priorisiert nach Werbeausgaben.",
    },
    deliverable: {
      en: "Message-match audit table with exact mismatches and fixes",
      zh: "一致性核对表、差异对照和优先修改建议",
      "pt-BR": "Tabela de alinhamento com divergências exatas e correções prioritárias",
      de: "Abgleichstabelle mit konkreten Abweichungen und priorisierten Korrekturen",
    },
    prompts: {
      en: ["Check whether our top-spending active ads match their landing pages on headline, offer and pricing.", "Audit the ad copy and landing page URLs in this sheet and list mismatches by spend."],
      zh: ["核对花费最高的几条在投广告，看看标题、优惠和价格和落地页说的是不是一致。", "对照这张表里的广告文案和落地页链接，按花费高低列出不一致的地方。"],
      "pt-BR": ["Confira se os anúncios ativos com maior gasto combinam com a página de destino em título, oferta e preço.", "Audite os textos e URLs desta planilha e liste as divergências por gasto."],
      de: ["Prüfe, ob unsere ausgabenstärksten Anzeigen in Überschrift, Angebot und Preis zur Zielseite passen.", "Prüfe Anzeigentexte und Ziel-URLs aus dieser Tabelle und sortiere Abweichungen nach Ausgaben."],
    },
  },
  "ad-creative-brief": {
    category: "ads-social",
    setup: "ready",
    featured: false,
    order: 19,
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
