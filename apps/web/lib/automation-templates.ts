import type { Locale } from "./locale";

export const automationCategories = ["team-ops", "sales-growth", "engineering", "personal"] as const;
export const automationTools = {
  slack: "Slack", gmail: "Gmail", linear: "Linear", github: "GitHub", google_calendar: "Google Calendar", hubspot: "HubSpot",
} as const;
export type AutomationTool = keyof typeof automationTools;
type Category = typeof automationCategories[number];
type Scope = "team" | "personal";

function copy(title: string, summary: string, description: string, first: string, second: string) {
  return { title, summary, description, whatItDoes: [first, second] };
}

const cadence = {
  morning: { en: "Weekdays at 9:00 AM", zh: "工作日 9:00", "pt-BR": "Dias úteis às 9h", de: "Montag bis Freitag um 9 Uhr" },
  early: { en: "Weekdays at 8:00 AM", zh: "工作日 8:00", "pt-BR": "Dias úteis às 8h", de: "Montag bis Freitag um 8 Uhr" },
  monday: { en: "Mondays at 9:00 AM", zh: "每周一 9:00", "pt-BR": "Segundas às 9h", de: "Montags um 9 Uhr" },
  friday: { en: "Fridays at 4:00 PM", zh: "每周五 16:00", "pt-BR": "Sextas às 16h", de: "Freitags um 16 Uhr" },
  evening: { en: "Weekdays at 5:00 PM", zh: "工作日 17:00", "pt-BR": "Dias úteis às 17h", de: "Montag bis Freitag um 17 Uhr" },
};

type Definition = {
  id: string;
  category: Category;
  scope: Scope;
  recommendedTools: AutomationTool[];
  cadence: keyof typeof cadence;
  copy: Record<Locale, ReturnType<typeof copy>>;
};

