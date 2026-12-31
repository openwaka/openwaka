import { splitDetails } from "./approval-details";
import { LOCALES, type Locale } from "./locale";
import { fileBatchTitle } from "./batch-selection";
import { slackReplyCopy } from "./slack-reply-copy";

/**
 * The details of an approval do not fit the chat app. Nobody can approve what they cannot read in full. It is here and not
 * with deniedApproval because the bundle for workflow tools keeps a class that extends Error, and with it the file's imports.
 */
export class ReviewTooLong extends Error {}

export const WORKSPACE_APPROVAL_COPY = {
  en: { question: "Change settings for the whole team?", standard: "Standard", warm: "Warm", style: "Communication style", instructions: "Team instructions", clear: "Clear instructions" },
  zh: { question: "要为整个团队更改设置吗？", standard: "标准", warm: "亲切", style: "沟通风格", instructions: "团队指令", clear: "清空指令" },
  "pt-BR": { question: "Alterar as configurações de toda a equipe?", standard: "Padrão", warm: "Acolhedor", style: "Estilo de comunicação", instructions: "Instruções da equipe", clear: "Apagar instruções" },
  de: { question: "Einstellungen für das gesamte Team ändern?", standard: "Standard", warm: "Herzlich", style: "Kommunikationsstil", instructions: "Teamanweisungen", clear: "Anweisungen löschen" },
};

