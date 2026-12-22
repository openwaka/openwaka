import { db } from "@waka/db";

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
  const wakaName = sanitizeDisplayText(team?.wakaName ?? "Waka", 60) || "Waka";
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
