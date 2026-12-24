import type { Locale } from "./locale";
import type { PersonalData, SkillSubmissionSummary } from "./api/skill-submission-types";

export const RETURN_REASON_MAX = 500;

const en = {
  someone: "A former member",
  title: (who: string) => `${who} submitted a skill for you to publish`,
  settledTitle: (who: string) => `Skill submitted by ${who}`,
  name: "Name", purpose: "Purpose", content: "Full content", files: "Files", changes: "What changes",
  replaces: (name: string) => `Publishing replaces the current ${name}.`,
  personal: "Personal data inside",
  line: (path: string, line: number) => `${path}, line ${line}`,
  publish: "Publish", replace: "Replace and publish", return: "Return", reason: "Reason", cancel: "Cancel",
  sendBack: (who: string) => `Return to ${who}`,
  open: "Open in Skills",
  cut: "Not everything is shown here. Open it in Skills to read the rest.",
  notText: "This file cannot be shown here. Open it in Skills.",
  notListed: (count: number) => `${count} more not shown`,
  added: "New file", removed: "Removed",
  published: (who: string) => `Published by ${who}`,
  returned: (who: string) => `Returned by ${who}`,
  replaced: (who: string) => `${who} sent a newer version`,
  changed: "The team's skill changed after you opened this. Check the changes below and decide again.",
  failed: "The skill was not published. Try again.",
  adminOnly: "Only a team admin can decide this.",
  expired: "This card is too old to answer. Open the skill in Skills.",
  waiting: "Waiting to publish", close: "Close",
  toMember: {
    published: (name: string, who: string) => `${who} published ${name}. The whole team can use it from the next conversation.`,
    returned: (name: string, who: string) => `${who} returned ${name}. The reason:`,
    next: "Tell me what to change and I will submit it again.",
  },
};
type Copy = typeof en;