/** First lines of the cards for account, Doc, task and team settings changes. What follows can be in any language. */
export const SETTINGS_APPROVAL_HEADINGS = {
  en: {
    share: "Share this account with teammates?", leave: "Remove this shared account from your list?",
    renameDoc: "Rename this Doc?", restoreDoc: "Restore an earlier version of this Doc?", runTask: "Run this automation now?", resendTask: "Send this saved result again?",
    skillOn: "Turn on this skill for the whole team?", skillOff: "Turn off this skill for the whole team?",
    pluginOn: "Turn on this plugin for the whole team?", pluginOff: "Turn off this plugin for the whole team?",
    pluginUpdate: "Update this plugin for the whole team?",
    mcp: "Change this MCP server for the whole team?", invite: "Invite these people to the team?", credits: "Ask the team admins for more credits?", website: "Do this on a website?",
    liveData: "Publish this Site with live data?", updateDoc: "Update this Doc?", shareDoc: "Change who can open this Doc?",
    teamsModel: "Change the default model of this Teams channel?", teamsAccess: "Change who can use Setall in Teams?",
    channel: "Change settings for this channel?", api: "Change this custom API for the whole team?",
    resendInvite: "Send these invitations again?", revokeInvite: "Revoke these invitations?", closeAccount: "Close this team account to external channels?",
    disconnectApp: "Disconnect this chat app?", accountAccess: "Change who can use this account?",
    commentRequests: "Change answers in file comments?",
    installSkill: "Install this outside skill for the whole team?",
    submitSkill: "Submit this skill to the team admins?", publishSkill: "Publish this skill for the whole team?", returnSkill: "Return this skill to the person who submitted it?",
    asaasPayer: "Add this payer in Asaas?", pixCharge: "Create this Pix charge?", cancelPixCharge: "Cancel this Pix charge?",
  },
  zh: {
    share: "把这个账号共享给同事？", leave: "把这个共享账号从你的列表移除？",
    renameDoc: "重命名这份文档？", restoreDoc: "恢复这份文档的旧版本？", runTask: "现在运行这个自动任务？", resendTask: "重新发送这次运行已保存的结果？",
    skillOn: "为整个团队开启这个技能？", skillOff: "为整个团队关闭这个技能？",
    pluginOn: "为整个团队开启这个插件？", pluginOff: "为整个团队关闭这个插件？",
    pluginUpdate: "为整个团队更新这个插件？",
    mcp: "为整个团队更改这个 MCP 服务器？", invite: "邀请这些人加入团队？", credits: "请团队管理员增加积分？", website: "在网站上执行这一步？",
    liveData: "发布这个带实时数据的站点？", updateDoc: "更新这份文档？", shareDoc: "更改谁能打开这份文档？",
    teamsModel: "更改这个 Teams 频道的默认模型？", teamsAccess: "更改谁能在 Teams 里使用 Setall？",
    channel: "更改本频道的设置？", api: "为整个团队更改这个自定义 API？",
    resendInvite: "重新发送这些邀请？", revokeInvite: "撤销这些邀请？", closeAccount: "不再允许外部频道使用这个团队账号？",
    disconnectApp: "断开这个聊天应用？", accountAccess: "更改谁能使用这个账号？",
    commentRequests: "更改文件评论里的回答设置？",
    installSkill: "为整个团队安装这个外部技能？",
    submitSkill: "提交技能给管理员？", publishSkill: "为整个团队发布这个技能？", returnSkill: "把这个技能退回给提交的人？",
    asaasPayer: "在 Asaas 添加这位付款人？", pixCharge: "创建这笔 Pix 收款？", cancelPixCharge: "取消这笔 Pix 收款？",
  },
  "pt-BR": {
    share: "Compartilhar esta conta com colegas?", leave: "Remover esta conta compartilhada da sua lista?",
    renameDoc: "Renomear este documento?", restoreDoc: "Restaurar uma versão anterior deste documento?", runTask: "Executar esta automação agora?", resendTask: "Enviar este resultado salvo novamente?",
    skillOn: "Ativar esta habilidade para toda a equipe?", skillOff: "Desativar esta habilidade para toda a equipe?",
    pluginOn: "Ativar este plugin para toda a equipe?", pluginOff: "Desativar este plugin para toda a equipe?",
    pluginUpdate: "Atualizar este plugin para toda a equipe?",
    mcp: "Alterar este servidor MCP para toda a equipe?", invite: "Convidar estas pessoas para a equipe?", credits: "Pedir mais créditos aos administradores da equipe?", website: "Fazer isto em um site?",
    liveData: "Publicar este site com dados ao vivo?", updateDoc: "Atualizar este documento?", shareDoc: "Alterar quem pode abrir este documento?",
    teamsModel: "Alterar o modelo padrão deste canal do Teams?", teamsAccess: "Alterar quem pode usar a Setall no Teams?",
    channel: "Alterar as configurações deste canal?", api: "Alterar esta API personalizada para toda a equipe?",
    resendInvite: "Reenviar estes convites?", revokeInvite: "Revogar estes convites?", closeAccount: "Fechar esta conta da equipe para canais externos?",
    disconnectApp: "Desconectar este app de mensagens?", accountAccess: "Alterar quem pode usar esta conta?",
    commentRequests: "Alterar as respostas nos comentários dos arquivos?",
    installSkill: "Instalar esta habilidade externa para toda a equipe?",
    submitSkill: "Enviar esta habilidade aos administradores da equipe?", publishSkill: "Publicar esta habilidade para toda a equipe?", returnSkill: "Devolver esta habilidade a quem a enviou?",
    asaasPayer: "Cadastrar este pagador no Asaas?", pixCharge: "Criar esta cobrança Pix?", cancelPixCharge: "Cancelar esta cobrança Pix?",
  },
  de: {
    share: "Dieses Konto mit Teammitgliedern teilen?", leave: "Dieses geteilte Konto aus Ihrer Liste entfernen?",
    renameDoc: "Dieses Dokument umbenennen?", restoreDoc: "Eine frühere Version dieses Dokuments wiederherstellen?", runTask: "Diese Automatisierung jetzt ausführen?", resendTask: "Dieses gespeicherte Ergebnis erneut senden?",
    skillOn: "Diesen Skill für das ganze Team aktivieren?", skillOff: "Diesen Skill für das ganze Team deaktivieren?",
    pluginOn: "Dieses Plugin für das ganze Team aktivieren?", pluginOff: "Dieses Plugin für das ganze Team deaktivieren?",
    pluginUpdate: "Dieses Plugin für das ganze Team aktualisieren?",
    mcp: "Diesen MCP-Server für das ganze Team ändern?", invite: "Diese Personen ins Team einladen?", credits: "Die Team-Admins um mehr Credits bitten?", website: "Diesen Schritt auf einer Website ausführen?",
    liveData: "Diese Website mit Live-Daten veröffentlichen?", updateDoc: "Dieses Dokument aktualisieren?", shareDoc: "Ändern, wer dieses Dokument öffnen kann?",
    teamsModel: "Das Standardmodell dieses Teams-Kanals ändern?", teamsAccess: "Ändern, wer Setall in Teams nutzen kann?",
    channel: "Einstellungen für diesen Kanal ändern?", api: "Diese eigene API für das ganze Team ändern?",
    resendInvite: "Diese Einladungen erneut senden?", revokeInvite: "Diese Einladungen zurückziehen?", closeAccount: "Dieses Teamkonto für externe Kanäle schließen?",
    disconnectApp: "Diese Chat-App trennen?", accountAccess: "Ändern, wer dieses Konto nutzen kann?",
    commentRequests: "Antworten in Dateikommentaren ändern?",
    installSkill: "Diesen externen Skill für das ganze Team installieren?",
    submitSkill: "Diesen Skill bei den Team-Admins einreichen?", publishSkill: "Diesen Skill für das ganze Team veröffentlichen?", returnSkill: "Diesen Skill an die einreichende Person zurückgeben?",
    asaasPayer: "Diesen Zahler in Asaas anlegen?", pixCharge: "Diese Pix-Zahlungsanforderung erstellen?", cancelPixCharge: "Diese Pix-Zahlungsanforderung stornieren?",
  },
} satisfies Record<Locale, Record<string, string>>;

