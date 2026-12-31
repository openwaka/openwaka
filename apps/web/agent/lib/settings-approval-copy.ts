import { SETTINGS_APPROVAL_HEADINGS, WORKSPACE_APPROVAL_COPY } from "@waka/protocol/approval-copy";
import type { Locale } from "../../lib/locale";
import { cardText, reviewLimit, reviewPrompt } from "./connector-approval-copy";

type Heading = keyof typeof SETTINGS_APPROVAL_HEADINGS["en"];
export type Line = string | { label?: string; from?: string; to?: string; item?: string };

export const SETTINGS_LABELS = {
  en: {
    publicReaders: "Anyone with the link can read and download this Doc, including live data and future versions. Copies cannot be recalled.", teamReaders: "All signed-in team members can read this Doc and its live data.",
    onlyMe: "Only me",
    myDepartment: "My department",
    takeBack: "You become the owner. Others lose access and external use stops.",
    teamGrant: "All team members can read data and run allowed actions with your sign-in. Admins can manage this account.",
    externalWarning: "People outside the team may see results when this connection reads data or performs allowed actions in external channels.",
    version: "Restore version", current: "Current version", publicDoc: "This Doc is public. Anyone with the link will see the change.",
    task: "Automation", destination: "Delivers to", webChat: "web chat", creator: "Creator", name: "Name", status: "Status", on: "On", off: "Off",
    teamName: "Team name", replyLanguage: "Reply language", sameAsMessage: "Same as the message", timeZone: "Time zone", notSet: "Not set",
    defaultModel: "Default model", affected: "Members affected (no model of their own)", team: "Team", role: "Role", member: "Member", emails: "Setall emails", sendsTo: "Goes to",
    viewers: "Who can see it", clientViewers: "Clients", clientScopePrefix: "only rows matching their account in ", creatorAndAdmins: "The creator, workspace admins", wholeTeam: "Everyone in the team", anyoneWithLink: "Anyone with the link", now: "Now", after: "After", linkOff: "The link stops working for people outside the team. Downloaded copies cannot be recalled.", personalAccount: "personal account", teamAccount: "team account",
    reads: "Reads", fields: "Fields shown", refresh: "Refreshes every",
    liveNote: "Setall keeps reading this without asking again. Viewers get only these fields, never the account.", noLiveData: "The page will have no live data.",
    coverOutOfOffice: "Cover for out-of-office teammates",
    cloudBrowser: "Use websites in a cloud browser",
    pluginSkills: "Skills in this plugin", pluginOnNote: "The team can use these skills again. No accounts will be connected.",
    pluginFiles: "Files (+ added, ~ changed, − removed)", pluginAddedSkills: "Added skills",
    pluginChangedSkills: "Changed skills", pluginRemovedSkills: "Removed skills",
    pluginRemovedServices: "Removed services",
    pluginServices: "New or changed services", pluginSignIn: "Sign in to these services separately after updating.",
    pluginDetails: "Review in Integrations", pluginScripts: "Scripts added or changed",
    pluginOffNote: "The team can no longer load these skills. Scheduled tasks keep running and may give different results.",
    allowMemberCustomTools: "Members can add personal MCP servers and REST APIs",
    wakaName: "Setall's name", picture: "Team picture", inviteLink: "Invite link", inviteLinkNote: "The link stops working right away. People who already joined stay.",
    externalChannels: "Allow in external channels",
    commentRequests: "Answer in file comments", commentRequestsNote: "Setall checks the comments of Google files you open and replies from your Google account.",
    channel: "Channel", inherit: "Inherit default", allowed: "Allowed", blocked: "Blocked", notListed: "Not listed",
    onlyListed: "From now on, only allowed people and admins can use Setall in Teams.",
  },
  zh: {
    publicReaders: "任何持有链接的人都能阅读和下载文档，包括实时数据和后续版本。已下载的副本无法收回。", teamReaders: "所有已登录的团队成员都可以阅读文档及其中的实时数据。",
    onlyMe: "仅自己",
    myDepartment: "我的部门",
    takeBack: "你将成为所有者，其他人失去访问权限，外部频道也将停用此账号。",
    teamGrant: "所有团队成员都能用你的登录身份读取数据、执行允许的操作。管理员可以管理此账号。",
    externalWarning: "外部频道使用此连接读取数据或执行允许的操作时，团队外的人可能看到结果。",
    version: "恢复到版本", current: "当前版本", publicDoc: "这份文档是公开的，任何有链接的人都会看到变化。",
    task: "自动任务", destination: "发送到", webChat: "网页聊天", creator: "创建人", name: "名称", status: "状态", on: "开启", off: "关闭",
    teamName: "团队名", replyLanguage: "回复语言", sameAsMessage: "跟消息一致", timeZone: "时区", notSet: "未设置",
    defaultModel: "默认模型", affected: "受影响的成员数（没有自选模型）", team: "团队", role: "角色", member: "成员", emails: "Setall 会发邮件给", sendsTo: "提交给",
    viewers: "谁能看到", clientViewers: "客户", clientScopePrefix: "仅限匹配其账号的行，字段：", creatorAndAdmins: "创建人、工作区管理员", wholeTeam: "团队所有人", anyoneWithLink: "任何有链接的人", now: "现在", after: "修改后", linkOff: "团队以外的人将无法再用链接打开。已下载的副本无法撤回。", personalAccount: "个人账号", teamAccount: "团队账号",
    reads: "读取", fields: "展示的字段", refresh: "刷新间隔",
    liveNote: "Setall 之后会持续读取，不再询问。查看的人只能看到这些字段，接触不到账号。", noLiveData: "页面将不再有实时数据。",
    coverOutOfOffice: "代答不在岗同事的问题",
    cloudBrowser: "在云端浏览器中使用网站",
    pluginSkills: "插件里的技能数", pluginOnNote: "团队可以重新使用这些技能。不会连接任何账号。",
    pluginFiles: "文件（+ 新增，~ 修改，− 删除）", pluginAddedSkills: "新增技能",
    pluginChangedSkills: "修改技能", pluginRemovedSkills: "移除技能",
    pluginRemovedServices: "移除的服务",
    pluginServices: "新增或变更的服务", pluginSignIn: "更新后需要单独登录这些服务。",
    pluginDetails: "在集成中查看", pluginScripts: "新增或修改的脚本",
    pluginOffNote: "团队将无法再加载这些技能。定时任务仍会运行，结果可能变化。",
    allowMemberCustomTools: "允许成员添加个人 MCP 服务器和 REST API",
    wakaName: "Setall 的名字", picture: "团队头像", inviteLink: "邀请链接", inviteLinkNote: "链接会立即失效，已经加入的成员不受影响。",
    externalChannels: "允许在外部频道使用",
    commentRequests: "在文件评论里回答", commentRequestsNote: "Setall 会查看你打开的 Google 文件的评论，并用你的 Google 账号回复。",
    channel: "频道", inherit: "继承默认模型", allowed: "允许使用", blocked: "禁止使用", notListed: "未列入名单",
    onlyListed: "保存后，只有允许名单里的人和管理员能在 Teams 里使用 Setall。",
  },
  "pt-BR": {
    publicReaders: "Qualquer pessoa com o link poderá ler e baixar o documento, inclusive dados ao vivo e versões futuras. Não é possível recuperar cópias.", teamReaders: "Todos os membros da equipe que entrarem na conta poderão ler o documento e os dados ao vivo.",
    onlyMe: "Só eu",
    myDepartment: "Meu departamento",
    takeBack: "Você assume a conta. Outras pessoas perdem acesso e o uso externo termina.",
    teamGrant: "Toda a equipe poderá ler dados e executar ações permitidas com seu login. Administradores poderão gerenciar a conta.",
    externalWarning: "Pessoas de fora podem ver resultados de leituras e ações permitidas desta conexão em canais externos.",
    version: "Restaurar a versão", current: "Versão atual", publicDoc: "Este documento é público. Qualquer pessoa com o link verá a mudança.",
    task: "Automação", destination: "Entrega em", webChat: "chat na web", creator: "Criada por", name: "Nome", status: "Status", on: "Ativado", off: "Desativado",
    teamName: "Nome da equipe", replyLanguage: "Idioma das respostas", sameAsMessage: "O mesmo da mensagem", timeZone: "Fuso horário", notSet: "Não definido",
    defaultModel: "Modelo padrão", affected: "Membros afetados (sem modelo próprio)", team: "Equipe", role: "Função", member: "Membro", emails: "A Setall envia um e-mail para", sendsTo: "Vai para",
    viewers: "Quem pode ver", clientViewers: "Clientes", clientScopePrefix: "apenas linhas da própria conta no campo ", creatorAndAdmins: "Quem criou, administradores do workspace", wholeTeam: "Todos da equipe", anyoneWithLink: "Qualquer pessoa com o link", now: "Agora", after: "Depois", linkOff: "O link deixa de funcionar para pessoas de fora da equipe. Não é possível recuperar cópias baixadas.", personalAccount: "conta pessoal", teamAccount: "conta da equipe",
    reads: "Lê", fields: "Campos exibidos", refresh: "Atualiza a cada",
    liveNote: "A Setall continuará lendo sem perguntar de novo. Quem abrir verá só estes campos, nunca a conta.", noLiveData: "A página ficará sem dados ao vivo.",
    coverOutOfOffice: "Cobrir colegas ausentes",
    cloudBrowser: "Usar sites em um navegador na nuvem",
    pluginSkills: "Habilidades deste plugin", pluginOnNote: "A equipe poderá usar essas habilidades de novo. Nenhuma conta será conectada.",
    pluginFiles: "Arquivos (+ novos, ~ alterados, − removidos)", pluginAddedSkills: "Habilidades adicionadas",
    pluginChangedSkills: "Habilidades alteradas", pluginRemovedSkills: "Habilidades removidas",
    pluginRemovedServices: "Serviços removidos",
    pluginServices: "Serviços novos ou alterados", pluginSignIn: "Após atualizar, faça login nesses serviços separadamente.",
    pluginDetails: "Ver em Integrações", pluginScripts: "Scripts novos ou alterados",
    pluginOffNote: "A equipe não poderá mais carregar essas habilidades. As tarefas agendadas continuarão, mas os resultados podem mudar.",
    allowMemberCustomTools: "Membros podem adicionar servidores MCP e APIs REST pessoais",
    wakaName: "Nome da Setall", picture: "Imagem da equipe", inviteLink: "Link de convite", inviteLinkNote: "O link deixa de funcionar imediatamente. Quem já entrou permanece na equipe.",
    externalChannels: "Permitir em canais externos",
    commentRequests: "Responder nos comentários dos arquivos", commentRequestsNote: "A Setall verifica os comentários dos arquivos do Google que você abre e responde pela sua conta do Google.",
    channel: "Canal", inherit: "Herdar padrão", allowed: "Permitido", blocked: "Bloqueado", notListed: "Fora das listas",
    onlyListed: "A partir de agora, só as pessoas permitidas e os administradores podem usar a Setall no Teams.",
  },
  de: {
    publicReaders: "Alle mit dem Link können das Dokument samt Live-Daten und künftigen Versionen lesen und herunterladen. Kopien lassen sich nicht zurückrufen.", teamReaders: "Alle angemeldeten Teammitglieder können das Dokument samt Live-Daten lesen.",
    onlyMe: "Nur ich",
    myDepartment: "Meine Abteilung",
    takeBack: "Das Konto gehört dann Ihnen. Andere verlieren den Zugriff und die externe Nutzung endet.",
    teamGrant: "Alle Teammitglieder können mit Ihrer Anmeldung Daten lesen und erlaubte Aktionen ausführen. Admins können das Konto verwalten.",
    externalWarning: "Externe können in externen Kanälen Ergebnisse von Datenabfragen und erlaubten Aktionen dieser Verbindung sehen.",
    version: "Version wiederherstellen", current: "Aktuelle Version", publicDoc: "Dieses Dokument ist öffentlich. Alle mit dem Link sehen die Änderung.",
    task: "Automatisierung", destination: "Zustellung an", webChat: "Web-Chat", creator: "Erstellt von", name: "Name", status: "Status", on: "Aktiviert", off: "Deaktiviert",
    teamName: "Teamname", replyLanguage: "Antwortsprache", sameAsMessage: "Wie die Nachricht", timeZone: "Zeitzone", notSet: "Nicht festgelegt",
    defaultModel: "Standardmodell", affected: "Betroffene Mitglieder (ohne eigenes Modell)", team: "Team", role: "Rolle", member: "Mitglied", emails: "Setall schreibt eine E-Mail an", sendsTo: "Geht an",
    viewers: "Sichtbar für", clientViewers: "Kunden", clientScopePrefix: "nur Zeilen des eigenen Kontos im Feld ", creatorAndAdmins: "Erstellende Person, Workspace-Admins", wholeTeam: "Alle im Team", anyoneWithLink: "Alle mit dem Link", now: "Jetzt", after: "Danach", linkOff: "Der Link funktioniert für Personen außerhalb des Teams nicht mehr. Heruntergeladene Kopien lassen sich nicht zurückrufen.", personalAccount: "persönliches Konto", teamAccount: "Teamkonto",
    reads: "Liest", fields: "Angezeigte Felder", refresh: "Aktualisiert alle",
    liveNote: "Setall liest weiter, ohne erneut zu fragen. Betrachter sehen nur diese Felder, nie das Konto.", noLiveData: "Die Seite enthält dann keine Live-Daten.",
    coverOutOfOffice: "Abwesende Teammitglieder vertreten",
    cloudBrowser: "Websites in einem Cloud-Browser nutzen",
    pluginSkills: "Skills in diesem Plugin", pluginOnNote: "Das Team kann diese Skills wieder nutzen. Es werden keine Konten verbunden.",
    pluginFiles: "Dateien (+ neu, ~ geändert, − entfernt)", pluginAddedSkills: "Neue Skills",
    pluginChangedSkills: "Geänderte Skills", pluginRemovedSkills: "Entfernte Skills",
    pluginRemovedServices: "Entfernte Dienste",
    pluginServices: "Neue oder geänderte Dienste", pluginSignIn: "Melde dich nach dem Update separat bei diesen Diensten an.",
    pluginDetails: "In Integrationen ansehen", pluginScripts: "Neue oder geänderte Skripte",
    pluginOffNote: "Das Team kann diese Skills nicht mehr laden. Geplante Aufgaben laufen weiter, können aber andere Ergebnisse liefern.",
    allowMemberCustomTools: "Mitglieder dürfen persönliche MCP-Server und REST-APIs hinzufügen",
    wakaName: "Name von Setall", picture: "Teambild", inviteLink: "Einladungslink", inviteLinkNote: "Der Link funktioniert sofort nicht mehr. Wer bereits beigetreten ist, bleibt im Team.",
    externalChannels: "In externen Kanälen erlauben",
    commentRequests: "In Dateikommentaren antworten", commentRequestsNote: "Setall prüft die Kommentare der Google-Dateien, die Sie öffnen, und antwortet über Ihr Google-Konto.",
    channel: "Kanal", inherit: "Standard übernehmen", allowed: "Erlaubt", blocked: "Gesperrt", notListed: "Nicht gelistet",
    onlyListed: "Ab jetzt können nur noch erlaubte Personen und Admins Setall in Teams nutzen.",
  },
} satisfies Record<Locale, Record<string, string>>;