export const SKILL_REVIEW_COPY: Record<Locale, Copy> = {
  en,
  zh: {
    someone: "已离开的成员",
    title: who => `${who}提交了一个技能，等你发布`,
    settledTitle: who => `${who}提交的技能`,
    name: "名称", purpose: "用途", content: "完整内容", files: "文件", changes: "改动",
    replaces: name => `发布会替换现有的 ${name}。`,
    personal: "里面有个人信息",
    line: (path, line) => `${path} 第 ${line} 行`,
    publish: "发布", replace: "替换并发布", return: "退回", reason: "退回原因", cancel: "取消",
    sendBack: who => `退回给${who}`,
    open: "在技能页打开",
    cut: "这里没有显示完，请在技能页查看全部内容。",
    notText: "这个文件无法在这里显示，请在技能页打开。",
    notListed: count => `另有 ${count} 个未显示`,
    added: "新增文件", removed: "已删除",
    published: who => `已由${who}发布`,
    returned: who => `已由${who}退回`,
    replaced: who => `${who}提交了新版本`,
    changed: "你查看之后，团队里的这个技能又被改过。请看下面的最新改动，再决定一次。",
    failed: "没有发布成功，请再试一次。",
    adminOnly: "只有团队管理员可以处理。",
    expired: "这张卡片时间太久，已经不能操作，请到技能页处理。",
    waiting: "待发布", close: "关闭",
    toMember: {
      published: (name, who) => `${who}发布了 ${name}，全团队从下一次对话起可以用。`,
      returned: (name, who) => `${who}退回了 ${name}，原因是：`,
      next: "告诉我怎么改，我改好后再帮你提交。",
    },
  },
  "pt-BR": {
    someone: "Uma pessoa que saiu da equipe",
    title: who => `${who} enviou uma habilidade para você publicar`,
    settledTitle: who => `Habilidade enviada por ${who}`,
    name: "Nome", purpose: "Finalidade", content: "Conteúdo completo", files: "Arquivos", changes: "O que muda",
    replaces: name => `Publicar substitui a habilidade ${name} atual.`,
    personal: "Contém dados pessoais",
    line: (path, line) => `${path}, linha ${line}`,
    publish: "Publicar", replace: "Substituir e publicar", return: "Devolver", reason: "Motivo", cancel: "Cancelar",
    sendBack: who => `Devolver para ${who}`,
    open: "Abrir em Habilidades",
    cut: "Nem tudo aparece aqui. Abra em Habilidades para ler o restante.",
    notText: "Não é possível mostrar este arquivo aqui. Abra em Habilidades.",
    notListed: count => count === 1 ? "mais 1 que não aparece aqui" : `mais ${count} que não aparecem aqui`,
    added: "Arquivo novo", removed: "Removido",
    published: who => `Publicada por ${who}`,
    returned: who => `Devolvida por ${who}`,
    replaced: who => `${who} enviou uma versão mais nova`,
    changed: "A habilidade da equipe mudou depois que você abriu este cartão. Veja as mudanças abaixo e decida de novo.",
    failed: "A habilidade não foi publicada. Tente de novo.",
    adminOnly: "Só um administrador da equipe pode decidir.",
    expired: "Este cartão é antigo demais para responder. Abra a habilidade em Habilidades.",
    waiting: "Aguardando publicação", close: "Fechar",
    toMember: {
      published: (name, who) => `${who} publicou ${name}. Toda a equipe pode usar a partir da próxima conversa.`,
      returned: (name, who) => `${who} devolveu ${name}. O motivo:`,
      next: "Diga o que mudar e eu envio de novo.",
    },
  },
  de: {
    someone: "Ein ehemaliges Mitglied",
    title: who => `${who} hat einen Skill zur Veröffentlichung eingereicht`,
    settledTitle: who => `Von ${who} eingereichter Skill`,
    name: "Name", purpose: "Zweck", content: "Vollständiger Inhalt", files: "Dateien", changes: "Änderungen",
    replaces: name => `Beim Veröffentlichen wird der aktuelle Skill ${name} ersetzt.`,
    personal: "Enthält personenbezogene Daten",
    line: (path, line) => `${path}, Zeile ${line}`,
    publish: "Veröffentlichen", replace: "Ersetzen und veröffentlichen", return: "Zurückgeben", reason: "Grund", cancel: "Abbrechen",
    sendBack: who => `An ${who} zurückgeben`,
    open: "In Skills öffnen",
    cut: "Hier wird nicht alles angezeigt. Öffnen Sie den Skill in Skills, um den Rest zu lesen.",
    notText: "Diese Datei kann hier nicht angezeigt werden. Öffnen Sie sie in Skills.",
    notListed: count => `${count} weitere nicht angezeigt`,
    added: "Neue Datei", removed: "Entfernt",
    published: who => `Veröffentlicht von ${who}`,
    returned: who => `Zurückgegeben von ${who}`,
    replaced: who => `${who} hat eine neuere Version eingereicht`,
    changed: "Der Skill des Teams wurde geändert, nachdem Sie diese Karte geöffnet haben. Prüfen Sie die Änderungen unten und entscheiden Sie erneut.",
    failed: "Der Skill wurde nicht veröffentlicht. Versuchen Sie es erneut.",
    adminOnly: "Das kann nur ein Team-Admin entscheiden.",
    expired: "Diese Karte ist zu alt. Öffnen Sie den Skill in Skills.",
    waiting: "Wartet auf Veröffentlichung", close: "Schließen",
    toMember: {
      published: (name, who) => `${who} hat ${name} veröffentlicht. Das ganze Team kann den Skill ab der nächsten Unterhaltung nutzen.`,
      returned: (name, who) => `${who} hat ${name} zurückgegeben. Der Grund:`,
      next: "Sagen Sie mir, was ich ändern soll, dann reiche ich den Skill erneut ein.",
    },
  },
};

/** The page where an admin reads the whole draft and decides. */
export const skillSubmissionPath = (submission: { id: string; name: string }) =>
  `/skills/${encodeURIComponent(submission.name)}?submission=${encodeURIComponent(submission.id)}`;

export const submitterName = (submission: SkillSubmissionSummary, locale: Locale) => submission.submittedBy ?? SKILL_REVIEW_COPY[locale].someone;

/** What happened to a decided draft, or null while it is pending. */
export function skillOutcome(submission: SkillSubmissionSummary, locale: Locale): string | null {
  const copy = SKILL_REVIEW_COPY[locale];
  if (submission.status === "pending") return null;
  if (submission.status === "replaced") return copy.replaced(submitterName(submission, locale));
  return copy[submission.status](submission.decidedBy ?? copy.someone);
}

export const personalDataLine = (item: PersonalData, locale: Locale) => `${SKILL_REVIEW_COPY[locale].line(item.path, item.line)}: ${item.masked}`;

/**
 * True when rendering this Markdown would leave text out that Waka still reads: HTML and comments, link definitions, words
 * after a code fence, image descriptions, link titles. The reviewer then gets the source instead.
 */
export function hidesText(markdown: string): boolean {
  return /<[!/?a-z]/i.test(markdown) || /^ {0,3}\[[^\]\n]+\]:/m.test(markdown) || /^\s*(?:`{3,}|~{3,})[^\s`]*[ \t]+\S/m.test(markdown) ||
    /!\[/.test(markdown) || /\]\([^)\n]*\s[^)\n]*\)/.test(markdown);
}