/** How the cards for Slack channel settings begin. The channel's name follows and can be in any language. */
const SLACK_SETTINGS_STARTS: Record<Locale, string[]> = {
  en: ["Change settings for #", "Change how Setall posts in #"],
  zh: ["更改 #", "修改 Setall 在 #"],
  "pt-BR": ["Alterar as configurações de #", "Mudar como a Setall publica em #"],
  de: ["Einstellungen für #", "Ändern, wie Setall in #"],
};

type SlackChannelCopy = {
  topic: string; newTopic: string; remove: string; removeNote: string; archive: string; archiveNote: string; leave: string; leaveNote: string;
  createPublic: string; createPrivate: string; invite: string; join: string;
  channel: string; people: string; you: string; publicNote: string; historyNote: string; joinFirst: string; joinNote: string;
};
export const SLACK_CHANNEL_COPY: Record<Locale, SlackChannelCopy> = {
  en: {
    topic: "Replace this Slack channel’s topic?", newTopic: "New topic: ",
    remove: "Remove people from this Slack channel?", removeNote: "They will leave the channel but stay in the workspace.",
    archive: "Archive this Slack channel?", archiveNote: "Nobody can post there. A Slack admin can restore the channel.",
    leave: "Have Setall leave this Slack channel?", leaveNote: "Setall will stop answering there.",
    createPublic: "Create a public Slack channel?", createPrivate: "Create a private Slack channel?",
    invite: "Invite people to this Slack channel?", join: "Let Setall join this Slack channel?",
    channel: "Channel: ", people: "People: ", you: "you", publicNote: "Anyone in the workspace can find and join it.",
    historyNote: "They can read earlier messages in this private channel.", joinFirst: "Setall will join the channel first.",
    joinNote: "Setall can read messages there and replies when mentioned.",
  },
  zh: {
    topic: "替换这个 Slack 频道的主题？", newTopic: "新主题：",
    remove: "从这个 Slack 频道移除成员？", removeNote: "他们将退出频道，但仍是工作区成员。",
    archive: "归档这个 Slack 频道？", archiveNote: "归档后任何人都不能在这里发消息。Slack 管理员可以恢复频道。",
    leave: "让 Setall 退出这个 Slack 频道？", leaveNote: "Setall 将不再在这里回复。",
    createPublic: "创建公开的 Slack 频道？", createPrivate: "创建私密的 Slack 频道？",
    invite: "邀请成员加入这个 Slack 频道？", join: "让 Setall 加入这个 Slack 频道？",
    channel: "频道：", people: "成员：", you: "你", publicNote: "工作区里的任何人都能找到并加入。",
    historyNote: "他们能看到这个私密频道以前的消息。", joinFirst: "Setall 会先加入这个频道。",
    joinNote: "加入后，Setall 能读取频道消息，有人 @ 它时会回复。",
  },
  "pt-BR": {
    topic: "Substituir o tópico deste canal do Slack?", newTopic: "Novo tópico: ",
    remove: "Remover pessoas deste canal do Slack?", removeNote: "Elas sairão do canal, mas continuarão no workspace.",
    archive: "Arquivar este canal do Slack?", archiveNote: "Ninguém poderá publicar nele. Um administrador do Slack poderá restaurar o canal.",
    leave: "Fazer a Setall sair deste canal do Slack?", leaveNote: "A Setall deixará de responder neste canal.",
    createPublic: "Criar um canal público no Slack?", createPrivate: "Criar um canal privado no Slack?",
    invite: "Convidar pessoas para este canal do Slack?", join: "Permitir que a Setall entre neste canal do Slack?",
    channel: "Canal: ", people: "Pessoas: ", you: "você", publicNote: "Qualquer pessoa do workspace pode encontrar o canal e entrar nele.",
    historyNote: "Elas poderão ler as mensagens anteriores deste canal privado.", joinFirst: "A Setall vai entrar no canal primeiro.",
    joinNote: "A Setall poderá ler as mensagens do canal e responder quando for mencionada.",
  },
  de: {
    topic: "Das Thema dieses Slack-Kanals ersetzen?", newTopic: "Neues Thema: ",
    remove: "Personen aus diesem Slack-Kanal entfernen?", removeNote: "Sie verlassen den Kanal und bleiben im Workspace.",
    archive: "Diesen Slack-Kanal archivieren?", archiveNote: "Niemand kann dort mehr posten. Ein Slack-Admin kann den Kanal wiederherstellen.",
    leave: "Soll Setall diesen Slack-Kanal verlassen?", leaveNote: "Setall antwortet dort dann nicht mehr.",
    createPublic: "Öffentlichen Slack-Kanal erstellen?", createPrivate: "Privaten Slack-Kanal erstellen?",
    invite: "Personen in diesen Slack-Kanal einladen?", join: "Soll Setall diesem Slack-Kanal beitreten?",
    channel: "Kanal: ", people: "Personen: ", you: "Sie", publicNote: "Alle im Workspace können ihn finden und beitreten.",
    historyNote: "Sie können frühere Nachrichten in diesem privaten Kanal lesen.", joinFirst: "Setall tritt dem Kanal zuerst bei.",
    joinNote: "Setall kann dort Nachrichten lesen und antwortet bei Erwähnung.",
  },
};

