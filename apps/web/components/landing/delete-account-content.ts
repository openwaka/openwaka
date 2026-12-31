import type { InfoDocument } from "@/components/landing/legal-content";
import { DELETE_ACCOUNT_SECTION, loginHref } from "@/lib/auth/post-auth-destination";
import type { Locale } from "@/lib/locale";
import { SUPPORT_EMAIL } from "@/lib/support-email";

/** Signs in whoever is signed out. `/login` sends everyone else straight on. */
const DELETE_HREF = loginHref(DELETE_ACCOUNT_SECTION);

/**
 * The `/delete-account` page, which the app stores ask for. Every statement describes what lib/api/deletion.ts and
 * packages/db/src/deletion.ts do; change them together. Button names are those of the console and of apps/client.
 */
export const DELETE_ACCOUNT: Record<Locale, InfoDocument> = {
  en: {
    kicker: "Your account",
    title: "Delete your Setall account",
    subtitle: "How to delete your account for Setall, the service and app by AIPay, Inc. (dba AIsa), what is erased and what stays.",
    tocTitle: "On this page",
    contactCard: {
      title: "Delete it yourself",
      body: "The button opens the delete section of your profile, after you sign in. Nothing is deleted until you confirm there. If you can’t sign in, email us.",
      emailLabel: SUPPORT_EMAIL,
      sla: "We usually reply within 1–2 business days, Monday through Friday.",
      ctaLabel: "Delete my account",
      ctaHref: DELETE_HREF,
    },
    sections: [
      {
        id: "web",
        heading: "On the web",
        steps: [
          { title: "Open your profile", body: "Select Delete my account above, or sign in at openwaka.com and open Profile. The delete section is at the bottom." },
          { title: "Select Delete account", body: "Setall lists the teams that are deleted with your account and the teams that stay." },
          { title: "Confirm", body: "Select Send 6-digit email code, enter the code, then select Delete account permanently. If your account has no email address, type DELETE within 15 minutes of signing in instead." },
        ],
      },
      {
        id: "app",
        heading: "In the Setall app",
        steps: [
          { title: "Open your account", body: "Press your picture at the top of the home page." },
          { title: "Press Delete account", body: "Setall names the teams that are deleted with it. If something has to be settled first, it says what." },
          { title: "Confirm", body: "Press Email me a code, enter the code, then press Delete for good." },
        ],
      },
      {
        id: "without-access",
        heading: "If you can’t sign in or no longer have the app",
        paragraphs: [
          "You don’t need the app. The steps on the web work in any browser.",
          "If you can’t sign in, email support@openwaka.com from your account’s address and ask us to delete it. We may ask you to show that the account is yours. We finish within 14 business days for Slack workspace data and within 30 days for all other records.",
        ],
      },
      {
        id: "blocked",
        heading: "What can block deletion",
        paragraphs: ["If you can’t settle one of these yourself, email support@openwaka.com."],
        bullets: [
          "You are the only admin of a team with other members. Make someone else an admin in Members, or delete the team in Team.",
          "A team that would be deleted with your account has a subscription or an unpaid Pix invoice for an upgrade. Cancel the subscription or settle the invoice in Billing. A canceled plan runs until the end of the period you paid for. You can delete the account after that.",
          "Setall can’t reach Stripe, our payment provider, to check for a subscription. Try again later.",
        ],
      },
      {
        id: "deleted",
        heading: "What is deleted",
        paragraphs: [
          "Deletion is immediate and permanent. We can’t bring an account back. Erasing files and memory can take a little longer in the background, and Setall retries until it is done. Temporary copies that take longer are listed under “What stays, and for how long”.",
        ],
        bullets: [
          "Your account: name, email address, photo, settings and every sign-in.",
          "In your teams, and in teams you had already left: your private chats with Setall, private files, personal memory and personal automations.",
          "The accounts you connected in Integrations, including those you shared with a team.",
          "Your early access application, if you sent one.",
          "Every team where nobody else has a Setall account, with its chats, files, Docs, sites, memory, automations and integrations. Setall also removes its Slack app. You see these teams before you confirm.",
        ],
      },
      {
        id: "kept",
        heading: "What stays, and for how long",
        bullets: [
          "In teams that continue: shared files, skills, group chats and team automations, and Docs you made there, also those only some people can open. They are no longer linked to your account and stay until the team deletes them.",
          "The credits you used in those teams: only amounts and times, without your name or what you asked. They stay as long as the team exists.",
          "Your email address in those teams: on past invitations, and on a list that stops Slack or Microsoft Teams from adding you back. The list entry goes when you join that team again. Both go when the team is deleted.",
          "If you received free credits: irreversible codes made from your email address, its company domain, your sign-ins and the workspaces or chat accounts that earned them. They only prevent a second claim and have no end date.",
          "Rarely, private data in a team you had already left, when nothing there shows any more that it was yours. To have it deleted, email support@openwaka.com and name the team.",
          "Records already sent to the analytics, referral and advertising services named in the Privacy Policy, such as PostHog: an internal account ID, what was used and paid and, unless you signed up with Slack, your sign-up email address. The ID and the email address have no end date there. To have them deleted, email support@openwaka.com.",
          "Records of how Setall worked, at PostHog: IDs, usage and the web searches Setall ran, with short excerpts of the results. A search can contain words from your chat. Records from before December 31, 2026 can also contain chat messages and the results of tools. They stay for up to 27 months. To have them deleted sooner, email support@openwaka.com.",
          "The workspace Setall used in a chat, with the files sent there. This temporary copy is deleted within 30 days after its last use.",
          "Technical run records at Vercel, our hosting provider. What was said in a chat is deleted there no later than 156 days after the last message. If Setall was still waiting for an answer in that chat, it can take longer: email support@openwaka.com. IDs, times and a short title, which can come from your first message, stay for up to 1 year.",
          "Payment and tax records such as invoices, at Stripe and with us, for as long as the law requires.",
          "Messages already delivered to Slack, Microsoft Teams, WhatsApp, Telegram or iMessage. You can only delete them there.",
        ],
      },
      {
        id: "some-data",
        heading: "Delete some data and keep your account",
        bullets: [
          "Docs: open a Doc you created and delete it. All its versions and its link go.",
          "Automations: delete them in Automations.",
          "Memory: tell Setall in a private chat what to forget.",
          "Connected accounts: choose Disconnect in Integrations.",
          "WhatsApp and iMessage history: disconnect the app in Chat apps.",
          "Your photo and signed-in websites: remove them in Profile.",
          "A whole team: an admin can delete it in Team.",
          "Anything else, such as a chat or a file: email support@openwaka.com and say what to delete.",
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
    kicker: "你的账号",
    title: "删除 Setall 账号",
    subtitle: "Setall 是 AIPay, Inc.（AIsa）提供的服务和应用。这里说明如何删除你的账号，哪些数据会删除，哪些会保留。",
    tocTitle: "本页目录",
    contactCard: {
      title: "自己删除账号",
      body: "点击按钮并登录后，会直接打开个人资料里的删除区域。在那里确认之前，不会删除任何内容。如果无法登录，请发邮件给我们。",
      emailLabel: SUPPORT_EMAIL,
      sla: "我们通常会在 1 至 2 个工作日内回复，工作日为周一至周五。",
      ctaLabel: "删除我的账号",
      ctaHref: DELETE_HREF,
    },
    sections: [
      {
        id: "web",
        heading: "在网页上删除",
        steps: [
          { title: "打开个人资料", body: "点击上方的「删除我的账号」，或登录 openwaka.com 后打开「个人资料」。删除区域在页面底部。" },
          { title: "点击「删除账号」", body: "Setall 会列出随账号一起删除的团队，以及会保留的团队。" },
          { title: "确认", body: "点击「发送 6 位邮箱验证码」，填入验证码，再点击「永久删除账号」。如果账号没有邮箱，请在登录后 15 分钟内输入 DELETE 确认。" },
        ],
      },
      {
        id: "app",
        heading: "在 Setall 应用里删除",
        steps: [
          { title: "打开你的账号", body: "点按首页顶部你的头像。" },
          { title: "点按「删除账号」", body: "Setall 会说明哪些团队会一起删除。如果需要先处理其他事项，也会告诉你。" },
          { title: "确认", body: "点按「把验证码发到邮箱」，填入验证码，再点按「永久删除」。" },
        ],
      },
      {
        id: "without-access",
        heading: "无法登录，或已经没有应用",
        paragraphs: [
          "删除账号不需要安装应用，用任何浏览器都可以按网页上的步骤操作。",
          "如果无法登录，请用账号的邮箱发邮件至 support@openwaka.com，请我们删除账号。我们可能会请你证明账号属于你。Slack 工作区数据在 14 个工作日内删除，其余记录在 30 天内删除。",
        ],
      },
      {
        id: "blocked",
        heading: "哪些情况会阻止删除",
        paragraphs: ["如果你自己无法处理下面的情况，请发邮件至 support@openwaka.com。"],
        bullets: [
          "你是某个团队唯一的管理员，而团队里还有其他成员。请先在「成员」里把另一位成员设为管理员，或在「团队」里删除该团队。",
          "会随账号一起删除的团队还有订阅，或有未支付的 Pix 升级账单。请在「账单」里取消订阅或结清账单。取消后，套餐会持续到已付费周期结束，之后才能删除账号。",
          "Setall 暂时无法连接支付服务商 Stripe，不能确认是否还有订阅。请稍后再试。",
        ],
      },
      {
        id: "deleted",
        heading: "会删除什么",
        paragraphs: ["删除立即生效且不可恢复，我们也无法找回账号。文件和记忆可能需要在后台多花一点时间清除，Setall 会一直重试，直到完成。需要更久才消失的临时副本，见「会保留什么，保留多久」。"],
        bullets: [
          "你的账号：姓名、邮箱、头像、设置和所有登录方式。",
          "你在各团队里的私人数据，包括之前已经退出的团队：与 Setall 的私聊、个人文件、个人记忆和个人自动任务。",
          "你在「集成」里连接的账号，包括你共享给团队的账号。",
          "你的内测申请（如果提交过）。",
          "没有其他人拥有 Setall 账号的团队，包括其中的聊天、文件、文档、网站、记忆、自动任务和集成。Setall 也会卸载它的 Slack 应用。确认之前，你会看到这些团队的名单。",
        ],
      },
      {
        id: "kept",
        heading: "会保留什么，保留多久",
        bullets: [
          "继续存在的团队里共享的文件、技能、群聊和团队自动任务，以及你在那里创建的文档，包括只给部分人看的。它们不再与你的账号关联，会一直保留，直到团队把它们删除。",
          "你在这些团队里用掉的额度：只有数量和时间，没有你的姓名，也没有你问了什么。团队存在期间一直保留。",
          "你在这些团队里的邮箱：保留在过去的邀请记录里，也保留在一份名单里，以免 Slack 或 Microsoft Teams 又自动把你加回团队。你重新加入该团队时，名单里的记录会删除。团队删除时，两者都会删除。",
          "如果你领取过免费额度：由你的邮箱、公司邮箱域名、登录方式，以及获得额度的工作区或聊天账号生成的不可逆编码。它们只用来防止重复领取，没有保留期限。",
          "极少数情况下，你之前已经退出的团队里可能还留有你的私人数据，因为那里已经没有记录能表明它属于你。如需删除，请发邮件至 support@openwaka.com，并写明团队名称。",
          "已经发送给隐私政策中列出的分析、推荐和广告服务（例如 PostHog）的记录：内部账号编号、使用和付款情况；如果你不是用 Slack 注册，还有注册邮箱。其中账号编号和邮箱没有固定的删除期限。如需删除，请发邮件至 support@openwaka.com。",
          "PostHog 保存的 Setall 运行记录：编号、用量，以及 Setall 搜索网页时用的搜索词和结果的简短摘录。搜索词可能带有你在聊天里写的内容。2026 年 12 月 31 日之前的记录还可能包含聊天消息和工具返回的结果。这些记录最长保留 27 个月。如需提前删除，请发邮件至 support@openwaka.com。",
          "Setall 在聊天中使用的临时工作区，包括你在聊天里发送的文件。最后一次使用后 30 天内删除。",
          "托管服务商 Vercel 保存的技术运行记录。其中的聊天内容，最晚在这段聊天最后一条消息后 156 天删除。如果当时 Setall 还在等人答复，可能会留得更久，请发邮件至 support@openwaka.com。编号、时间和一个简短标题最长保留 1 年，标题可能取自你的第一条消息。",
          "发票等付款和税务记录，由 Stripe 和我们按法律要求的期限保存。",
          "已经发送到 Slack、Microsoft Teams、WhatsApp、Telegram 或 iMessage 的消息。这些消息只能在对应的应用里删除。",
        ],
      },
      {
        id: "some-data",
        heading: "只删除部分数据，保留账号",
        bullets: [
          "文档：打开你创建的文档并删除。所有版本和链接都会一起删除。",
          "自动任务：在「自动任务」里删除。",
          "记忆：在私聊里告诉 Setall 要忘掉什么。",
          "已连接的账号：在「集成」里点击「断开」。",
          "WhatsApp 和 iMessage 聊天记录：在「聊天应用」里断开对应的应用。",
          "头像和保持登录的网站：在「个人资料」里移除。",
          "整个团队：管理员可以在「团队」里删除。",
          "其他数据，例如某段聊天或某个文件：发邮件至 support@openwaka.com，说明要删除什么。",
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
    kicker: "Sua conta",
    title: "Exclua sua conta da Setall",
    subtitle: "Como excluir sua conta da Setall, o serviço e app da AIPay, Inc. (AIsa), o que é apagado e o que permanece.",
    tocTitle: "Nesta página",
    contactCard: {
      title: "Exclua você mesmo",
      body: "O botão abre a área de exclusão do seu perfil, depois que você entrar. Nada é excluído até você confirmar lá. Se não conseguir entrar, escreva para nós.",
      emailLabel: SUPPORT_EMAIL,
      sla: "Costumamos responder em um ou dois dias úteis, de segunda a sexta.",
      ctaLabel: "Excluir minha conta",
      ctaHref: DELETE_HREF,
    },
    sections: [
      {
        id: "web",
        heading: "Na web",
        steps: [
          { title: "Abra seu perfil", body: "Clique em Excluir minha conta acima ou entre em openwaka.com e abra Perfil. A área de exclusão fica no fim da página." },
          { title: "Clique em Excluir conta", body: "A Setall mostra as equipes que serão excluídas com a conta e as que permanecem." },
          { title: "Confirme", body: "Clique em Enviar código de 6 dígitos por e-mail, digite o código e clique em Excluir conta permanentemente. Se a sua conta não tem e-mail, digite DELETE em até 15 minutos depois de entrar." },
        ],
      },
      {
        id: "app",
        heading: "No app da Setall",
        steps: [
          { title: "Abra sua conta", body: "Toque na sua foto no topo da página inicial." },
          { title: "Toque em Excluir conta", body: "A Setall diz quais equipes serão excluídas junto. Se for preciso resolver algo antes, ela avisa." },
          { title: "Confirme", body: "Toque em Enviar código por e-mail, digite o código e toque em Excluir para sempre." },
        ],
      },
      {
        id: "without-access",
        heading: "Se você não consegue entrar ou não tem mais o app",
        paragraphs: [
          "Você não precisa do app. Os passos na web funcionam em qualquer navegador.",
          "Se não conseguir entrar, escreva para support@openwaka.com usando o e-mail da sua conta e peça a exclusão. Podemos pedir que você comprove que a conta é sua. Concluímos em até 14 dias úteis para dados do workspace do Slack e em até 30 dias para os demais registros.",
        ],
      },
      {
        id: "blocked",
        heading: "O que pode impedir a exclusão",
        paragraphs: ["Se não conseguir resolver algum destes pontos, escreva para support@openwaka.com."],
        bullets: [
          "Você é a única pessoa que administra uma equipe com outros membros. Promova outra pessoa em Membros ou exclua a equipe em Equipe.",
          "Uma equipe que seria excluída com a sua conta tem uma assinatura ou uma fatura Pix de upgrade em aberto. Cancele a assinatura ou quite a fatura em Cobrança. Um plano cancelado vale até o fim do período já pago. Depois disso, você pode excluir a conta.",
          "A Setall não consegue acessar a Stripe, que processa os pagamentos, para verificar se há uma assinatura. Tente de novo mais tarde.",
        ],
      },
      {
        id: "deleted",
        heading: "O que é excluído",
        paragraphs: [
          "A exclusão é imediata e permanente. Não conseguimos recuperar uma conta. Apagar arquivos e memória pode levar um pouco mais de tempo em segundo plano, e a Setall tenta de novo até terminar. As cópias temporárias que demoram mais estão em “O que permanece e por quanto tempo”.",
        ],
        bullets: [
          "Sua conta: nome, e-mail, foto, configurações e todas as formas de entrar.",
          "Nas suas equipes e nas equipes das quais você já tinha saído: suas conversas privadas com a Setall, arquivos privados, memória pessoal e automações pessoais.",
          "As contas que você conectou em Integrações, inclusive as que compartilhou com uma equipe.",
          "Sua solicitação de acesso antecipado, se você enviou uma.",
          "Toda equipe em que ninguém mais tem uma conta da Setall, com conversas, arquivos, Docs, sites, memória, automações e integrações. A Setall também remove o app dela do Slack. Você vê essas equipes antes de confirmar.",
        ],
      },
      {
        id: "kept",
        heading: "O que permanece e por quanto tempo",
        bullets: [
          "Nas equipes que continuam: arquivos, habilidades, conversas em grupo e automações da equipe, e os Docs que você criou ali, inclusive os que só algumas pessoas podem abrir. Eles deixam de estar ligados à sua conta e ficam até a equipe excluí-los.",
          "Os créditos que você usou nessas equipes: só quantidades e horários, sem seu nome nem o que você pediu. Ficam enquanto a equipe existir.",
          "Seu e-mail nessas equipes: em convites antigos e em uma lista que impede o Slack ou o Microsoft Teams de adicionar você de volta. O registro na lista é apagado quando você volta para a equipe. Os dois são apagados quando a equipe é excluída.",
          "Se você recebeu créditos grátis: códigos irreversíveis criados a partir do seu e-mail, do domínio da empresa, das suas formas de entrar e dos workspaces ou contas de chat que renderam os créditos. Eles só evitam um segundo resgate e não têm prazo para acabar.",
          "Raramente, dados privados em uma equipe da qual você já tinha saído, quando nada ali mostra mais que eram seus. Para excluí-los, escreva para support@openwaka.com e informe o nome da equipe.",
          "Registros já enviados aos serviços de análise, indicação e publicidade citados na Política de Privacidade, como o PostHog: um ID interno da conta, o que foi usado e pago e, se você não se cadastrou pelo Slack, o e-mail do cadastro. O ID e o e-mail não têm prazo para serem apagados ali. Para excluí-los, escreva para support@openwaka.com.",
          "Registros no PostHog de como a Setall trabalhou: IDs, uso e as buscas na web que a Setall fez, com trechos curtos dos resultados. Uma busca pode conter palavras da sua conversa. Registros anteriores a 31 de dezembro de 2026 também podem conter mensagens de chat e resultados de ferramentas. Eles ficam por até 27 meses. Para excluí-los antes, escreva para support@openwaka.com.",
          "A área de trabalho temporária que a Setall usou em uma conversa, com os arquivos enviados ali. Ela é excluída em até 30 dias após o último uso.",
          "Registros técnicos de execução na Vercel, nosso provedor de hospedagem. O que foi dito em uma conversa é excluído ali no máximo 156 dias após a última mensagem. Se a Setall ainda esperava uma resposta nessa conversa, pode levar mais tempo: escreva para support@openwaka.com. IDs, horários e um título curto, que pode vir da sua primeira mensagem, ficam por até 1 ano.",
          "Registros de pagamento e fiscais, como faturas, na Stripe e conosco, pelo tempo que a lei exigir.",
          "Mensagens já entregues ao Slack, Microsoft Teams, WhatsApp, Telegram ou iMessage. Só é possível apagá-las nesses apps.",
        ],
      },
      {
        id: "some-data",
        heading: "Excluir só alguns dados e manter a conta",
        bullets: [
          "Docs: abra um Doc que você criou e exclua. Todas as versões e o link são apagados.",
          "Automações: exclua em Automações.",
          "Memória: diga à Setall em uma conversa privada o que ela deve esquecer.",
          "Contas conectadas: clique em Desconectar em Integrações.",
          "Histórico do WhatsApp e do iMessage: desconecte o app em Apps de mensagens.",
          "Sua foto e os sites conectados: remova em Perfil.",
          "Uma equipe inteira: quem administra pode excluí-la em Equipe.",
          "Qualquer outra coisa, como uma conversa ou um arquivo: escreva para support@openwaka.com e diga o que excluir.",
        ],
      },
    ],
    relatedTitle: "Páginas relacionadas",
    related: [
      { href: "/privacy", label: "Política de Privacidade" },
      { href: "/terms", label: "Termos de Serviço" },
      { href: "/support", label: "Ajuda e Suporte" },
    ],
  },
  de: {
    kicker: "Ihr Konto",
    title: "Setall-Konto löschen",
    subtitle: "So löschen Sie Ihr Konto für Setall, den Dienst und die App von AIPay, Inc. (dba AIsa). Hier steht auch, was gelöscht wird und was bleibt.",
    tocTitle: "Auf dieser Seite",
    contactCard: {
      title: "Selbst löschen",
      body: "Die Schaltfläche öffnet nach der Anmeldung den Löschbereich in Ihrem Profil. Bis Sie dort bestätigen, wird nichts gelöscht. Wenn Sie sich nicht anmelden können, schreiben Sie uns.",
      emailLabel: SUPPORT_EMAIL,
      sla: "Wir antworten in der Regel innerhalb von 1–2 Werktagen, Montag bis Freitag.",
      ctaLabel: "Mein Konto löschen",
      ctaHref: DELETE_HREF,
    },
    sections: [
      {
        id: "web",
        heading: "Im Web",
        steps: [
          { title: "Profil öffnen", body: "Wählen Sie oben „Mein Konto löschen“ oder melden Sie sich auf openwaka.com an und öffnen Sie „Profil“. Der Löschbereich steht ganz unten." },
          { title: "„Konto löschen“ wählen", body: "Setall zeigt, welche Teams mit Ihrem Konto gelöscht werden und welche bleiben." },
          { title: "Bestätigen", body: "Wählen Sie „6-stelligen E-Mail-Code senden“, geben Sie den Code ein und wählen Sie „Konto endgültig löschen“. Hat Ihr Konto keine E-Mail-Adresse, geben Sie stattdessen innerhalb von 15 Minuten nach der Anmeldung DELETE ein." },
        ],
      },
      {
        id: "app",
        heading: "In der Setall-App",
        steps: [
          { title: "Konto öffnen", body: "Tippen Sie oben auf der Startseite auf Ihr Bild." },
          { title: "Auf „Konto löschen“ tippen", body: "Setall nennt die Teams, die mit gelöscht werden. Muss vorher etwas geklärt werden, steht es dort." },
          { title: "Bestätigen", body: "Tippen Sie auf „Code per E-Mail senden“, geben Sie den Code ein und tippen Sie auf „Endgültig löschen“." },
        ],
      },
      {
        id: "without-access",
        heading: "Wenn Sie sich nicht anmelden können oder die App nicht mehr haben",
        paragraphs: [
          "Sie brauchen die App nicht. Die Schritte im Web funktionieren in jedem Browser.",
          "Wenn Sie sich nicht anmelden können, schreiben Sie von der E-Mail-Adresse Ihres Kontos an support@openwaka.com und bitten Sie um Löschung. Möglicherweise bitten wir Sie um einen Nachweis, dass das Konto Ihnen gehört. Slack-Workspace-Daten löschen wir innerhalb von 14 Arbeitstagen, alle anderen Daten innerhalb von 30 Tagen.",
        ],
      },
      {
        id: "blocked",
        heading: "Was die Löschung verhindern kann",
        paragraphs: ["Wenn Sie einen dieser Punkte nicht selbst klären können, schreiben Sie an support@openwaka.com."],
        bullets: [
          "Sie sind der einzige Admin eines Teams mit weiteren Mitgliedern. Machen Sie unter „Mitglieder“ jemand anderen zum Admin oder löschen Sie das Team unter „Team“.",
          "Ein Team, das mit Ihrem Konto gelöscht würde, hat ein Abonnement oder eine offene Pix-Rechnung für ein Upgrade. Kündigen Sie das Abonnement oder begleichen Sie die Rechnung unter „Abrechnung“. Ein gekündigter Tarif läuft bis zum Ende des bezahlten Zeitraums. Danach können Sie das Konto löschen.",
          "Setall erreicht unseren Zahlungsdienst Stripe nicht und kann nicht prüfen, ob ein Abonnement läuft. Versuchen Sie es später erneut.",
        ],
      },
      {
        id: "deleted",
        heading: "Was gelöscht wird",
        paragraphs: [
          "Die Löschung erfolgt sofort und endgültig. Wir können ein Konto nicht wiederherstellen. Dateien und Gedächtnis zu löschen kann im Hintergrund etwas länger dauern. Setall versucht es, bis es erledigt ist. Vorübergehende Kopien, die länger bleiben, stehen unter „Was bleibt und wie lange“.",
        ],
        bullets: [
          "Ihr Konto: Name, E-Mail-Adresse, Foto, Einstellungen und alle Anmeldungen.",
          "In Ihren Teams und in Teams, die Sie schon vorher verlassen hatten: Ihre privaten Chats mit Setall, privaten Dateien, Ihr persönliches Gedächtnis und Ihre persönlichen Automatisierungen.",
          "Die Konten, die Sie unter „Integrationen“ verbunden haben, auch die mit einem Team geteilten.",
          "Ihr Antrag auf Early Access, falls Sie einen gestellt haben.",
          "Jedes Team, in dem sonst niemand ein Setall-Konto hat, mit Chats, Dateien, Docs, Websites, Gedächtnis, Automatisierungen und Integrationen. Setall entfernt auch seine Slack-App. Sie sehen diese Teams, bevor Sie bestätigen.",
        ],
      },
      {
        id: "kept",
        heading: "Was bleibt und wie lange",
        bullets: [
          "In Teams, die bestehen bleiben: geteilte Dateien, Skills, Gruppenchats und Team-Automatisierungen sowie Docs, die Sie dort erstellt haben, auch solche, die nur einige öffnen können. Sie sind nicht mehr mit Ihrem Konto verknüpft und bleiben, bis das Team sie löscht.",
          "Die Credits, die Sie in diesen Teams verbraucht haben: nur Mengen und Zeiten, ohne Ihren Namen und ohne Ihre Fragen. Sie bleiben, solange das Team besteht.",
          "Ihre E-Mail-Adresse in diesen Teams: in früheren Einladungen und auf einer Liste, damit Slack oder Microsoft Teams Sie nicht wieder hinzufügt. Der Eintrag auf der Liste wird gelöscht, wenn Sie dem Team wieder beitreten. Beides wird gelöscht, wenn das Team gelöscht wird.",
          "Falls Sie kostenlose Credits erhalten haben: nicht umkehrbare Codes aus Ihrer E-Mail-Adresse, der Firmendomain, Ihren Anmeldungen und den Workspaces oder Chat-Konten, für die es Credits gab. Sie verhindern nur eine zweite Gutschrift und haben kein Ablaufdatum.",
          "Selten private Daten in einem Team, das Sie schon vorher verlassen hatten, wenn dort nichts mehr zeigt, dass sie Ihnen gehörten. Schreiben Sie an support@openwaka.com und nennen Sie das Team, wenn sie gelöscht werden sollen.",
          "Daten, die bereits an die in der Datenschutzerklärung genannten Analyse-, Empfehlungs- und Werbedienste wie PostHog gesendet wurden: eine interne Konto-ID, was genutzt und bezahlt wurde und, falls Sie sich nicht über Slack registriert haben, Ihre E-Mail-Adresse bei der Registrierung. Für die ID und die E-Mail-Adresse gibt es dort kein Ablaufdatum. Schreiben Sie an support@openwaka.com, wenn sie gelöscht werden sollen.",
          "Aufzeichnungen über Setalls Arbeit bei PostHog: IDs, Nutzung und die Websuchen von Setall mit kurzen Auszügen der Ergebnisse. Eine Suche kann Wörter aus Ihrem Chat enthalten. Aufzeichnungen aus der Zeit vor dem 31. Dezember 2026 können auch Chatnachrichten und Ergebnisse von Tools enthalten. Sie bleiben bis zu 27 Monate. Sollen sie früher gelöscht werden, schreiben Sie an support@openwaka.com.",
          "Der temporäre Arbeitsbereich, den Setall in einem Chat genutzt hat, mit den dort gesendeten Dateien. Er wird innerhalb von 30 Tagen nach der letzten Nutzung gelöscht.",
          "Technische Aufzeichnungen bei Vercel, unserem Hosting-Anbieter. Inhalte eines Chats werden dort spätestens 156 Tage nach der letzten Nachricht gelöscht. Wenn Setall in diesem Chat noch auf eine Antwort gewartet hat, kann es länger dauern: Schreiben Sie an support@openwaka.com. IDs, Zeiten und ein kurzer Titel, der aus Ihrer ersten Nachricht stammen kann, bleiben bis zu 1 Jahr.",
          "Zahlungs- und Steuerunterlagen wie Rechnungen, bei Stripe und bei uns, solange das Gesetz es verlangt.",
          "Nachrichten, die bereits an Slack, Microsoft Teams, WhatsApp, Telegram oder iMessage zugestellt wurden. Sie können sie nur dort löschen.",
        ],
      },
      {
        id: "some-data",
        heading: "Nur einzelne Daten löschen und das Konto behalten",
        bullets: [
          "Docs: Öffnen Sie ein von Ihnen erstelltes Doc und löschen Sie es. Alle Versionen und der Link werden gelöscht.",
          "Automatisierungen: Löschen Sie sie unter „Automatisierungen“.",
          "Gedächtnis: Sagen Sie Setall in einem privaten Chat, was es vergessen soll.",
          "Verbundene Konten: Wählen Sie unter „Integrationen“ die Option „Trennen“.",
          "WhatsApp- und iMessage-Verlauf: Trennen Sie die App unter „Chat-Apps“.",
          "Ihr Foto und angemeldete Websites: Entfernen Sie sie unter „Profil“.",
          "Ein ganzes Team: Ein Admin kann es unter „Team“ löschen.",
          "Alles andere, zum Beispiel ein Chat oder eine Datei: Schreiben Sie an support@openwaka.com, was gelöscht werden soll.",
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
