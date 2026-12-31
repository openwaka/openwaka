import type { InfoDocument } from "@/components/landing/legal-content";
import type { Locale } from "@/lib/locale";

/**
 * The `/security` page. Every statement comes from the product manual (knowledge/manual: data-and-privacy,
 * connected-accounts, approvals, who-can-use-waka) or the Privacy Policy; change them together.
 */
export const SECURITY: Record<Locale, InfoDocument> = {
  en: {
    kicker: "Security",
    title: "Security & trust",
    subtitle:
      "Learn who can see your conversations, which accounts Setall can use and when it needs your approval.",
    tocTitle: "On this page",
    sections: [
      {
        id: "private-and-team",
        heading: "Private and shared spaces",
        paragraphs: [
          "Each team has its own workspace. Within it, every member has a private space. Team admins can’t read your private chats, files or personal memory, or use your private connections.",
        ],
        bullets: [
          "Your private conversations, files, personal accounts, memories and personal tasks belong to you. By default, teammates share context in Slack channel and group DM threads. Only the requester can approve an action.",
          "Everyone in a Slack channel can read messages and replies in that channel, including Setall’s. For a private request, send Setall a direct message.",
          "Members share the team’s files, skills, connected accounts, memory and automations.",
          "Personal memory is used only in your one-to-one chats. In Slack channels Setall uses team and channel memory, never anyone's personal memory.",
          "A Doc published with Setall is visible to team members only, until its creator or an admin makes it public.",
        ],
      },
      {
        id: "connected-accounts",
        heading: "Connected accounts",
        paragraphs: [
          "Setall can access your store, email and other services through accounts you connect in Integrations. The permissions on each account determine what Setall can do.",
        ],
        bullets: [
          "Any member can add a personal account. Only that member can see and use it, unless they share it with specific teammates, their department or the whole team.",
          "Everyone on the team can use a team account. Admins and the member who added it manage it. Only its owner manages an account shared with specific teammates.",
          "Scheduled team automations use only team accounts, never a personal account, even a shared one.",
          "If the kind of account you requested is unavailable, Setall asks before switching between a personal and a team account.",
          "Do not send passwords in chat. Accounts are connected on the Integrations page, and Setall does not save passwords to memory.",
        ],
      },
      {
        id: "approvals",
        heading: "When Setall needs approval",
        paragraphs: [
          "Setall waits for approval before taking certain actions. If you decline, the action stops. These rules apply regardless of how a request is phrased.",
        ],
        bullets: [
          "When you clearly ask for it, Setall messages a colleague or makes a change that can be undone without a separate approval. It asks first when an action reaches people outside your company, publishes or shares something, moves money or can’t be undone, and whenever it isn’t sure. Custom MCP tools marked as destructive always ask.",
          "Whoever manages an account can set each of its tools to Auto, Ask or Off. In your own chats, Auto only checks that you asked for the action.",
          "Setall saves an automation that reports to the internal chat where you ask for it without a separate approval. It asks first when results go elsewhere, when runs may take actions or have their own data budget, and when a one-off is more than a week away. Permanently cancelling an automation also requires approval.",
          "By default, Setall asks before paid lookups exceed US$0.30 per request. If you’ve approved a budget, the remaining amount determines when Setall asks again.",
          "Only the requester can approve an action. That approval applies to that action alone.",
          "If an automation reaches a step that needs approval, Setall blocks that step.",
        ],
      },
      {
        id: "who-can-use-waka",
        heading: "Who can use Setall",
        paragraphs: [
          "Setall checks the sender and their team before handling a request. A request can only run on behalf of a team member.",
        ],
        bullets: [
          "To use WhatsApp or Telegram, link your account in Chat apps. Setall only responds in private chats on these apps.",
          "Full members of a connected Slack workspace can use Setall. Guests need a verified Slack email that matches an existing team member’s account.",
          "People from another Slack workspace, including in Slack Connect channels, cannot start a request. In a channel shared with another organization, Setall uses only that channel's memory.",
        ],
      },
      {
        id: "your-data",
        heading: "Your data",
        paragraphs: [
          "The hosted service at setall.com is covered by the Privacy Policy, which explains what is stored, how long it is kept and how to request account or team deletion. If your organization runs its own installation, its administrator is responsible for your data.",
          "You can remove a memory, delete Docs you created, disconnect personal accounts, unlink WhatsApp or Telegram, or leave a team. Admins can delete the entire team. Unlinking WhatsApp deletes the chat history stored by Setall. Disconnecting Slack removes the stored authorization.",
        ],
      },
    ],
    relatedTitle: "Related pages",
    related: [
      { href: "/privacy", label: "Privacy Policy" },
      { href: "/terms", label: "Terms of Service" },
      { href: "/support", label: "Help & Support" },
    ],
  },
  zh: {
    kicker: "安全",
    title: "安全与信任",
    subtitle: "谁能看到你的聊天记录？Setall 可以使用哪些账号？哪些操作必须由你确认？",
    tocTitle: "本页目录",
    sections: [
      {
        id: "private-and-team",
        heading: "个人空间和团队空间",
        paragraphs: [
          "不同团队的工作区彼此独立。每位成员都有自己的个人空间。即使是团队管理员，也无法在 Setall 里查看你的私聊记录、私人文件或个人记忆，更不能使用你的个人账号。",
        ],
        bullets: [
          "你的私聊、私人文件、个人账号、个人记忆和个人自动任务都归你管理。默认情况下，同事在 Slack 频道和群聊的同一话题里共享上下文。只有发起人能批准操作。",
          "Slack 频道里的所有人都能看到你发在频道里的消息和 Setall 的回复，包括话题下的跟帖。涉及私人信息时，请私信 Setall。",
          "团队成员可以共用团队文件、技能、账号、记忆和自动任务。",
          "只有在私聊时，Setall 才会使用你的个人记忆。在 Slack 频道里，Setall 只会参考团队和频道的记忆。",
          "用 Setall 发布的在线文档默认仅团队成员可见。创建者或管理员可以将文档设为公开。",
        ],
      },
      {
        id: "connected-accounts",
        heading: "已连接的账号",
        paragraphs: ["Setall 通过你在「集成」中连接的账号访问店铺、邮箱等服务。Setall 只能在这些账号的权限范围内操作。"],
        bullets: [
          "每位成员都可以连接个人账号。除非本人共享给指定同事、所在部门或整个团队，否则只有本人能查看和使用。",
          "团队账号供所有成员使用，由管理员和添加它的成员管理。共享给指定同事的账号仍由本人管理。",
          "按时间运行的团队自动任务只能使用团队账号，不会使用个人账号，包括已共享给同事的账号。",
          "如果指定类型的账号不可用，Setall 会先征求你的同意，再切换到其他类型的账号。",
          "请在「集成」里连接账号，不要在聊天中发送密码。Setall 不会把密码存入记忆。",
        ],
      },
      {
        id: "approvals",
        heading: "哪些操作需要审批？",
        paragraphs: ["遇到需要审批的操作，Setall 会等你确认。你拒绝后，操作就不会执行。聊天指令无法跳过这些规则。"],
        bullets: [
          "你明确要求时，给同事发消息或做可以撤销的改动，不需要单独审批。会传到公司外、公开发布、共享、涉及付款或无法撤销的操作，以及 Setall 拿不准的时候，都会先请你批准。标为有破坏性的自定义 MCP 工具始终需要审批。",
          "管理账号的人可以把每个工具设为自动、询问或关闭。在你自己的对话里，设为自动的工具只检查是不是你要求的。",
          "在内部对话里创建自动任务，结果也发回这里时，不需要单独审批。如果结果要发到别处、任务会执行操作或有单独的数据预算，或者单次任务在一周以后，Setall 会先请你批准。永久取消自动任务也需要审批。",
          "默认情况下，一次请求的付费数据查询合计超过 0.30 美元，就需要审批。已批准预算的，按剩余预算判断。",
          "只有发起请求的人能批准操作。每次批准仅对当前操作有效。",
          "自动任务运行时，如果某一步需要审批，Setall 会阻止这一步。",
        ],
      },
      {
        id: "who-can-use-waka",
        heading: "谁能使用 Setall？",
        paragraphs: ["Setall 会先核对发件人的身份和所属团队。只有确认对方是团队成员后，Setall 才会处理请求。"],
        bullets: [
          "使用 WhatsApp 或 Telegram 前，请先在「聊天应用」里关联个人账号。这两个应用只支持私聊。",
          "Slack 工作区接入后，正式成员即可使用。访客只有在已验证的 Slack 邮箱与现有团队成员的邮箱匹配时才能使用。",
          "其他 Slack 工作区的用户无法发起请求，Slack Connect 频道也不例外。在与其他组织共享的频道里，Setall 只使用该频道的记忆。",
        ],
      },
      {
        id: "your-data",
        heading: "你的数据",
        paragraphs: [
          "使用 setall.com 托管服务时，你可以在《隐私政策》中查看我们保存哪些数据、保存多久，以及如何申请删除账号或团队。如果团队自行部署 Setall，数据由你们的部署管理员负责管理。",
          "你可以删除个人记忆和自己创建的在线文档，断开个人账号，取消关联 WhatsApp 或 Telegram，或退出团队。管理员还可以删除整个团队。取消关联 WhatsApp 会删除 Setall 保存的 WhatsApp 聊天记录。断开 Slack 会删除已保存的授权信息。",
        ],
      },
    ],
    relatedTitle: "相关页面",
    related: [
      { href: "/privacy", label: "隐私政策" },
      { href: "/terms", label: "服务条款" },
      { href: "/support", label: "帮助与支持" },
    ],
  },
  "pt-BR": {
    kicker: "Segurança",
    title: "Segurança e confiança",
    subtitle:
      "Saiba quem pode ver suas conversas, quais contas a Setall pode acessar e quando ela precisa da sua autorização.",
    tocTitle: "Nesta página",
    sections: [
      {
        id: "private-and-team",
        heading: "Espaço pessoal e espaço da equipe",
        paragraphs: [
          "Cada equipe tem um espaço próprio e cada pessoa tem uma área privada. Nem os administradores da equipe podem ler suas conversas privadas, abrir seus arquivos pessoais, consultar sua memória pessoal ou usar suas contas particulares.",
        ],
        bullets: [
          "Suas conversas privadas, arquivos, contas pessoais, memórias e tarefas pessoais pertencem a você. Por padrão, colegas compartilham o contexto das threads em canais e DMs em grupo do Slack. Só quem fez o pedido pode aprovar uma ação.",
          "As mensagens que você envia em um canal do Slack e as respostas da Setall ficam visíveis para todos no canal. Para tratar de um assunto privado, mande uma mensagem direta.",
          "A equipe compartilha arquivos, habilidades, contas conectadas, memória e automações de uso coletivo.",
          "A memória pessoal só é usada nas suas conversas individuais. Em canais do Slack, a Setall usa a memória da equipe e do canal, nunca a memória pessoal de alguém.",
          "Os documentos publicados na Setall ficam visíveis apenas para a equipe. Quem criou o documento ou um administrador pode torná-lo público.",
        ],
      },
      {
        id: "connected-accounts",
        heading: "Contas conectadas",
        paragraphs: [
          "A Setall acessa a loja, o e-mail e outros serviços pelas contas vinculadas em Integrações. As permissões de cada conta determinam o que a Setall pode fazer.",
        ],
        bullets: [
          "Qualquer membro pode conectar uma conta pessoal. Só essa pessoa pode ver e usar a conta, a menos que a compartilhe com colegas específicos, com o próprio departamento ou com toda a equipe.",
          "Todos os membros podem usar as contas da equipe. Os administradores e quem adicionou cada conta a gerenciam. Uma conta compartilhada com colegas específicos continua sendo gerenciada só pela pessoa que a conectou.",
          "As automações agendadas da equipe usam apenas contas da equipe, nunca uma conta pessoal, mesmo que compartilhada.",
          "Se o tipo de conta solicitado não estiver disponível, a Setall pede sua autorização antes de trocar uma conta pessoal por uma da equipe ou vice-versa.",
          "Não envie senhas no chat. As contas são conectadas na página Integrações, e a Setall não guarda senhas na memória.",
        ],
      },
      {
        id: "approvals",
        heading: "Quando a Setall pede autorização",
        paragraphs: [
          "Algumas ações só começam com sua aprovação. Se você recusar, a Setall não executa a ação. Essas regras valem independentemente de como o pedido foi escrito.",
        ],
        bullets: [
          "Quando você pede com clareza, a Setall escreve a um colega ou faz uma mudança que pode ser desfeita sem aprovação separada. Ela pede autorização quando a ação chega a pessoas de fora da empresa, publica ou compartilha algo, movimenta dinheiro ou não pode ser desfeita, e sempre que tiver dúvida. Ferramentas MCP personalizadas marcadas como destrutivas sempre pedem autorização.",
          "Quem gerencia uma conta pode deixar cada ferramenta em Auto, Perguntar ou Desativar. Nas suas próprias conversas, Auto só confere se você pediu a ação.",
          "Uma automação que envia o resultado para a conversa interna em que foi pedida é salva sem aprovação separada. A Setall pede autorização quando o resultado vai para outro lugar, quando a automação pode executar ações ou tem orçamento de dados próprio e quando uma tarefa única está a mais de uma semana. Cancelar uma automação em definitivo também exige aprovação.",
          "Por padrão, a Setall pede autorização para consultas pagas acima de US$ 0,30 por pedido. Se você já aprovou um orçamento, vale o saldo restante.",
          "Só quem fez o pedido pode autorizar a ação. A aprovação vale apenas para aquela ação.",
          "Se uma etapa de uma automação exigir aprovação, a Setall bloqueia essa etapa.",
        ],
      },
      {
        id: "who-can-use-waka",
        heading: "Quem pode usar a Setall",
        paragraphs: [
          "A Setall verifica quem enviou a mensagem e a qual equipe a pessoa pertence. Ela só atende a pedidos de membros da equipe.",
        ],
        bullets: [
          "Para usar o WhatsApp ou o Telegram, vincule sua conta em Apps de mensagens. Nos dois apps, a Setall só atende em conversas privadas.",
          "No Slack, todos os membros plenos do workspace conectado podem usar a Setall. Convidados só têm acesso se o e-mail verificado no Slack corresponder ao de uma conta que já pertence à equipe.",
          "Pessoas de outro workspace do Slack, inclusive em canais do Slack Connect, não podem iniciar pedidos. Num canal compartilhado com outra organização, a Setall usa só a memória daquele canal.",
        ],
      },
      {
        id: "your-data",
        heading: "Seus dados",
        paragraphs: [
          "A Política de Privacidade de setall.com explica quais dados são armazenados, por quanto tempo e como pedir a exclusão de uma conta ou equipe. Se sua organização hospeda a Setall, o administrador da instalação é responsável pelos dados.",
          "Você pode apagar uma memória ou um documento que criou, desconectar contas pessoais, desvincular o WhatsApp ou o Telegram e sair de uma equipe. Administradores podem excluir a equipe inteira. Desvincular o WhatsApp apaga o histórico de conversas salvo na Setall. Desconectar o Slack remove a autorização de acesso salva.",
        ],
      },
    ],
    relatedTitle: "Páginas relacionadas",
    related: [
      { href: "/privacy", label: "Política de Privacidade" },
      { href: "/terms", label: "Termos de Serviço" },
      { href: "/support", label: "Ajuda e suporte" },
    ],
  },
  de: {
    kicker: "Sicherheit",
    title: "Sicherheit und Vertrauen",
    subtitle:
      "Setall arbeitet in Ihrem Team mit Ihren Konten. Deshalb hält Setall Privates privat, handelt nur mit Zugriffen, die Sie bereits haben, und fragt vor jeder riskanten Aktion nach.",
    tocTitle: "Auf dieser Seite",
    sections: [
      {
        id: "private-and-team",
        heading: "Ihr Bereich und der Bereich des Teams",
        paragraphs: [
          "Setall führt für jedes Mitglied einen privaten Bereich und für das Team einen gemeinsamen Bereich. Jedes Team ist von allen anderen Teams getrennt. Team-Admins verwalten das Team, nicht Ihren privaten Bereich: In Setall können sie Ihre privaten Dateien nicht öffnen, Ihre privaten Konten nicht nutzen und weder Ihr persönliches Gedächtnis noch Ihre Unterhaltungen lesen.",
        ],
        bullets: [
          "Ihre privaten Chats, Dateien, persönlichen Konten, Erinnerungen und Aufgaben gehören Ihnen. In Slack-Kanälen und Gruppennachrichten teilen Teammitglieder standardmäßig den Kontext eines Threads. Nur die anfragende Person kann eine Aktion freigeben.",
          "Was Sie in einem Slack-Kanal oder -Thread schreiben, und die Antworten von Setall dort, sind für alle im Kanal sichtbar, wie jede Slack-Nachricht. Stellen Sie private Anfragen per Direktnachricht oder in Ihrer Einzelunterhaltung.",
          "Dem Team gehören: Dateien, Skills, verbundene Konten, Gedächtnis und Automatisierungen des Teams.",
          "Das persönliche Gedächtnis wird nur in Ihren Einzelunterhaltungen verwendet. In Slack-Kanälen nutzt Setall das Gedächtnis des Teams und des Kanals, nie das persönliche Gedächtnis einer Person.",
          "Ein mit Setall veröffentlichtes Dokument ist nur für das Team sichtbar, bis die Person, die es erstellt hat, oder ein Admin es öffentlich macht.",
        ],
      },
      {
        id: "connected-accounts",
        heading: "Verbundene Konten",
        paragraphs: [
          "Setall nutzt Shop, E-Mail und andere Dienste nur über die Konten, die Sie auf der Seite Integrationen verbunden haben. Jede Aktion läuft nur mit den Zugriffen, die diese Konten bereits haben.",
        ],
        bullets: [
          "Private Konten: Jedes Mitglied kann sie hinzufügen. Nur diese Person sieht und nutzt sie, auch Admins nicht, es sei denn, sie teilt das Konto mit bestimmten Teammitgliedern, ihrer Abteilung oder dem ganzen Team.",
          "Team-Konten: Alle Mitglieder können sie nutzen. Admins und die Person, die das Konto hinzugefügt hat, verwalten es. Ein mit bestimmten Teammitgliedern geteiltes Konto verwaltet weiterhin nur die Person, die es verbunden hat.",
          "Zeitgesteuerte Automatisierungen des Teams nutzen nur Team-Konten, nie das private Konto einer Person, auch kein geteiltes.",
          "Setall wechselt nie von selbst auf eine andere Kontoart. Gibt es keines der gewünschten Art, fragt Setall vorher nach.",
          "Senden Sie keine Passwörter im Chat. Konten werden auf der Seite Integrationen verbunden, und Setall speichert keine Passwörter im Gedächtnis.",
        ],
      },
      {
        id: "approvals",
        heading: "Freigabe vor riskanten Aktionen",
        paragraphs: [
          "Vor bestimmten Aktionen hält Setall an und fragt nach. Die Aktion beginnt erst nach Ihrer Antwort und läuft nie, wenn Sie ablehnen. Feste Regeln legen fest, wann gefragt wird. Setall lässt sich also nicht überreden, die Frage zu überspringen.",
        ],
        bullets: [
          "Aktionen, die Personen außerhalb des Unternehmens erreichen, etwas veröffentlichen oder teilen, Geld bewegen oder sich nicht rückgängig machen lassen, eigene MCP-Tools, die als destruktiv gekennzeichnet sind, sowie alles, wobei Setall unsicher ist. Eine Nachricht an Kollegen oder eine umkehrbare Änderung, um die Sie klar bitten, braucht keine eigene Freigabe.",
          "Wer ein Konto verwaltet, kann jedes Tool auf Auto, Fragen oder Aus stellen. In Ihren eigenen Chats prüft Auto nur, ob Sie um die Aktion gebeten haben.",
          "Das Anlegen einer Automatisierung, wenn Ergebnisse nicht in den internen Chat der Anfrage gehen, Läufe Aktionen ausführen dürfen oder ein eigenes Datenbudget haben oder ein einmaliger Termin mehr als eine Woche entfernt ist. Außerdem das endgültige Abbrechen einer Automatisierung.",
          "Kostenpflichtige Abfragen über 0,30 US$ pro Anfrage (Standard) oder über dem freigegebenen Budget.",
          "Nur wer die Anfrage gestellt hat, kann freigeben, und die Freigabe einer Aktion gilt nicht für die nächsten.",
          "Automatisierungen laufen ohne Person, die freigeben könnte. Eine Aktion mit Freigabepflicht wird deshalb in einem solchen Lauf abgelehnt.",
        ],
      },
      {
        id: "who-can-use-waka",
        heading: "Wer Setall nutzen kann",
        paragraphs: [
          "Setall arbeitet für die Mitglieder Ihres Teams und für niemanden sonst. Bevor Setall etwas mit einer Nachricht tut, prüft Setall, wer sie gesendet hat und zu welchem Team die Person gehört. Erkennt Setall kein Mitglied, läuft keine Anfrage.",
        ],
        bullets: [
          "WhatsApp und Telegram: nur Mitglieder, die ihr Konto auf der Seite Chat-Apps verknüpft haben, und nur in privaten Unterhaltungen.",
          "Slack: Personen aus dem Workspace, den ein Team-Admin verbunden hat. Slack-Gäste können Setall nicht nutzen, es sei denn, die in Slack bestätigte E-Mail-Adresse passt zu einem Konto, das bereits im Team ist.",
          "Personen aus einem anderen Slack-Workspace, auch in Slack-Connect-Kanälen, können keine Anfragen starten. In einem Kanal, den Sie mit einer anderen Organisation teilen, nutzt Setall nur das Gedächtnis dieses Kanals.",
        ],
      },
      {
        id: "your-data",
        heading: "Ihre Daten",
        paragraphs: [
          "Für den gehosteten Dienst auf setall.com gilt die Datenschutzerklärung. Sie erklärt, was gespeichert wird, wie lange und wie Sie die Löschung Ihres Kontos oder Teams beantragen. Betreibt Ihre Organisation eine eigene Installation, ist deren Administrator für Ihre Daten verantwortlich.",
          "Sie können Setall bitten, einen Gedächtniseintrag zu löschen, von Ihnen erstellte Dokumente zu löschen, private Konten zu trennen, WhatsApp oder Telegram zu entkoppeln und das Team zu verlassen. Admins können das ganze Team löschen. Das Entkoppeln von WhatsApp löscht den gespeicherten Gesprächsverlauf, und das Trennen von Slack löscht den gespeicherten Slack-Zugriff.",
        ],
      },
    ],
    relatedTitle: "Verwandte Seiten",
    related: [
      { href: "/privacy", label: "Datenschutzerklärung" },
      { href: "/terms", label: "Nutzungsbedingungen" },
      { href: "/support", label: "Hilfe und Support" },
    ],
  },
};