export const APPROVAL_COPY: Record<Locale, {
  usageLimitPrompt: string;
  approve: string;
  deny: string;
  stop: string;
  approved: string;
  denied: string;
  stopped: string;
  cancelled: string;
  superseded: string;
  expired: string;
  noAnswer: string;
  continued: string;
  stoppedHere: string;
  waitingStatus: string;
  /** The same to the one person who can answer, on a page that only they read. */
  waitingForYou: string;
  replyWithNumberHint: string;
  multiplePendingHint: string;
  earlyAnswerHint: string;
}> = {
  en: {
    usageLimitPrompt: "Setall paused this conversation as a safety check for long-running activity. If everything looks right, approve to keep going.",
    approve: "Approve",
    deny: "Deny",
    stop: "Stop",
    approved: "Approved",
    denied: "Denied",
    stopped: "Stopped",
    cancelled: "Cancelled",
    superseded: "New message received. This request did not run.",
    expired: "No longer needed",
    noAnswer: "No answer, so I'll send what's done.",
    continued: "You chose to continue, so I'll do the rest.",
    stoppedHere: "Stopping here. I'll send what's done.",
    waitingStatus: "Waiting for the requester to approve or deny.",
    waitingForYou: "Waiting for you",
    replyWithNumberHint: "Reply with a number to choose.",
    multiplePendingHint: "There are multiple pending approvals. Tap the button on the one you want to confirm.",
    earlyAnswerHint: "You answered before I had sent everything, so I didn't count it. Please check the messages above, then answer again.",
  },
  zh: {
    usageLimitPrompt: "当前会话已触发防异常长跑安全保护，暂时暂停。如果任务运行正常，点「批准」即可继续。",
    approve: "批准",
    deny: "拒绝",
    stop: "停止",
    approved: "已批准",
    denied: "已拒绝",
    stopped: "已停止",
    cancelled: "已取消",
    superseded: "已收到你的新消息，原卡上的操作没有执行。",
    expired: "无需再确认",
    noAnswer: "没有收到回复，我先交付已完成的部分。",
    continued: "你选了继续，我接着做剩下的部分。",
    stoppedHere: "到此为止，我先交付已完成的部分。",
    waitingStatus: "已暂停，等待发起人确认。",
    waitingForYou: "等你确认",
    replyWithNumberHint: "回复序号即可选择。",
    multiplePendingHint: "当前有多个待确认的操作，请直接点击对应卡片上的按钮。",
    earlyAnswerHint: "你回复时我还没发完，这次不算。请看完上面的消息，再回复一次。",
  },
  "pt-BR": {
    usageLimitPrompt: "Esta conversa foi pausada como proteção contra execuções muito longas. Se estiver tudo certo, aprove para continuar.",
    approve: "Aprovar",
    deny: "Recusar",
    stop: "Parar",
    approved: "Aprovado",
    denied: "Recusado",
    stopped: "Parado",
    cancelled: "Cancelado",
    superseded: "Nova mensagem recebida. Esta solicitação não foi executada.",
    expired: "Não é mais necessário",
    noAnswer: "Sem resposta, então vou enviar o que está pronto.",
    continued: "Você escolheu continuar, então vou fazer o restante.",
    stoppedHere: "Parando por aqui. Vou enviar o que está pronto.",
    waitingStatus: "Aguardando quem fez a solicitação aprovar ou recusar.",
    waitingForYou: "Aguardando você",
    replyWithNumberHint: "Responda com um número para escolher.",
    multiplePendingHint: "Há várias aprovações pendentes. Toque no botão do cartão que deseja confirmar.",
    earlyAnswerHint: "Você respondeu antes de eu enviar tudo, então não contei a resposta. Confira as mensagens acima e responda de novo.",
  },
  de: {
    usageLimitPrompt: "Diese Unterhaltung wurde als Schutz vor ungewöhnlich langen Durchläufen pausiert. Wenn alles in Ordnung aussieht, geben Sie die Fortsetzung frei.",
    approve: "Freigeben",
    deny: "Ablehnen",
    stop: "Stoppen",
    approved: "Freigegeben",
    denied: "Abgelehnt",
    stopped: "Gestoppt",
    cancelled: "Abgebrochen",
    superseded: "Neue Nachricht erhalten. Diese Anfrage wurde nicht ausgeführt.",
    expired: "Nicht mehr nötig",
    noAnswer: "Keine Antwort. Ich sende die bisherigen Ergebnisse.",
    continued: "Sie haben „Fortsetzen“ gewählt. Ich erledige den Rest.",
    stoppedHere: "Hier ist Schluss. Ich sende die bisherigen Ergebnisse.",
    waitingStatus: "Wartet auf Freigabe oder Ablehnung durch die anfragende Person.",
    waitingForYou: "Wartet auf Sie",
    replyWithNumberHint: "Antworten Sie mit einer Nummer, um auszuwählen.",
    multiplePendingHint: "Es warten mehrere Freigaben. Tippen Sie auf die Schaltfläche der Karte, die Sie bestätigen möchten.",
    earlyAnswerHint: "Sie haben geantwortet, bevor ich alles gesendet hatte. Diese Antwort zählt nicht. Bitte prüfen Sie die Nachrichten oben und antworten Sie noch einmal.",
  },
};