const catalog: Definition[] = [
  {
    id: "daily-channel-digest", category: "team-ops", scope: "team", recommendedTools: ["slack"], cadence: "morning",
    copy: {
      en: copy("Daily Slack channel digest", "Start standup with decisions, blockers and owners.", "Catch up on the channels your team follows before the morning meeting.",
        "Group updates since the last standup by project.", "Link to unanswered questions and name who can unblock them."),
      zh: copy("Slack 频道晨报", "站会前看清决定、阻碍和负责人。", "每天早上汇总团队关注频道里的最新进展。",
        "按项目整理上次站会以来的更新。", "附上待回复问题的链接，列出能协助解决的人。"),
      "pt-BR": copy("Resumo diário do Slack", "Comece a reunião com decisões, pendências e responsáveis.", "Veja o que mudou nos canais da equipe antes da reunião da manhã.",
        "Agrupe as novidades desde a última reunião por projeto.", "Inclua links para perguntas em aberto e indique quem pode ajudar."),
      de: copy("Täglicher Slack-Überblick", "Entscheidungen, Hindernisse und Zuständigkeiten fürs Teammeeting.", "Erfahre vor dem Morgenmeeting, was in den ausgewählten Kanälen passiert ist.",
        "Ordne Neuigkeiten seit dem letzten Meeting nach Projekt.", "Verlinke offene Fragen und nenne mögliche Ansprechpersonen."),
    },
  },
  {
    id: "morning-inbox-triage", category: "personal", scope: "personal", recommendedTools: ["gmail"], cadence: "early",
    copy: {
      en: copy("Morning inbox triage", "See which emails need a reply today and which can wait.", "Review unread Gmail threads in the labels you choose, without changing your inbox.",
        "Rank requests by urgency and deadline.", "Suggest a next step and link to each original thread."),
      zh: copy("早间收件箱整理", "区分今天要回复和可以稍后处理的邮件。", "按你选的 Gmail 标签查看未读邮件，保持收件箱原样。",
        "按紧急程度和截止时间排序。", "给出下一步建议并附上原邮件链接。"),
      "pt-BR": copy("Triagem matinal de e-mails", "Veja quais mensagens precisam de resposta hoje e quais podem esperar.", "Revise as conversas não lidas nos marcadores do Gmail que escolher, sem alterar a caixa de entrada.",
        "Ordene os pedidos por urgência e prazo.", "Sugira o próximo passo e inclua o link de cada conversa."),
      de: copy("Morgendlicher Posteingang", "Welche E-Mails brauchen heute eine Antwort, welche können warten?", "Prüfe ungelesene Gmail-Nachrichten mit ausgewählten Labels, ohne den Posteingang zu verändern.",
        "Sortiere Anfragen nach Dringlichkeit und Frist.", "Empfiehl den nächsten Schritt und verlinke die Nachricht."),
    },
  },
  {
    id: "weekly-shipping-summary", category: "engineering", scope: "team", recommendedTools: ["linear", "github"], cadence: "friday",
    copy: {
      en: copy("Weekly shipping summary", "Match completed Linear issues to merged GitHub changes.", "Give stakeholders a short release recap for the projects and repositories you select.",
        "Group customer-facing changes by product area.", "Flag merged work still awaiting release and link the evidence."),
      zh: copy("每周交付汇总", "把已完成的 Linear 事项与 GitHub 合并记录对应起来。", "按指定项目和代码库整理一份简短的发布周报。",
        "按产品模块归纳用户能感受到的变化。", "标记已合并但待发布的工作，附上依据。"),
      "pt-BR": copy("Entregas da semana", "Relacione tarefas concluídas no Linear a mudanças integradas no GitHub.", "Prepare um resumo das entregas nos projetos e repositórios escolhidos.",
        "Agrupe mudanças que afetam clientes por área do produto.", "Sinalize o que ainda aguarda lançamento e inclua links."),
      de: copy("Wöchentlicher Releasebericht", "Ordne erledigten Linear-Aufgaben die Änderungen auf GitHub zu.", "Fasse die Auslieferungen ausgewählter Projekte und Repositories für die Beteiligten zusammen.",
        "Gruppiere Änderungen für Kunden nach Produktbereich.", "Kennzeichne integrierte, noch unveröffentlichte Arbeit mit Belegen."),
    },
  },
  {
    id: "daily-meeting-prep", category: "personal", scope: "personal", recommendedTools: ["google_calendar"], cadence: "early",
    copy: {
      en: copy("Daily meeting prep", "Get today’s calendar, conflicts and a prep list.", "Plan the day around meetings on your chosen calendars and the agendas attached to them.",
        "List start times, attendees and overlapping events.", "Pull reading links and open decisions from the invitations."),
      zh: copy("每日会议准备", "查看今天的日程、冲突和会前准备清单。", "根据所选日历和会议议程安排今天的工作。",
        "列出开始时间、参会人和时间冲突。", "从邀请中提取预读材料和待定事项。"),
      "pt-BR": copy("Preparação diária para reuniões", "Veja a agenda de hoje, conflitos e o que preparar.", "Organize o dia com base nos calendários escolhidos e nas pautas dos convites.",
        "Liste horários, participantes e eventos simultâneos.", "Separe leituras e decisões pendentes dos convites."),
      de: copy("Tägliche Meetingvorbereitung", "Termine, Überschneidungen und Vorbereitung für heute.", "Plane den Tag anhand der ausgewählten Kalender und Tagesordnungen.",
        "Liste Uhrzeiten, Teilnehmende und Terminüberschneidungen auf.", "Sammle Lesetipps und offene Entscheidungen aus den Einladungen."),
    },
  },
  {
    id: "weekly-market-watch", category: "sales-growth", scope: "team", recommendedTools: [], cadence: "monday",
    copy: {
      en: copy("Weekly competitor and market watch", "Track pricing, launches and new market signals.", "Research public pages and industry news for the companies and markets you follow.",
        "Compare current offers with last week’s findings.", "Cite dated sources and suggest one change worth investigating."),
      zh: copy("每周竞品与市场观察", "关注价格、新品和市场动向。", "检索指定公司和市场的公开网页与行业新闻。",
        "把当前报价与上周的发现对比。", "注明来源和日期，选出一项值得跟进的变化。"),
      "pt-BR": copy("Concorrência e mercado na semana", "Acompanhe preços, lançamentos e sinais do mercado.", "Pesquise páginas públicas e notícias das empresas e dos setores escolhidos.",
        "Compare as ofertas com as da semana anterior.", "Cite fontes com datas e sugira uma mudança para investigar."),
      de: copy("Wöchentlicher Marktvergleich", "Beobachte Preise, neue Angebote und Markttrends.", "Recherchiere öffentlich zugängliche Seiten und Branchennachrichten zu ausgewählten Unternehmen.",
        "Vergleiche die Angebote mit den Ergebnissen der Vorwoche.", "Nenne Quellen mit Datum und eine Änderung, die einen Blick lohnt."),
    },
  },
  {
    id: "weekly-creative-pulse", category: "sales-growth", scope: "team", recommendedTools: [], cadence: "monday",
    copy: {
      en: copy("Weekly social and ad review", "Find fresh campaign ideas in public posts and ads.", "Study recent examples from your industry for the audiences and formats you name.",
        "Compare opening lines, offers and calls to action with links.", "Propose two creative tests without guessing campaign performance."),
      zh: copy("每周社媒与广告创意观察", "从公开帖文和广告里找新灵感。", "按指定受众和形式研究行业近期案例。",
        "对比开头、卖点和行动引导，附上链接。", "提出两个可测试的创意，不猜测投放效果。"),
      "pt-BR": copy("Redes sociais e anúncios da semana", "Descubra ideias em publicações e anúncios públicos.", "Analise exemplos recentes do setor para os públicos e formatos escolhidos.",
        "Compare aberturas, ofertas e chamadas para ação com links.", "Proponha dois testes sem presumir o desempenho das campanhas."),
      de: copy("Social Media und Anzeigen der Woche", "Finde Ideen in öffentlichen Beiträgen und Anzeigen.", "Untersuche aktuelle Beispiele aus deiner Branche für die gewählten Zielgruppen und Formate.",
        "Vergleiche Einstiege, Angebote und Handlungsaufrufe mit Links.", "Schlage zwei Tests vor, ohne Kampagnenergebnisse zu unterstellen."),
    },
  },
  {
    id: "pipeline-risk-check", category: "sales-growth", scope: "team", recommendedTools: ["hubspot"], cadence: "monday",
    copy: {
      en: copy("CRM pipeline risk check", "Catch stalled deals and slipping close dates in HubSpot.", "Review open deals in selected pipelines using the inactivity limits your sales team sets.",
        "Flag overdue follow-ups and deals without a next step.", "List owner, deal value and a suggested action for each risk."),
      zh: copy("CRM 商机风险检查", "找出 HubSpot 中停滞或延期的商机。", "按销售团队设定的未跟进天数，检查指定销售管道里的商机。",
        "标出跟进逾期或缺少下一步的商机。", "列出负责人、金额和建议行动。"),
      "pt-BR": copy("Riscos no funil de vendas", "Identifique negócios parados ou atrasados no HubSpot.", "Revise os negócios abertos nos funis escolhidos conforme o limite de inatividade da equipe.",
        "Destaque contatos atrasados e negócios sem próximo passo.", "Liste responsável, valor e ação sugerida para cada risco."),
      de: copy("Risiken in der Vertriebspipeline", "Erkenne stockende Abschlüsse und verschobene Termine in HubSpot.", "Prüfe offene Angebote in ausgewählten Pipelines nach der Inaktivitätsgrenze des Teams.",
        "Markiere überfällige Rückfragen und fehlende nächste Schritte.", "Nenne Zuständigkeit, Wert und eine Empfehlung pro Risiko."),
    },
  },
  {
    id: "customer-feedback-digest", category: "team-ops", scope: "team", recommendedTools: ["slack", "linear"], cadence: "friday",
    copy: {
      en: copy("Customer feedback and support digest", "Turn repeat support questions into product priorities.", "Compare customer reports in Slack with open Linear issues from the past week.",
        "Group similar requests and count distinct reports.", "Link known issues and flag urgent reports with no owner."),
      zh: copy("客户反馈与支持周报", "从反复出现的客服问题中找出产品优先项。", "对照过去一周 Slack 上的客户反馈和 Linear 待办。",
        "合并相似需求，统计独立反馈数。", "关联已知问题，标记无人负责的紧急反馈。"),
      "pt-BR": copy("Resumo de feedback e suporte", "Transforme dúvidas recorrentes em prioridades de produto.", "Compare relatos de clientes no Slack com pendências do Linear na última semana.",
        "Agrupe pedidos semelhantes e conte relatos distintos.", "Vincule problemas conhecidos e sinalize urgências sem responsável."),
      de: copy("Kundenfeedback und Support", "Leite aus wiederkehrenden Fragen Produktprioritäten ab.", "Vergleiche Kundenmeldungen in Slack mit offenen Linear-Aufgaben der letzten Woche.",
        "Bündle ähnliche Wünsche und zähle einzelne Meldungen.", "Verlinke bekannte Probleme und markiere dringende Fälle ohne Zuständigkeit."),
    },
  },
  {
    id: "weekly-credit-check", category: "team-ops", scope: "team", recommendedTools: [], cadence: "friday",
    copy: {
      en: copy("Weekly credits and activity check", "Review team usage against your weekly budget.", "Use a shared usage report or figures the team supplies to track changes in spending.",
        "Compare credits used and activity with the previous week.", "Flag missing figures and highlight any budget overrun."),
      zh: copy("每周额度与用量检查", "对照每周预算检查团队用量。", "根据共享用量报告或团队提供的数字跟踪消耗变化。",
        "与上周的额度消耗和活跃情况对比。", "指出缺少的数据和超出预算的部分。"),
      "pt-BR": copy("Créditos e atividade da semana", "Compare o uso da equipe com o orçamento semanal.", "Use um relatório compartilhado ou números fornecidos pela equipe para acompanhar gastos.",
        "Compare o consumo de créditos e a atividade com a semana anterior.", "Aponte dados ausentes e gastos acima do orçamento."),
      de: copy("Wöchentlicher Guthabencheck", "Vergleiche die Teamnutzung mit dem Wochenbudget.", "Verfolge die Ausgaben anhand eines geteilten Berichts oder bereitgestellter Zahlen.",
        "Vergleiche Verbrauch und Aktivität mit der Vorwoche.", "Weise auf fehlende Zahlen und Budgetüberschreitungen hin."),
    },
  },
  {
    id: "weekly-goals-wrap-up", category: "personal", scope: "personal", recommendedTools: [], cadence: "friday",
    copy: {
      en: copy("Weekly goals and wrap-up", "Close the week with wins, loose ends and a plan.", "Review the goals and progress notes you share with Setall.",
        "Match outcomes to your goals and flag unfinished work.", "Choose three priorities for next week with a first step for each."),
      zh: copy("个人目标与每周复盘", "回顾成果和未完事项，安排下周计划。", "对照你分享给 Setall 的目标和进展笔记进行复盘。",
        "按目标梳理成果并标记未完工作。", "选出下周三项重点，各列一个起步动作。"),
      "pt-BR": copy("Metas e balanço da semana", "Feche a semana com conquistas, pendências e um plano.", "Revise as metas e notas de progresso que você compartilha com o Setall.",
        "Relacione resultados às metas e destaque pendências.", "Escolha três prioridades para a próxima semana e como começar cada uma."),
      de: copy("Wochenziele und Rückblick", "Schließe die Woche mit Erfolgen, offenen Punkten und einem Plan ab.", "Gehe die Ziele und Fortschrittsnotizen durch, die du mit Setall teilst.",
        "Ordne Ergebnisse deinen Zielen zu und markiere offene Punkte.", "Wähle drei Prioritäten für nächste Woche mit je einem ersten Schritt."),
    },
  },
  {
    id: "overdue-task-nudge", category: "engineering", scope: "team", recommendedTools: ["linear"], cadence: "morning",
    copy: {
      en: copy("Overdue tasks and blockers", "Bring stuck Linear work to the team’s attention.", "Check active projects for overdue issues and blocked dependencies before standup.",
        "Group stalled issues by owner and days overdue.", "Draft a short nudge with links and the decision each issue needs."),
      zh: copy("逾期任务与阻碍提醒", "提醒团队关注 Linear 中卡住的工作。", "站会前检查进行中项目的逾期事项和受阻依赖。",
        "按负责人和逾期天数整理事项。", "拟一条简短提醒，带上链接和待决定的问题。"),
      "pt-BR": copy("Tarefas atrasadas e bloqueios", "Avise a equipe sobre pendências no Linear.", "Verifique prazos vencidos e dependências bloqueadas nos projetos ativos antes da reunião.",
        "Agrupe pendências por responsável e dias de atraso.", "Prepare um lembrete curto com links e decisões necessárias."),
      de: copy("Überfällige Aufgaben und Blockaden", "Mache das Team auf festgefahrene Linear-Aufgaben aufmerksam.", "Prüfe aktive Projekte vor dem Meeting auf Fristüberschreitungen und blockierte Abhängigkeiten.",
        "Gruppiere Aufgaben nach Verantwortlichen und Tagen im Verzug.", "Entwirf eine kurze Erinnerung mit Links und offenen Entscheidungen."),
    },
  },
  {
    id: "meeting-follow-ups", category: "personal", scope: "personal", recommendedTools: ["gmail", "google_calendar"], cadence: "evening",
    copy: {
      en: copy("Post-meeting follow-ups", "Keep track of promises made in today’s meetings.", "Compare calendar invitations with related Gmail threads and the notes you provide.",
        "Identify open commitments, owners and due dates.", "Draft follow-up messages for your review without sending them."),
      zh: copy("会后跟进清单", "追踪今天会议里答应的事。", "对照日历邀请、相关 Gmail 邮件和你提供的笔记。",
        "提取待办、负责人和截止日期。", "拟好跟进消息供你审阅，保留草稿不发送。"),
      "pt-BR": copy("Acompanhamento de reuniões", "Acompanhe compromissos assumidos nas reuniões de hoje.", "Cruze convites da agenda com conversas do Gmail e suas notas.",
        "Identifique pendências, responsáveis e prazos.", "Prepare mensagens de acompanhamento para revisão, sem enviá-las."),
      de: copy("Nachbereitung von Meetings", "Behalte Zusagen aus den heutigen Terminen im Blick.", "Vergleiche Kalendereinladungen mit passenden Gmail-Nachrichten und deinen Notizen.",
        "Sammle offene Zusagen, Zuständigkeiten und Fristen.", "Entwirf Nachrichten zur Prüfung, ohne sie zu versenden."),
    },
  },
];

