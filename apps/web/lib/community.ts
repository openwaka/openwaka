import type { Locale } from "./locale";

/** Invitation URLs can expire. Read the current setting, never persist it in a member's account. */
export function communitySlackUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const url = URL.parse(env.WAKA_COMMUNITY_SLACK_URL?.trim() ?? "");
  return url?.protocol === "https:" && !url.username && !url.password ? url.href : null;
}

export const communityLabels: Record<Locale, string> = {
  en: "Help and feedback", zh: "帮助与反馈", "pt-BR": "Ajuda e sugestões", de: "Hilfe und Feedback",
};
