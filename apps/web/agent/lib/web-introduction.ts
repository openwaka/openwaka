import { db } from "@waka/db";

import { isOrgAdminRole } from "../../lib/api/org-role";
import { chatAppName, teamChatApps } from "../../lib/chat-apps";
import { LANGUAGE_NAMES, type Locale } from "../../lib/locale";
import {
  MAX_GREETING_ITEMS,
  activeConnectedSummary,
  formatConnectedListDetails,
  hasConnectedItems,
  sanitizeDisplayText,
} from "./connected-summary";
import type { WebMember } from "./web-member";
import { readCreditUsd } from "@waka/db/credits";
import { formatCredits } from "../../lib/credits";
import { approvalCopy } from "../../lib/approval-copy";
import { communityLabels, communitySlackUrl } from "../../lib/community";
import { isLocale } from "../../lib/locale";

/** An approval's task is quoted data, never a model prompt. Escape all Markdown punctuation, including autolinks. */
export async function approvalIntroduction(member: Pick<WebMember, "orgId" | "userId" | "name">): Promise<string | null> {
  const approval = await db.query.earlyAccessApplication.findFirst({
    where: { organizationId: member.orgId, claimedUserId: member.userId, claimedAt: { isNotNull: true } },
  });
  if (!approval) return null;
  const locale = isLocale(approval.locale) ? approval.locale : "en";
  const c = approvalCopy[locale];
  const plain = (text: string, max: number) => Array.from(text.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim()).slice(0, max).join("").replace(/^\s+/gm, "")
    .replace(/[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/g, "\\$&");
  const name = member.name.trim();
  const firstName = name.toLowerCase() === approval.email.split("@")[0].toLowerCase() ? "" : plain(name.split(/\s+/)[0] ?? "", 60);
  const grant = await db.query.creditGrant.findFirst({ where: { organizationId: member.orgId, source: "early_access" } });
  const task = plain(approval.firstTask, 1000);
  return [
    c.hello.replace("{name}", firstName ? ` ${firstName}` : ""),
    grant ? c.credits.replace("{credits}", formatCredits(grant.amountMicros, locale, readCreditUsd())) : "",
    task ? `${c.task}\n\n${task}` : "",
    `${c.next}\n\n[${c.connect}](/connector)`,
    communitySlackUrl() ? `[${communityLabels[locale]}](/api/community)` : "",
  ].filter(Boolean).join("\n\n");
}

const LOCALE_INTRO_COPY: Record<Locale, { role: string; chatAppsPage: string; languageGuidance: string }> = {
  en: {
    role: "AI coworker",
    chatAppsPage: "the Chat apps page",
    languageGuidance: "Write in natural, concise English.",
  },
  zh: {
    role: "AI 同事",
    chatAppsPage: "聊天应用",
    languageGuidance: "Write entirely in natural Simplified Chinese; do not mix in English words other than product or team names.",
  },
  "pt-BR": {
    role: "colega de IA",
    chatAppsPage: "Apps de mensagens",
    languageGuidance: 'Write entirely in natural Brazilian Portuguese (use "você", never European Portuguese forms); do not mix in English words such as "coworker" (keep only product or team names).',
  },
  de: {
    role: "KI-Kollege",
    chatAppsPage: "Chat-Apps",
    languageGuidance: "Write entirely in natural German; do not mix in English words other than product or team names.",
  },
};

const WELCOME_WITHOUT_CREDITS: Record<Locale, { hello: (name: string, waka: string) => string; admin: string; member: string }> = {
  en: {
    hello: (name, waka) => `Hi ${name}, I'm ${waka}, your team's AI coworker. I can research the web, work with your files and connected apps, and run recurring tasks.`,
    admin: "Your team has no credits right now, so I can't start on requests. [Get credits in Billing](/billing), then tell me what you need.",
    member: "Your team has no credits right now, so I can't start on requests. Ask an admin to get credits, then tell me what you need.",
  },
  zh: {
    hello: (name, waka) => `${name}，你好！我是 ${waka}，你团队的 AI 同事。我可以上网调研，处理文件，使用已连接的应用，也能定期执行任务。`,
    admin: "你的团队目前没有积分，我还不能开始处理请求。请先[到账单获取积分](/billing)，然后告诉我要做什么。",
    member: "你的团队目前没有积分，我还不能开始处理请求。请联系管理员获取积分，然后告诉我要做什么。",
  },
  "pt-BR": {
    hello: (name, waka) => `Olá, ${name}! Sou ${waka}, colega de IA da sua equipe. Posso pesquisar na web, trabalhar com seus arquivos e apps conectados e executar tarefas recorrentes.`,
    admin: "Sua equipe está sem créditos no momento, então não posso começar a atender pedidos. [Obtenha créditos em Cobrança](/billing) e depois me diga do que você precisa.",
    member: "Sua equipe está sem créditos no momento, então não posso começar a atender pedidos. Peça a um administrador para obter créditos e depois me diga do que você precisa.",
  },
  de: {
    hello: (name, waka) => `Hallo ${name}, ich bin ${waka}, der KI-Kollege Ihres Teams. Ich kann im Web recherchieren, mit Ihren Dateien und verbundenen Apps arbeiten und wiederkehrende Aufgaben erledigen.`,
    admin: "Ihr Team hat zurzeit kein Guthaben, deshalb kann ich keine Anfragen bearbeiten. [Holen Sie sich in der Abrechnung Credits](/billing) und sagen Sie mir dann, was Sie brauchen.",
    member: "Ihr Team hat zurzeit kein Guthaben, deshalb kann ich keine Anfragen bearbeiten. Bitten Sie einen Admin, Credits zu besorgen, und sagen Sie mir dann, was Sie brauchen.",
  },
};

/** A fixed introduction for a team without credits. The model cannot write one there. */
export async function welcomeWithoutCredits(member: Pick<WebMember, "orgId" | "name" | "role" | "locale">): Promise<string> {
  const team = await db.query.organization.findFirst({ where: { id: member.orgId }, columns: { wakaName: true } });
  const plain = (name: string) => sanitizeDisplayText(name.replace(/[\\[\]()<>*_`~#|]/g, ""), 60);
  const copy = WELCOME_WITHOUT_CREDITS[member.locale];
  return `${copy.hello(plain(member.name), plain(team?.wakaName ?? "") || "Setall")}\n\n${isOrgAdminRole(member.role) ? copy.admin : copy.member}`;
}

/** What the model reads instead of the hidden first message. The member never sees it. */
export async function webIntroduction(
  member: Pick<WebMember, "orgId" | "userId" | "name" | "locale">,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  const [team, connected] = await Promise.all([
    db.query.organization
      .findFirst({
        where: { id: member.orgId },
        columns: { name: true, wakaName: true },
        with: { slackConnection: { columns: { id: true } } },
      })
      .then((row) => row ?? null),
    activeConnectedSummary({ orgId: member.orgId, userId: member.userId, env }),
  ]);

  const chatApps = teamChatApps(Boolean(team?.slackConnection), env);
  const localeCopy = LOCALE_INTRO_COPY[member.locale];
  const memberName = sanitizeDisplayText(member.name, 80) || member.name;
  const wakaName = sanitizeDisplayText(team?.wakaName ?? "Setall", 60) || "Setall";
  const teamName = sanitizeDisplayText(team?.name ?? "team", 80) || "team";
  const {
    list: connectedList,
    totalItems: connectedCount,
    omittedCount: omittedConnectedCount,
  } = formatConnectedListDetails(connected, { includeScope: true, maxItems: MAX_GREETING_ITEMS });

  const capabilityGuidance = hasConnectedItems(connected)
    ? [
        `Active integrations already connected and ready to use right now: ${connectedList}.`,
        omittedConnectedCount > 0
          ? "Highlight three of these connected apps (mentioning that more are connected, while staying within the word limit), and list three brief, concrete things you can do with them right now (such as reports, checks, or recurring alerts), plus team files, skills, or web research if helpful. Do not invent any live figures from them, and do not claim access to any specific app not listed above."
          : connectedCount > 3
            ? "Highlight the most relevant connected apps above (staying within the word limit), and list three brief, concrete things you can do with them right now (such as reports, checks, or recurring alerts), plus team files, skills, or web research if helpful. Do not invent any live figures from them, and do not claim access to any app not listed above."
            : "Name these connected apps and accounts directly, and list three brief, concrete things you can do with them right now (such as reports, checks, or recurring alerts), plus team files, skills, or web research if helpful. Do not invent any live figures from them, and do not claim access to any app not listed above.",
      ]
    : [
        "Connected external apps and MCP servers: none.",
        "Briefly note that no external apps are connected yet (they can connect apps anytime), then list three brief, concrete, immediately actionable things you can do right now (such as web research, summarizing or analyzing uploaded files and documents, drafting deliverables or Docs, or setting up recurring reminders and team skills). Keep every item immediately actionable rather than conditional on future integrations, and do not claim access to email, stores, ads, CRM, Slack, or any unconnected app.",
      ];

  return [
    `${memberName} has opened web chat with you for the first time. They did not write this message and will not see it, so start the conversation yourself.`,
    `In ${LANGUAGE_NAMES[member.locale]} and strictly under 65 words (never exceed 75 words), greet ${memberName} by name and introduce yourself as ${wakaName}, the ${teamName} team's "${localeCopy.role}". ${localeCopy.languageGuidance}`,
    ...capabilityGuidance,
    "Combine the three examples in one sentence, using short verb phrases of up to six words each. Skip numbered lists and extra examples.",
    chatApps.length ? `End with one short line saying they can also chat with you in ${chatApps.map(chatAppName).join(" or ")} (see ${localeCopy.chatAppsPage}).` : "",
    "No headings and no closing question.",
  ].filter(Boolean).join("\n");
}
