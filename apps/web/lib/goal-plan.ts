import { LOCALES, type Locale } from "./locale";
import type { ResolvedMessagePrompt } from "./web-chat";

/** The lines of the cards that start a goal or change its cap, in order: heading, done when, plan, cap, accounts in Slack, billing off, new cap. */
export const goalCardCopy = {
  en: ["Start this goal?", "Done when", "Plan", "Credit cap", "I’ll act with your own accounts.", "Billing is off. No cap applies.", "Change the credit cap?"],
  zh: ["开始这个目标？", "完成条件", "计划", "积分上限", "我会使用你自己的账号执行。", "未开启计费，不设积分上限。", "修改积分上限？"],
  "pt-BR": ["Iniciar esta meta?", "Conclusão", "Plano", "Limite de créditos", "Vou usar suas próprias contas.", "A cobrança está desativada. Não há limite.", "Alterar o limite de créditos?"],
  de: ["Ziel starten?", "Erreicht, wenn", "Plan", "Kreditlimit", "Ich nutze deine eigenen Konten.", "Abrechnung deaktiviert. Es gilt kein Limit.", "Kreditlimit ändern?"],
} satisfies Record<Locale, string[]>;

/** The line about accounts on a card in web chat, where a check acts only with the accounts listed below it. */
export const goalAccountsNotice: Record<Locale, string> = {
  en: "Automatic checks can only use accounts approved for this goal.",
  zh: "自动检查只能使用为这个目标批准的账号。",
  "pt-BR": "As verificações automáticas só podem usar contas aprovadas para esta meta.",
  de: "Automatische Prüfungen können nur die für dieses Ziel freigegebenen Konten nutzen.",
};

/** The card's line for a goal that the whole team can see. */
export const goalSharedNotice: Record<Locale, string> = {
  en: "The whole team can read this goal: its conversation, files and everything I find for it.",
  zh: "全团队都能看到这个目标的完整对话、文件，和我为它查到的所有内容。",
  "pt-BR": "Toda a equipe pode ler esta meta: a conversa, os arquivos e tudo o que eu encontrar para ela.",
  de: "Das ganze Team kann dieses Ziel lesen: den Chat, die Dateien und alles, was ich dafür finde.",
};

export type GoalPlan = {
  locale: Locale;
  title: string;
  doneWhen: string;
  steps: string[];
  /** Whole credits. Null while billing is off: no cap applies then. */
  cap: number | null;
  /** The whole team can read the goal. */
  shared: boolean;
  /** What automatic checks may use. Empty when none was chosen yet. */
  accounts: { provider: string; label: string }[];
};

/**
 * What the card that starts a goal in web chat says, read from the exact text the person approves. Every line has to be where the
 * goal tool writes it, so words in a title or a step cannot pass for another line: such a card stays a plain one.
 */
export function goalPlan(prompt: string): GoalPlan | null {
  const lines = prompt.trim().split(/\s*\n\s*/);
  const locale = LOCALES.find(locale => lines[0] === goalCardCopy[locale][0]);
  if (!locale) return null;
  const [, done, plan, cap, , off] = goalCardCopy[locale];
  const [, title, credits] = lines;
  const amount = credits?.startsWith(cap + " · ") ? goalCap(credits.slice(cap.length + 3)) : null;
  if (!title || (!amount && credits !== off) || !lines[3]?.startsWith(done + " · ")) return null;
  const first = lines.indexOf(plan, 4) + 1;
  const last = lines.indexOf(goalAccountsNotice[locale], first);
  if (!first || last <= first) return null;
  const steps = lines.slice(first, last).map((line, i) => line.startsWith(`${i + 1}. `) ? line.slice(`${i + 1}. `.length) : null);
  const rest = lines.slice(last + 1);
  const shared = rest[0] === goalSharedNotice[locale];
  if (shared) rest.shift();
  const accounts = rest.map(line => /^([a-z0-9_-]+) · (.+)$/.exec(line));
  if (steps.includes(null) || accounts.includes(null)) return null;
  return {
    locale, title, cap: amount, shared, steps: steps as string[],
    doneWhen: lines.slice(3, first - 1).join("\n").slice(done.length + 3),
    accounts: accounts.map(match => ({ provider: match![1]!, label: match![2]! })),
  };
}

/** Whole credits above 0. */
export function goalCap(value: string): number | null {
  return /^[1-9]\d{0,8}$/.test(value) ? Number(value) : null;
}

/** A cap as someone types it, with the thousands grouped as in 2,500, 2.500 or 2 500. Never reads 2.5 as 25. */
export function typedCap(value: string): number | null {
  const text = value.trim();
  return goalCap(/^\d{1,3}([\s,.’'])\d{3}(\1\d{3})*$/.test(text) ? text.replace(/\D/g, "") : text);
}

/** The words an approval sends carry the cap it approved, so the page can still say it after a reload. */
const CAP = / · (\d+)$/;

/** What became of a plan card: null while it is open or a later message replaced it. */
export function planAnswer({ prompt, selectedLabel }: ResolvedMessagePrompt): { approved: boolean; cap: number | null } | null {
  const [approve, decline] = prompt.options;
  if (!selectedLabel) return null;
  if (selectedLabel === decline?.label) return { approved: false, cap: null };
  const cap = CAP.exec(selectedLabel);
  if (selectedLabel.replace(CAP, "") !== approve?.label) return null;
  return { approved: true, cap: cap ? Number(cap[1]) : prompt.goal?.cap ?? null };
}