/** Only the requester can answer, so name them where the chat knows who they are. */
export function approvalWaitingStatus(locale: Locale, requester?: string): string {
  if (!requester) return APPROVAL_COPY[locale].waitingStatus;
  return {
    en: `Waiting for ${requester} to approve or deny.`,
    zh: `等待 ${requester} 批准或拒绝。`,
    "pt-BR": `Aguardando ${requester} aprovar ou recusar.`,
    de: `Wartet auf Freigabe oder Ablehnung durch ${requester}.`,
  }[locale];
}

const DE_PATTERN = /\b(?:trennen|planen|ausführen|abbrechen|genehmigen|freigeben|ablehnen|persönlich|Konto|Aufgabe|Automatisierung|fortfahren|stoppen|löschen|aktualisieren|endgültig)\b/iu;
const CJK_PATTERN = /[\u3400-\u9fff]/;
const PT_BR_PATTERN = /[ãõç]|(?:\b(?:desconectar|agendar|executar|cancelar|aprovar|recusar|equipe|pessoal|conta|tarefa|orçamento|continuar|parar)\b)/iu;

export function numberedApprovalText(prompt: string, labels: readonly string[], locale: Locale) {
  return [prompt, "", ...labels.map((label, i) => `${i + 1}. ${label}`), "", APPROVAL_COPY[locale].replyWithNumberHint].join("\n");
}

