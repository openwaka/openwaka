import { SETTINGS_APPROVAL_HEADINGS, WORKSPACE_APPROVAL_COPY } from "../../lib/approval-copy";
import type { Locale } from "../../lib/locale";
import { cardText, reviewPrompt } from "./connector-approval-copy";

type Heading = keyof typeof SETTINGS_APPROVAL_HEADINGS["en"];
type Line = string | { label?: string; from?: string; to?: string; item?: string };

export const SETTINGS_LABELS = {
  en: {
    version: "Restore version", current: "Current version", publicDoc: "This Doc is public. Anyone with the link will see the change.",
    task: "Task", destination: "Delivers to", webChat: "web chat", creator: "Creator", name: "Name", status: "Status", on: "On", off: "Off",
    teamName: "Team name", replyLanguage: "Reply language", sameAsMessage: "Same as the message", timeZone: "Time zone", notSet: "Not set",
    defaultModel: "Default model", affected: "Members affected (no model of their own)", team: "Team", role: "Role", member: "Member", emails: "Waka emails",
    coverOutOfOffice: "Cover for out-of-office teammates",
  },
  zh: {
    version: "恢复到版本", current: "当前版本", publicDoc: "这份文档是公开的，任何有链接的人都会看到变化。",
    task: "任务", destination: "发送到", webChat: "网页聊天", creator: "创建人", name: "名称", status: "状态", on: "开启", off: "关闭",
    teamName: "团队名", replyLanguage: "回复语言", sameAsMessage: "跟消息一致", timeZone: "时区", notSet: "未设置",
    defaultModel: "默认模型", affected: "受影响的成员数（没有自选模型）", team: "团队", role: "角色", member: "成员", emails: "Waka 会发邮件给",
    coverOutOfOffice: "代答不在岗同事的问题",
  },
  "pt-BR": {
    version: "Restaurar a versão", current: "Versão atual", publicDoc: "Este documento é público. Qualquer pessoa com o link verá a mudança.",
    task: "Tarefa", destination: "Entrega em", webChat: "chat na web", creator: "Criada por", name: "Nome", status: "Status", on: "Ativado", off: "Desativado",
    teamName: "Nome da equipe", replyLanguage: "Idioma das respostas", sameAsMessage: "O mesmo da mensagem", timeZone: "Fuso horário", notSet: "Não definido",
    defaultModel: "Modelo padrão", affected: "Membros afetados (sem modelo próprio)", team: "Equipe", role: "Função", member: "Membro", emails: "A Waka envia um e-mail para",
    coverOutOfOffice: "Cobrir colegas ausentes",
  },
  de: {
    version: "Version wiederherstellen", current: "Aktuelle Version", publicDoc: "Dieses Dokument ist öffentlich. Alle mit dem Link sehen die Änderung.",
    task: "Aufgabe", destination: "Zustellung an", webChat: "Web-Chat", creator: "Erstellt von", name: "Name", status: "Status", on: "Aktiviert", off: "Deaktiviert",
    teamName: "Teamname", replyLanguage: "Antwortsprache", sameAsMessage: "Wie die Nachricht", timeZone: "Zeitzone", notSet: "Nicht festgelegt",
    defaultModel: "Standardmodell", affected: "Betroffene Mitglieder (ohne eigenes Modell)", team: "Team", role: "Rolle", member: "Mitglied", emails: "Waka schreibt eine E-Mail an",
    coverOutOfOffice: "Abwesende Teammitglieder vertreten",
  },
} satisfies Record<Locale, Record<string, string>>;

/** One card for every settings change: a fixed heading, then the exact values. Text is never shortened. */
export function settingsPrompt(heading: Heading | "team", lines: Line[], locale: Locale, channel: string) {
  const render = (value: string) => cardText(value, channel);
  const title = heading === "team" ? WORKSPACE_APPROVAL_COPY[locale].question : SETTINGS_APPROVAL_HEADINGS[locale][heading];
  return reviewPrompt([title, ...lines.map(line => {
    if (typeof line === "string") return line;
    if (line.item !== undefined) return `• ${render(line.item)}`;
    const value = line.from === undefined ? render(line.to ?? "") : `${render(line.from)} → ${render(line.to ?? "")}`;
    return line.label ? `${line.label} · ${value}` : value;
  })].join("\n"), channel);
}
