import type { Locale } from "./locale";
import type { PersonalData, SkillSubmissionContent, SkillSubmissionSummary } from "./api/skill-submission-types";

export const RETURN_REASON_MAX = 500;

const en = {
  someone: "A former member",
  title: (who: string) => `${who} submitted a skill for you to publish`,
  settledTitle: (who: string) => `Skill submitted by ${who}`,
  name: "Name", purpose: "Purpose", content: "Full content", files: "Files", changes: "What changes",
  replaces: (name: string) => `Publishing replaces the current ${name}.`,
  staysOff: "The current skill is switched off and stays off.",
  overrides: (name: string) => `Setall already provides a skill named ${name}. The team will use this version instead.`,
  personal: "Personal data inside",
  script: "Script", scriptCount: (count: number) => count === 1 ? "Contains 1 script" : `Contains ${count} scripts`, connectors: "Declared connectors",
  hiddenRemoved: "Invisible characters removed before sending",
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
  broken: "The team already has a broken skill with this name. Ask Setall to fix or delete it, then publish again.",
  failed: "That did not work. Try again.",
  adminOnly: "Only a team admin can decide this.",
  expired: "This card is too old to answer. Open the skill in Skills.",
  waiting: "Waiting to publish", close: "Close",
  toMember: {
    published: (name: string, who: string) => `${who} published ${name}. The whole team can use it from the next conversation.`,
    publishedOff: (name: string, who: string) => `${who} published ${name}. The skill is switched off, so nobody can use it until an admin turns it on.`,
    returned: (name: string, who: string) => `${who} returned ${name}. The reason:`,
    next: "Tell me what to change and I will submit it again.",
  },
  toThread: {
    published: (name: string) => `${name} is published. Everyone in the team can use it from the next conversation.`,
    publishedOff: (name: string) => `${name} is published but switched off. An admin has to turn it on first.`,
    returned: (name: string) => `An admin returned ${name}. The reason was sent to the submitter privately.`,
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
    staysOff: "这个技能目前是关闭的，发布后仍然关闭。",
    overrides: name => `Setall 自带同名的 ${name} 技能，发布后团队会改用这个版本。`,
    personal: "里面有个人信息",
    script: "脚本", scriptCount: count => `包含 ${count} 个脚本`, connectors: "声明的连接器",
    hiddenRemoved: "提交前已删除看不见的字符",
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
    broken: "团队里已有一个同名但已损坏的技能。请先让 Setall 修复或删除它，再发布。",
    failed: "没有成功，请再试一次。",
    adminOnly: "只有团队管理员可以处理。",
    expired: "这张卡片时间太久，已经不能操作，请到技能页处理。",
    waiting: "待发布", close: "关闭",
    toMember: {
      published: (name, who) => `${who}发布了 ${name}，全团队从下一次对话起可以用。`,
      publishedOff: (name, who) => `${who}发布了 ${name}。这个技能目前是关闭的，管理员开启后团队才能用。`,
      returned: (name, who) => `${who}退回了 ${name}，原因是：`,
      next: "告诉我怎么改，我改好后再帮你提交。",
    },
    toThread: {
      published: name => `${name} 已发布，团队里的每个人从下一次对话起都可以用。`,
      publishedOff: name => `${name} 已发布，但目前是关闭的，需要管理员先开启。`,
      returned: name => `管理员退回了 ${name}，原因已私下发给提交人。`,
    },
  },
  "pt-BR": {
    someone: "Uma pessoa que saiu da equipe",
    title: who => `${who} enviou uma habilidade para você publicar`,
    settledTitle: who => `Habilidade enviada por ${who}`,
    name: "Nome", purpose: "Finalidade", content: "Conteúdo completo", files: "Arquivos", changes: "O que muda",
    replaces: name => `Publicar substitui a habilidade ${name} atual.`,
    staysOff: "A habilidade atual está desativada e continuará assim.",
    overrides: name => `A Setall já oferece uma habilidade chamada ${name}. A equipe vai usar esta versão no lugar dela.`,
    personal: "Contém dados pessoais",
    script: "Script", scriptCount: count => count === 1 ? "Contém 1 script" : `Contém ${count} scripts`, connectors: "Conectores declarados",
    hiddenRemoved: "Caracteres invisíveis removidos antes do envio",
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
    broken: "A equipe já tem uma habilidade com este nome, mas ela está com defeito. Peça à Setall para corrigir ou excluir essa habilidade e publique de novo.",
    failed: "Não funcionou. Tente de novo.",
    adminOnly: "Só um administrador da equipe pode decidir.",
    expired: "Este cartão é antigo demais para responder. Abra a habilidade em Habilidades.",
    waiting: "Aguardando publicação", close: "Fechar",
    toMember: {
      published: (name, who) => `${who} publicou ${name}. Toda a equipe pode usar a partir da próxima conversa.`,
      publishedOff: (name, who) => `${who} publicou ${name}. A habilidade está desativada, então ninguém pode usá-la até um administrador ativá-la.`,
      returned: (name, who) => `${who} devolveu ${name}. O motivo:`,
      next: "Diga o que mudar e eu envio de novo.",
    },
    toThread: {
      published: name => `${name} foi publicada. Toda a equipe pode usar a partir da próxima conversa.`,
      publishedOff: name => `${name} foi publicada, mas está desativada. Um administrador precisa ativá-la.`,
      returned: name => `Um administrador devolveu ${name}. O motivo foi enviado em particular a quem enviou.`,
    },
  },
  de: {
    someone: "Ein ehemaliges Mitglied",
    title: who => `${who} hat einen Skill zur Veröffentlichung eingereicht`,
    settledTitle: who => `Von ${who} eingereichter Skill`,
    name: "Name", purpose: "Zweck", content: "Vollständiger Inhalt", files: "Dateien", changes: "Änderungen",
    replaces: name => `Beim Veröffentlichen wird der aktuelle Skill ${name} ersetzt.`,
    staysOff: "Der aktuelle Skill ist deaktiviert und bleibt es auch.",
    overrides: name => `Setall bietet bereits einen Skill namens ${name} an. Das Team verwendet dann stattdessen diese Version.`,
    personal: "Enthält personenbezogene Daten",
    script: "Skript", scriptCount: count => count === 1 ? "Enthält 1 Skript" : `Enthält ${count} Skripte`, connectors: "Deklarierte Konnektoren",
    hiddenRemoved: "Vor dem Senden entfernte unsichtbare Zeichen",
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
    broken: "Im Team gibt es bereits einen fehlerhaften Skill mit diesem Namen. Bitten Sie Setall, ihn zu reparieren oder zu löschen, und veröffentlichen Sie dann erneut.",
    failed: "Das hat nicht geklappt. Versuchen Sie es erneut.",
    adminOnly: "Das kann nur ein Team-Admin entscheiden.",
    expired: "Diese Karte ist zu alt. Öffnen Sie den Skill in Skills.",
    waiting: "Wartet auf Veröffentlichung", close: "Schließen",
    toMember: {
      published: (name, who) => `${who} hat ${name} veröffentlicht. Das ganze Team kann den Skill ab der nächsten Unterhaltung nutzen.`,
      publishedOff: (name, who) => `${who} hat ${name} veröffentlicht. Der Skill ist deaktiviert. Niemand kann ihn nutzen, bis ein Admin ihn aktiviert.`,
      returned: (name, who) => `${who} hat ${name} zurückgegeben. Der Grund:`,
      next: "Sagen Sie mir, was ich ändern soll, dann reiche ich den Skill erneut ein.",
    },
    toThread: {
      published: name => `${name} ist veröffentlicht. Das ganze Team kann den Skill ab der nächsten Unterhaltung nutzen.`,
      publishedOff: name => `${name} ist veröffentlicht, aber deaktiviert. Ein Admin muss den Skill erst aktivieren.`,
      returned: name => `Ein Admin hat ${name} zurückgegeben. Der Grund wurde der einreichenden Person privat mitgeteilt.`,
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

/** What publishing does to the skill that has this name now, the team's own or one that Waka provides. */
export function replacedSkill({ changes, staysOff, overridesManaged }: SkillSubmissionContent, name: string, locale: Locale): string | null {
  const copy = SKILL_REVIEW_COPY[locale];
  if (!changes) return overridesManaged ? copy.overrides(name) : null;
  return staysOff ? `${copy.replaces(name)} ${copy.staysOff}` : copy.replaces(name);
}

/** What an admin reads when a decision did not go through. */
export function decisionProblem(error: string, locale: Locale): string {
  const copy = SKILL_REVIEW_COPY[locale];
  return error === "skill_changed" ? copy.changed : error === "skill_exists" ? copy.broken : error === "forbidden" ? copy.adminOnly : copy.failed;
}

export const personalDataLine = (item: PersonalData, locale: Locale) => `${SKILL_REVIEW_COPY[locale].line(item.path, item.line)}: ${item.masked}`;