export function localizeAutomationTemplate(template: Definition, locale: Locale) {
  const { id, scope, category, recommendedTools } = template;
  const content = template.copy[locale];
  const suggestedCadence = cadence[template.cadence][locale];
  const goal = [content.title, content.description, ...content.whatItDoes].join("\n");
  const visibility = scope === "team" ? "org" : "personal";
  const setupPrompt = {
    en: `Help me set up this ${scope} automation.\n${goal}\nFirst ask which accessible sources to use, when to run it (${suggestedCadence}, confirm time zone), and where to deliver it. If a source or destination is unavailable, ask for an alternative. Wait for my answers, then create it with schedule_task and visibility "${visibility}". If an approval card appears, I’ll answer it.`,
    zh: `帮我设置这项${scope === "team" ? "团队" : "个人"}任务。\n${goal}\n请先问我用哪些可访问的数据源、何时执行（建议${suggestedCadence}，确认时区）以及结果发到哪里。如果来源或发送位置不可用，请让我另选。等我回答后，再用 schedule_task 创建（visibility 为 "${visibility}"）。如果出现审批卡片，我会处理。`,
    "pt-BR": `Ajude a configurar esta automação ${scope === "team" ? "da equipe" : "pessoal"}.\n${goal}\nPrimeiro pergunte quais fontes acessíveis usar, quando executar (${suggestedCadence}, confirme o fuso horário) e onde entregar. Se uma fonte ou destino estiver indisponível, peça outra opção. Aguarde minhas respostas e crie a automação com schedule_task e visibility "${visibility}". Se aparecer um pedido de aprovação, eu respondo.`,
    de: `Hilf mir, diese ${scope === "team" ? "Team-Automatisierung" : "persönliche Automatisierung"} einzurichten.\n${goal}\nFrage zuerst nach zugänglichen Quellen, Zeitpunkt (${suggestedCadence}, Zeitzone klären) und Ziel der Zustellung. Falls eine Quelle oder ein Ziel fehlt, frage nach einer Alternative. Warte auf meine Antworten und lege sie dann mit schedule_task und visibility "${visibility}" an. Falls eine Freigabe nötig ist, beantworte ich sie.`,
  }[locale];
  return { id, scope, category, recommendedTools, suggestedCadence, ...content, setupPrompt };
}

export type AutomationTemplate = ReturnType<typeof localizeAutomationTemplate>;
export type MemberTemplate = AutomationTemplate & { installed: boolean; installedAt: string | null; missingTools: AutomationTool[] };

export function listAutomationTemplates(locale: Locale = "en") {
  return catalog.map(item => localizeAutomationTemplate(item, locale));
}

export function getAutomationTemplate(id: string) {
  return catalog.find(entry => entry.id === id);
}

export function filterAutomationTemplates<T extends AutomationTemplate>(items: T[], query: string, category: Category | "all" = "all") {
  const search = query.trim().toLowerCase();
  return items.filter(item => (category === "all" || item.category === category) &&
    [item.title, item.summary, item.description, ...item.recommendedTools.map(tool => automationTools[tool])]
      .some(text => text.toLowerCase().includes(search)));
}