export const EVENT_APPROVAL_COPY = {
  en: { create: "Create this automation?", delete: "Delete this automation and its history?", update: "Change this automation?", live: "Run this automation with real actions?", script: "Script · runs for every event without AI" },
  zh: { create: "创建这个自动任务？", delete: "删除这个自动任务和运行记录？", update: "修改这个自动任务？", live: "实际执行这个自动任务的操作？", script: "脚本 · 每个事件都会运行，不使用 AI" },
  "pt-BR": { create: "Criar esta automação?", delete: "Excluir esta automação e o histórico?", update: "Alterar esta automação?", live: "Executar ações reais?", script: "Script · executado a cada evento, sem IA" },
  de: { create: "Diese Automatisierung erstellen?", delete: "Diese Automatisierung und ihren Verlauf löschen?", update: "Diese Automatisierung ändern?", live: "Diese Automatisierung mit echten Aktionen ausführen?", script: "Skript · läuft bei jedem Ereignis ohne KI" },
} satisfies Record<Locale, Record<string, string>>;

export const SITE_APPROVAL_COPY = {
  en: { create: "Publish new Site", update: "Update Site", preview: "Deploy Site preview", promote: "Publish Site preview to live", discard: "Discard Site preview", changes: "Changes", to: "Messages go to", none: "nobody", web: "private web chat", slack_dm: "private Slack chat", change: "Change Site data", count: "Rows affected", add: "Grant Site access", remove: "Remove Site access", removeDomain: "Disconnect Site custom domain" },
  zh: { create: "发布新站点", update: "更新站点", preview: "部署站点预览", promote: "将站点预览发布上线", discard: "放弃站点预览", changes: "改动", to: "消息发送至", none: "不发送", web: "网页私聊", slack_dm: "Slack 私聊", change: "修改站点数据", count: "影响行数", add: "授予站点访问权限", remove: "撤销站点访问权限", removeDomain: "断开站点自定义域名" },
  "pt-BR": { create: "Publicar novo Site", update: "Atualizar Site", preview: "Implantar prévia do Site", promote: "Publicar prévia do Site no ar", discard: "Descartar prévia do Site", changes: "Mudanças", to: "Enviar mensagens para", none: "ninguém", web: "conversa privada na web", slack_dm: "mensagem direta no Slack", change: "Alterar dados do Site", count: "Linhas afetadas", add: "Conceder acesso ao Site", remove: "Remover acesso ao Site", removeDomain: "Desconectar domínio personalizado do Site" },
  de: { create: "Neue Site veröffentlichen", update: "Site aktualisieren", preview: "Site-Vorschau bereitstellen", promote: "Site-Vorschau live schalten", discard: "Site-Vorschau verwerfen", changes: "Änderungen", to: "Nachrichten an", none: "niemanden", web: "privater Webchat", slack_dm: "Slack-Direktnachricht", change: "Daten der Site ändern", count: "Betroffene Zeilen", add: "Zugriff auf die Site gewähren", remove: "Zugriff auf die Site entziehen", removeDomain: "Eigene Domain der Site trennen" },
};

/**
 * Infer the language of an approval prompt from its text, falling back to the member's saved locale.
 * Prompts generated by Setall tools follow the chat language even when the member's account locale is still English.
 */