/** One card for every settings change: a fixed heading, then the exact values. Text is never shortened. */
export const settingsTitle = (heading: Heading | "team", locale: Locale) =>
  heading === "team" ? WORKSPACE_APPROVAL_COPY[locale].question : SETTINGS_APPROVAL_HEADINGS[locale][heading];

function promptText(heading: Heading | "team", lines: Line[], locale: Locale, channel: string) {
  const render = (value: string) => cardText(value, channel);
  const title = settingsTitle(heading, locale);
  return [title, ...lines.map(line => {
    if (typeof line === "string") return line;
    if (line.item !== undefined) return `• ${render(line.item)}`;
    const value = line.from === undefined ? render(line.to ?? "") : `${render(line.from)} → ${render(line.to ?? "")}`;
    return line.label ? `${line.label} · ${value}` : value;
  })].join("\n");
}

export function settingsPrompt(...args: Parameters<typeof promptText>) {
  return reviewPrompt(promptText(...args), args[3]);
}

/** The longest version of a card that the channel can show. `lines` cuts each of its long texts to `max` characters and says what it left out. */
export function fitSettingsLines(heading: Heading, locale: Locale, channel: string, lines: (max: number) => Line[]) {
  const fits = (max: number) => promptText(heading, lines(max), locale, channel).length <= reviewLimit(channel);
  if (fits(Infinity)) return lines(Infinity);
  let [short, long] = [0, reviewLimit(channel)];
  while (long - short > 1) {
    const middle = (short + long) >> 1;
    if (fits(middle)) short = middle; else long = middle;
  }
  return lines(short);
}
