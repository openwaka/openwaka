import { LOCALES, type Locale } from "./locale";
import type { ResolvedMessagePrompt } from "./web-chat";

/** The lines of the cards that start a goal or change its cap, in order: heading, done when, plan, cap, accounts in Slack, billing off, new cap. */
export const goalCardCopy = {
  en: ["Start this goal?", "Done when", "Plan", "Credit cap", "I’ll act with your own accounts.", "Billing is off. No cap applies.", "Change the credit cap?"],
  zh: ["开始这个目标？", "完成条件", "计划", "积分上限", "我会使用你自己的账号执行。", "未开启计费，不设积分上限。", "修改积分上限？"],
  "pt-BR": ["Iniciar esta meta?", "Conclusão", "Plano", "Limite de créditos", "Vou usar suas próprias contas.", "A cobrança está desativada. Não há limite.", "Alterar o limite de créditos?"],
  de: ["Ziel starten?", "Erreicht, wenn", "Plan", "Kreditlimit", "Ich nutze deine eigenen Konten.", "Abrechnung deaktiviert. Es gilt kein Limit.", "Kreditlimit ändern?"],
} satisfies Record<Locale, string[]>;

/**
 * The line about accounts on a card that starts a web goal, above the accounts listed for it: when only the owner reads the
 * results, when others read them too, and as cards from before said it, which stay in their conversations.
 */
export const goalAccountsNotice = {
  en: ["Automatic checks can use your own accounts and team accounts.",
    "Automatic checks can use team accounts, but your own accounts only if they are listed here or you approve them later.",
    "Automatic checks can only use accounts approved for this goal."],
  zh: ["自动检查可以使用你自己的账号和团队账号。",
    "自动检查可以使用团队账号。你自己的账号，只有列在这里或之后经你批准的才会使用。",
    "自动检查只能使用为这个目标批准的账号。"],
  "pt-BR": ["As verificações automáticas podem usar suas próprias contas e as contas da equipe.",
    "As verificações automáticas podem usar as contas da equipe, mas suas próprias contas só se estiverem listadas aqui ou se você as aprovar depois.",
    "As verificações automáticas só podem usar contas aprovadas para esta meta."],
  de: ["Automatische Prüfungen können eigene Konten und Teamkonten nutzen.",
    "Automatische Prüfungen können Teamkonten nutzen, eigene Konten aber nur, wenn sie hier stehen oder später freigegeben werden.",
    "Automatische Prüfungen können nur die für dieses Ziel freigegebenen Konten nutzen."],
} satisfies Record<Locale, [string, string, string]>;

/** The card's line for a goal that the whole team can see. */
export const goalSharedNotice: Record<Locale, string> = {
  en: "The whole team can read this goal: its conversation, files and everything I find for it.",
  zh: "全团队都能看到这个目标的完整对话、文件，和我为它查到的所有内容。",
  "pt-BR": "Toda a equipe pode ler esta meta: a conversa, os arquivos e tudo o que eu encontrar para ela.",
  de: "Das ganze Team kann dieses Ziel lesen: den Chat, die Dateien und alles, was ich dafür finde.",
};

/** Reference cost for a new plan and the minimum cost used to estimate remaining checks. Never a charge. */
export const GOAL_CHECK_CREDITS = 500;

const capNote: Record<Locale, { covers: string; short: string; first: string }> = {
  en: { covers: "Checks this covers: about {count}, more if they are simple.", short: "This may not cover one check.",
    first: "The work right after approval counts too. It always finishes, so it can go over the cap." },
  zh: { covers: "大约够检查 {count} 次，简单的检查能多跑几次。", short: "可能不够检查一次。",
    first: "批准后马上做的第一轮也算在内。这一轮会做完，所以可能超出上限。" },
  "pt-BR": { covers: "Verificações que isso cobre: cerca de {count}, ou mais se forem simples.", short: "Isso pode não cobrir uma verificação.",
    first: "O trabalho logo após a aprovação também conta. Ele sempre termina, então pode passar do limite." },
  de: { covers: "Reicht für etwa so viele Prüfungen: {count}, bei einfachen für mehr.", short: "Das reicht vielleicht nicht für eine Prüfung.",
    first: "Die Arbeit direkt nach der Freigabe zählt mit. Sie wird immer beendet und kann das Limit deshalb überschreiten." },
};

/** What a cap is enough for, below it on the card. `first`: Setall starts to work in this conversation as soon as the card is approved. */
export function goalCapNote(locale: Locale, credits: number, first: boolean) {
  const { covers, short, first: work } = capNote[locale], count = Math.floor(credits / GOAL_CHECK_CREDITS);
  return (count ? covers.replace("{count}", count.toLocaleString(locale)) : short) + (first ? (locale === "zh" ? "" : " ") + work : "");
}

export type GoalPlan = {
  locale: Locale;
  title: string;
  doneWhen: string;
  steps: string[];
  /** Whole credits. Null while billing is off: no cap applies then. */
  cap: number | null;
  /** The whole team can read the goal. */
  shared: boolean;
  /** Which accounts automatic checks may use, in the words of the card. */
  notice: string;
  /** The accounts the card lists. Empty when it names none. */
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
  // Cards in chat apps say what the cap is enough for. Cards from before did not.
  if (amount && [true, false].some(first => lines[3] === goalCapNote(locale, amount, first))) lines.splice(3, 1);
  if (!title || (!amount && credits !== off) || !lines[3]?.startsWith(done + " · ")) return null;
  const first = lines.indexOf(plan, 4) + 1;
  const last = lines.findIndex((line, i) => i >= first && goalAccountsNotice[locale].includes(line));
  if (!first || last <= first) return null;
  const steps = lines.slice(first, last).map((line, i) => line.startsWith(`${i + 1}. `) ? line.slice(`${i + 1}. `.length) : null);
  const rest = lines.slice(last + 1);
  const shared = rest[0] === goalSharedNotice[locale];
  if (shared) rest.shift();
  const accounts = rest.map(line => /^([a-z0-9_-]+) · (.+)$/.exec(line));
  if (steps.includes(null) || accounts.includes(null)) return null;
  return {
    locale, title, cap: amount, shared, notice: lines[last]!, steps: steps as string[],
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