export function inferApprovalLocale(prompt: string | undefined, fallback: Locale = "en"): Locale {
  // A card can wait for days, so one can still have the former name.
  prompt &&= splitDetails(prompt).card.replaceAll("Waka", "Setall");
  if (prompt) {
    for (const locale of LOCALES) {
      if ([...Object.values(SETTINGS_APPROVAL_HEADINGS[locale]), ...SLACK_SETTINGS_STARTS[locale], slackReplyCopy[locale].allTitle]
        .some(heading => prompt.startsWith(heading))) return locale;
    }
    if (prompt.startsWith("Rename ")) return "en";
    if (prompt.startsWith("Renomear ")) return "pt-BR";
    if (/^[^\n]+-Kont(?:o|en) umbenennen\?/.test(prompt)) return "de";
    if (prompt.startsWith("Change tool permissions?") || prompt.startsWith("Run this lookup")) return "en";
    if (prompt.startsWith("Alterar permissões das ferramentas?")) return "pt-BR";
    if (prompt.startsWith("Tool-Berechtigungen ändern?") || prompt.startsWith("Diese Abfrage ")) return "de";
    if (/^Executar (?:\d+ consulta|esta chamada paga|\d+ chamadas pagas)|^Definir um orçamento de dados AIsa/.test(prompt)) return "pt-BR";
    if (/^(?:Diese Datenabfrage|\d+ Datenabfragen|Diesen kostenpflichtigen Aufruf|\d+ kostenpflichtige Aufrufe) für voraussichtlich|^Ein AIsa-Datenbudget von/.test(prompt)) return "de";
    if (/^Set an? .*AIsa data budget|^Run .* for an estimated (?:US\$|[\d,.<]+ credit).*\n[\s\S]*Optional conversation budget/.test(prompt)) return "en";
    // The instructions preview may be in a different language from the card.
    for (const locale of LOCALES) {
      if (prompt.startsWith(WORKSPACE_APPROVAL_COPY[locale].question)) return locale;
      // Channel and member names can be in any language.
      const { createPublic, createPrivate, invite, join, topic, remove, archive, leave } = SLACK_CHANNEL_COPY[locale];
      if ([createPublic, createPrivate, invite, join, topic, remove, archive, leave].some(heading => prompt.startsWith(heading))) return locale;
    }
    // An event handler's prompt ends with its instruction or script, in any language.
    for (const locale of LOCALES) {
      if (Object.values(EVENT_APPROVAL_COPY[locale]).some((line) => prompt.startsWith(line))) return locale;
      // A Site title can be in any language.
      const { create, update, preview, promote, discard, change, add, remove, removeDomain } = SITE_APPROVAL_COPY[locale];
      if ([create, update, preview, promote, discard, change, add, remove, removeDomain].some(heading => prompt.startsWith(heading + "\n"))) return locale;
    }
    // Lookup keywords can be in a different language from the member's approval controls.
    if (/^Run (?:this data lookup|\d+ data lookups|this paid request|\d+ paid requests) for an estimated (?:US\$|[\d,.<]+ credit)/.test(prompt)) return fallback;
    const files = fileBatchTitle(prompt);
    if (files) return files.locale;
    // Connector headings start with a localized verb. Quoted text and recipient names can be in any language.
    if (/^(?:Send|Forward|Publish|Post|Share|Request|Delete|Cancel|Make|Proceed)\b/.test(prompt)) return "en";
    if (/^(?:Enviar|Encaminhar|Publicar|Compartilhar|Solicitar|Excluir|Cancelar|Fazer|Realizar)\b/.test(prompt)) return "pt-BR";
    if (/^(?:(?:E-Mail|Diesen Entwurf|Antwort|Nachricht|Einladung|\d+ E-Mails)\b[^\n]*\bsenden|Diese Nachricht\b[^\n]*\bweiterleiten|(?:Diesen Beitrag|Kommentar)\b[^\n]*\bveröffentlichen|Zugriff\b[^\n]*\bteilen|Zahlung\b[^\n]*\banfordern|Dieses Element\b[^\n]*\b(?:löschen|abbrechen)|Diese Änderung\b[^\n]*\bvornehmen|Diese \d+ Aktionen\b[^\n]*\bausführen)\?/.test(prompt)) return "de";
    // AIsa Ads and Social headings start with a fixed phrase. Post text and account names can be in any language.
    if (/^(?:Schedule this post|Save this post|Update this (?:draft|scheduled post)|Run this change on |Disconnect the team's )/.test(prompt)) return "en";
    if (/^(?:Agendar esta postagem|Salvar esta postagem|Atualizar (?:este rascunho|esta postagem agendada)|Executar esta alteração no |Desconectar a (?:conta|conexão) )/.test(prompt)) return "pt-BR";
    if (/^(?:Diesen Beitrag (?:planen|als Entwurf speichern|löschen)|Diesen (?:Entwurf|geplanten Beitrag) aktualisieren|Diese Änderung in )|^[^\n]*-(?:Konto|Verbindung) „[^\n]*“ des Teams trennen\?/.test(prompt)) return "de";
    if (CJK_PATTERN.test(prompt)) return "zh";
    if (PT_BR_PATTERN.test(prompt)) return "pt-BR";
    if (DE_PATTERN.test(prompt)) return "de";
  }
  return fallback;
}

export function localizeApprovalOptionLabel(option: { id: string; label: string }, locale: Locale, kind?: string): string {
  const copy = APPROVAL_COPY[locale];
  if (option.id === "approve") return copy.approve;
  // Eve's budget request uses the same "deny" ID as tool approvals, but labels it Stop.
  if (option.id === "deny") return kind === "budget" ? copy.stop : copy.deny;
  if (option.id === "stop") return copy.stop;
  return option.label;
}

export function localizeApprovalOutcome(
  outcome: string | undefined,
  locale: Locale,
  answeredBy?: string,
  kind?: string,
): string {
  const copy = APPROVAL_COPY[locale];
  // A scheduled run asks whether to continue. If nobody answers, it still delivers what it has.
  if (kind === "scheduled") return outcome === "accepted" ? copy.continued : outcome === "declined" ? copy.stoppedHere : copy.noAnswer;
  if (outcome === "superseded-by-message" && kind !== "budget") return copy.superseded;
  if (outcome !== "accepted" && outcome !== "declined") return copy.expired;
  const base = outcome === "accepted" ? copy.approved : kind === "budget" ? copy.stopped : copy.cancelled;
  if (!answeredBy) return base;
  if (locale === "zh") return `${base}（${answeredBy}）`;
  if (locale === "pt-BR") return `${base} por ${answeredBy}`;
  if (locale === "de") return `${base} von ${answeredBy}`;
  return `${base} by ${answeredBy}`;
}

const STEP_OUTCOMES = {
  once: { en: "Approved for this time.", zh: "已批准，仅这一次。", "pt-BR": "Aprovado só desta vez.", de: "Für dieses Mal genehmigt." },
  always: {
    en: "Approved for every run of this task.", zh: "已批准，这个任务以后每次运行都直接做。",
    "pt-BR": "Aprovado para todas as execuções desta tarefa.", de: "Für alle Ausführungen dieser Aufgabe genehmigt.",
  },
  // The task or the team's settings changed while the card waited.
  "not-saved": {
    en: "Approved for this time only. The task or a setting changed meanwhile.", zh: "仅批准这一次。等待期间任务或设置有变动。",
    "pt-BR": "Aprovado só desta vez. A tarefa ou uma configuração mudou.", de: "Nur für dieses Mal genehmigt. Aufgabe oder Einstellung wurde geändert.",
  },
  "dont-allow": { en: "Not allowed. I'll skip this step.", zh: "未获允许，我会跳过这一步。", "pt-BR": "Não permitido. Pularei esta etapa.", de: "Nicht erlaubt. Ich überspringe diesen Schritt." },
  message: {
    en: "You wrote something else, so I'll skip this step.", zh: "你发了别的消息，我会跳过这一步。",
    "pt-BR": "Você escreveu outra coisa, então pularei esta etapa.", de: "Es kam eine andere Nachricht. Ich überspringe diesen Schritt.",
  },
  "no-answer": { en: "No answer, so I'll skip this step.", zh: "没有收到回复，我会跳过这一步。", "pt-BR": "Sem resposta, então pularei esta etapa.", de: "Keine Antwort. Ich überspringe diesen Schritt." },
  ended: { en: "No longer waiting. This step was not done.", zh: "已不再等待，这一步没有做。", "pt-BR": "Não está mais aguardando. Esta etapa não foi feita.", de: "Wartet nicht mehr. Dieser Schritt wurde nicht ausgeführt." },
} satisfies Record<string, Record<Locale, string>>;

/** How a card about one step of an automation ended. */
export const localizeStepOutcome = (outcome: keyof typeof STEP_OUTCOMES, locale: Locale) => STEP_OUTCOMES[outcome][locale];

const APPROVE_OPTION_LABELS = new Set(
  (Object.values(APPROVAL_COPY)).map((copy) => copy.approve.toLowerCase()),
);
const REJECT_OPTION_LABELS = new Set(
  (Object.values(APPROVAL_COPY)).flatMap((copy) => [copy.deny.toLowerCase(), copy.stop.toLowerCase()]),
);

/** Whether a 2-option prompt is a localized Approve/Deny or Approve/Stop confirmation pair. */
export function isApprovalOptionPair(labels: readonly string[]): boolean {
  if (labels.length !== 2) return false;
  const first = labels[0]?.trim().toLowerCase() ?? "";
  const second = labels[1]?.trim().toLowerCase() ?? "";
  return APPROVE_OPTION_LABELS.has(first) && REJECT_OPTION_LABELS.has(second);
}
