import { DELETE_ACCOUNT } from "@/components/landing/delete-account-content";
import { SECURITY } from "@/components/landing/security-content";
import { SUPPORT_EMAIL } from "@/lib/support-email";
import type { Locale } from "@/lib/locale";
import { earlyAccessSince } from "@/lib/early-access-config";

export type InfoPageId = "privacy" | "terms" | "support" | "security" | "delete-account";

type InfoTable = {
  headers: readonly [string, string];
  rows: readonly (readonly [string, string])[];
};

type InfoSection = {
  id: string;
  heading: string;
  paragraphs?: readonly string[];
  bullets?: readonly string[];
  steps?: readonly { title: string; body: string }[];
  table?: InfoTable;
  qa?: readonly { q: string; a: string }[];
};

export type InfoDocument = {
  kicker: string;
  title: string;
  subtitle: string;
  updated?: string;
  tocTitle: string;
  contactCard?: {
    title: string;
    body: string;
    emailLabel: string;
    sla: string;
    ctaLabel: string;
    ctaHref: string;
  };
  sections: readonly InfoSection[];
  relatedTitle: string;
  related: readonly { href: "/privacy" | "/terms" | "/support" | "/security" | "/delete-account" | "/channels"; label: string }[];
};

export const LEGAL_ENTITY = "AIPay, Inc.";
export const LEGAL_ADDRESS = "1111B South Governors Avenue, Dover, DE 19904, USA";
export { SUPPORT_EMAIL };
export const PRIVACY_EMAIL = "privacy@openwaka.com";
export const AISA_CONTACT_URL = "https://aisa.one/contact";

const PRIVACY_TRANSLATED: Record<Exclude<Locale, "de">, InfoDocument> = {
  en: {
    kicker: "Legal",
    title: "Privacy Policy",
    subtitle:
      "How AIPay, Inc. (dba AIsa) collects, uses, stores, and deletes information when your team uses the hosted Setall service at setall.com, the Setall Slack App and Setall for Microsoft Teams.",
    updated: "Last updated: January 1, 2027",
    tocTitle: "On this page",
    sections: [
      {
        id: "scope",
        heading: "1. Overview & Scope",
        paragraphs: [
          "This Privacy Policy applies to the hosted Setall service operated by AIPay, Inc. (dba \"AIsa\", \"we\", \"us\", or \"our\") at setall.com, including the web console, the Setall Slack App, Setall for Microsoft Teams, and connected messaging channels (WhatsApp and Telegram).",
          "Setall is also available as self-hosted software. If your organization runs its own self-hosted deployment, that deployment administrator—not AIPay, Inc.—acts as the controller of your workspace data under their own privacy notice.",
        ],
      },
      {
        id: "information-we-collect",
        heading: "2. Information We Collect",
        bullets: [
          "Account and team information: your email address, display name, language and time-zone preferences, team memberships, and role (owner, admin, or member).",
          "Messages, files, and deliverables: prompts you send to Setall, files or voice notes you attach, files and documents Setall creates for your team, scheduled task definitions, and team/personal memory notes you ask Setall to remember.",
          "Connected integrations and billing: OAuth connection state for tools you explicitly connect through the console, plus subscription and usage credit records processed through Stripe when billing is enabled.",
          "Websites you stay signed in to: When you sign in to a website in Setall's browser and choose \"Stay signed in\", we store that website's sign-in state (such as cookies) in encrypted form, but not your password. We use it only for your own tasks. We delete it when you remove the website, leave the team, or do not use it for 30 days.",
          "Operational and security logs: request timestamps, webhook verification checks, error diagnostics, and usage telemetry needed to keep the service reliable and prevent abuse.",
        ],
      },
      {
        id: "slack-data-practices",
        heading: "3. Slack App Data Practices",
        paragraphs: [
          "When a Slack workspace administrator installs the Setall Slack App via OAuth, Setall receives a workspace-scoped bot token and processes only the Slack events required to respond to your team.",
          "Every incoming Slack webhook request is verified using Slack's v0 HMAC signature within a five-minute replay window. Requests without a valid signature or matching active installation are dropped.",
          "We request only the Slack bot scopes listed below:",
        ],
        table: {
          headers: ["Slack bot scope", "Why Setall uses it"],
          rows: [
            ["app_mentions:read, chat:write, assistant:write", "Receive @Setall mentions in channels, show turn status, and post replies or approval buttons back to the thread or DM."],
            ["channels:history, groups:history, im:history, mpim:history", "Read the thread or DM where a team member messages or @mentions Setall. In channels Setall has joined, it can also read recent messages and earlier threads when a member asks, including in another joined channel that member can access. Private or shared channels can only be read from inside that channel or a 1:1 DM with Setall. Scheduled tasks can read the messages and files needed for a report a member has set up. An event trigger that a member creates and explicitly approves receives new messages from the channels that member chose, and Setall acts on them as instructed."],
            ["canvases:read, canvases:write", "Read and edit Slack canvases within the requesting member’s permissions. Create a canvas on request and share it with the current conversation or the requester."],
            ["lists:read, lists:write", "Read and edit Slack Lists within the requesting member’s permissions. Share new lists with the current conversation or the requester."],
            ["channels:join", "Let an admin add Setall to selected public channels during setup or in Slack channel settings, or join a public channel when a member asks and approves the action."],
            ["channels:read, groups:read, im:read, mpim:read", "Find the joined channels a member can access, and check who is in a conversation before Setall reads from it or posts to it."],
            ["channels:manage, groups:write", "Create a channel when a Slack workspace admin or owner asks, so your workspace's channel-creation restrictions are respected, or invite full workspace members to a channel when a full member asks. Both require the requester's explicit approval."],
            ["files:read, files:write", "Read files shared with Setall, or an earlier file a member asks about, and send finished files back to Slack."],
            ["mpim:write", "Open a group DM with you and the teammates you approved."],
            ["reactions:read", "Show emoji reactions and who reacted when you ask about message history."],
            ["reactions:write", "Wave when someone joins a channel, mark your message while Setall works on it, and acknowledge !mute."],
            ["search:read.files, search:read.public, search:read.users", "Search public messages and files and identify their authors. Setall uses the results only to answer your question and does not store them."],
            ["users:read, users:read.email", "Identify the sender, match a verified email to a Setall team member, find teammates by name or email (including full members who have never messaged Setall), and recognize guests, bots, and people from other workspaces. When you add Setall from Slack, create your account or sign you in with your Slack name, email, and time zone. When you sign in with Slack, check that you are a full member of a connected workspace and add you to its Setall team. Email matching happens on our servers. Member emails are not included in AI model prompts by default; one is included only when someone asks Setall to look up a teammate, or for team admins when Setall answers questions about Setall, team permissions, or admin contacts. We never use Slack-sourced emails for marketing, unsolicited welcome emails, or ad or analytics conversion tracking."],
          ],
        },
        bullets: [
          "Encrypted token storage: Each workspace's Slack bot token is encrypted at rest in our PostgreSQL database before storage.",
          "Strict team isolation: Slack workspace data, files, and sessions are scoped to the connected Setall team and never shared with other teams.",
          "No model training: We do not sell Slack workspace data and do not use your Slack messages or files to train any AI models.",
          "Slack thread and channel cache: Setall caches up to 50 messages per thread it takes part in, including message text and available file metadata. An entry with at most one message expires 7 days after its last update unless Setall has loaded the full thread from Slack. Fully loaded threads and entries with more than one message expire 30 days after their last update. For joined channels, Setall also keeps an encrypted cache of up to 20 recent top-level messages (plus file metadata and reply counts) for 24 hours so channel context stays available during Slack rate limits; edits and deletions update this cache, and rejoining, disconnecting, or uninstalling Slack clears it immediately.",
          "Review drafts for external channels: Drafts, staged files, and new Doc references for Slack Connect or external channel review are stored separately. Review buttons expire after 24 hours. A scheduled background cleanup then automatically purges expired drafts, staged files, and unpublished review Docs.",
          "Disconnect and uninstall cleanup: Clicking Disconnect in Setall Chat apps, or a Slack uninstall (app_uninstalled) or revocation (tokens_revoked) event, immediately deletes the encrypted bot token, channel policies, thread cache, and pending external review drafts. Disconnect also attempts to uninstall the app from Slack. We then automatically and permanently delete the remaining Slack-sourced workspace data (Slack chat history, Slack channel event triggers, Slack-only placeholder memberships, and Slack channel memory) within 14 business days, with no email request needed. Reconnecting the same workspace before then cancels the scheduled deletion. If you connect a different workspace instead, chat records that we cannot match to the old workspace are deleted within 14 business days after the new one is disconnected. For immediate deletion, an admin can delete the team in /team, or you can email privacy@openwaka.com.",
        ],
      },
      {
        id: "other-channels",
        heading: "4. Microsoft Teams, WhatsApp, Telegram & Web Chat",
        bullets: [
          "Microsoft Teams, account details: An administrator connects your Microsoft organization to one Setall team. We store the organization's ID and who connected it. For people who use Setall, Microsoft gives us their name, email address, sign-in name and user ID. In channels and group chats, Setall also checks the member list to confirm who can read its replies.",
          "Microsoft Teams, messages and files: Setall receives what you send it in a private chat. In a team or group chat where Setall was installed with consent, it receives all new messages, including those that do not mention it, so it can answer follow-ups. For background, it keeps encrypted excerpts of up to 20 recent messages per conversation for 24 hours. It reads earlier messages, or files shared in a channel or group chat, only when a member asks or an automation a member set up needs them. A member can also set up an automation that receives new messages from a channel they choose. We do not use Teams messages or files to train AI models.",
          "Web chat: Private 1:1 conversations per signed-in member per team, authenticated by your console session cookie.",
          "Telegram: Private 1:1 chats only, linked via a one-time hashed /start code that expires in 10 minutes. Unlinking immediately removes the binding and ends the channel session.",
          "WhatsApp: Private 1:1 chats via Meta's WhatsApp Business Cloud API, linked via a one-time hashed code. Unlinking or switching teams clears stored WhatsApp thread history. In accordance with Meta's AI provider rules, WhatsApp AI chat is available to numbers in the EU, EEA, Brazil, and Türkiye, and scheduled notifications follow WhatsApp's 24-hour customer service window.",
        ],
      },
      {
        id: "how-we-use",
        heading: "5. How We Use Information",
        bullets: [
          "Provide, operate, and maintain Setall's web console, chat apps, scheduled tasks, and connected tool executions.",
          "Authenticate users, enforce team permissions, and require explicit human confirmation before high-impact or irreversible outward actions (such as sending emails or destructive changes in connected tools).",
          "Meter credits and process subscriptions when billing is enabled.",
          "Monitor reliability, prevent abuse, and respond to support or legal requests.",
        ],
      },
      {
        id: "subprocessors",
        heading: "6. Service Providers & Sub-processors",
        paragraphs: [
          "We also measure product use by team to understand where setup fails and whether results reach users. These events can include team and account IDs, sign-in and invitation steps, feature use, connection and approval outcomes, file categories, task and delivery status, timing, usage limits and checkout stages. We exclude message text, filenames, search terms and credentials from these product events. Product analytics can run independently of agent traces.",
          "We work with vetted service providers under contractual confidentiality and data protection obligations to operate the hosted service and measure its use. setall.com sends agent operation traces to PostHog using the standard OpenTelemetry format: internal user, team and conversation IDs, channel, model, token usage, timings, status codes, and web-search queries with their source links and short excerpts. Conversation messages, files, and other tool inputs and outputs are not included, and links are stripped of tokens and credentials before export:",
        ],
        table: {
          headers: ["Provider", "Role"],
          rows: [
            ["Vercel", "Application hosting, serverless runtime, and edge delivery."],
            ["Neon / PostgreSQL", "Primary relational database storing team records, channel state, and encrypted credentials."],
            ["Amazon Web Services (S3)", "Encrypted private storage for workspace files, deliverables, and memory notes."],
            ["Resend", "Transactional sign-in verification codes and team invitation emails."],
            ["Stripe", "Subscription billing and payment processing (when billing is enabled)."],
            ["Dub", "When you follow a partner link, a first-party cookie remembers the click for up to 90 days. Dub uses referral details, your account ID, signup time, team creation and Stripe payment events to attribute commissions."],
            ["Anthropic (Claude), OpenAI (GPT), and Google (Gemini) via Vercel AI Gateway, and AIsa API", "Model inference through Vercel AI Gateway and structured business data queries through AIsa API, requested during a turn. After a reply in web chat, a model also reads the latest messages to suggest your next one."],
            ["OOMOL Connector", "OAuth token management for third-party apps only when a member explicitly connects them."],
            ["Messaging platforms (Meta WhatsApp Business Cloud API, Telegram, Slack, Microsoft Teams)", "Deliver messages on the chat channels your team links. Each platform also handles that data under its own terms and privacy policy."],
            ["PostHog", "Agent operation traces (without message content) and product analytics, including pseudonymous account IDs, sign-up method and payment details (invoice ID, amount, currency and type). If you sign up outside Slack, your sign-up email is also included. Slack-sourced emails are never sent to PostHog or ad conversion platforms."],
            ["Google Ads or Meta Ads via PostHog", "If you allow it, a first-party cookie saves the ad click ID and landing time. For up to 90 days we can match your sign-up, new subscription and manual top-ups to the ad and send these conversions to the platform named in the prompt. For Meta, the Pixel may also report page views and registration. Accounts created by signing in with Slack or adding Setall from Slack are excluded from ad conversion tracking. Declining does not affect access."],
          ],
        },
        bullets: [
          "Organizations that need a data processing agreement for their team's use of the hosted service can request one at privacy@openwaka.com.",
        ],
      },
      {
        id: "retention",
        heading: "7. Data Retention & Deletion",
        bullets: [
          "Slack data & tokens: The encrypted Slack bot token, channel policies, thread cache, and pending review drafts are deleted immediately when an admin disconnects Slack in Chat apps or the app is uninstalled from Slack. Remaining Slack-sourced workspace data is automatically and permanently deleted within 14 business days, with no email request needed. For immediate deletion, an admin can delete the team in /team, or you can email privacy@openwaka.com.",
          "AI memory: Organization, channel, personal, and task memory notes are kept in encrypted private object storage while the team or member is active. Slack channel memory is automatically purged within 14 business days after Slack is disconnected or uninstalled. Deleting a team in /team immediately deletes all of its memory, and deleting your account in /account immediately deletes your personal memory.",
          "Microsoft Teams data: When an admin disconnects Teams in Chat apps, we immediately delete the link to your Microsoft organization, its access lists, message excerpts, unsent drafts and upload requests. Removing the app in Teams stops new messages from that chat but does not disconnect your organization. Conversations with Setall, saved files, memory, and the names and accounts of people who used Setall in Teams stay until they are deleted or your team is deleted. To ask us to delete them, email privacy@openwaka.com.",
          "WhatsApp & Telegram bindings: Deleted immediately upon unlinking; WhatsApp thread state is automatically purged when unlinked or moved to another team.",
          "Live data in Docs: When a member publishes a page with live data from a connected account, we store the latest copy of the fields that member approved, so the page can show them to the people it is shared with. The copy is replaced at each update. It is deleted when the account is disconnected, the tool is set to Ask or Off, that member leaves the team, or the page gets a new version or is deleted. After seven days without an update it is no longer shown, and a daily cleanup deletes it.",
          "Workspace files & chat records: Retained while your team account is active so Setall can reference prior deliverables, with automated pruning of temporary sandbox artifacts.",
          "New-user credits: To prevent repeat claims, we keep an irreversible marker of the email, sign-in, workspace or chat account that received them, not the email, account or workspace ID itself. It stays after you disconnect an app or delete your account or team.",
          "Full account or team deletion: You can immediately and permanently delete your own account from /account (after transferring or closing any multi-member teams where you are the sole admin and canceling any active subscription) or permanently delete a team you administer from /team. Self-service deletion immediately removes your Setall database records, workspace files, AI memory, channel bindings, and triggers Slack uninstall and third-party connector revocation. If you cannot sign in, email privacy@openwaka.com and we will complete removal within 14 business days for Slack workspace data and within 30 days for all other records (except records required for legal or billing compliance). Messages already delivered to Slack, Microsoft Teams, WhatsApp, or Telegram servers cannot be deleted retroactively by Setall.",
        ],
      },
      {
        id: "security",
        heading: "8. Security",
        paragraphs: [
          "We use TLS encryption in transit, encryption at rest for stored credentials and object storage, signed webhook verification for Slack, Microsoft Teams, WhatsApp, and Telegram, short-lived hashed link codes, and per-team/per-member authorization checks before every model turn.",
        ],
      },
      {
        id: "legal-bases",
        heading: "9. Legal Bases for Processing (EEA, UK & Switzerland)",
        paragraphs: [
          "If you are in the European Economic Area, the United Kingdom, or Switzerland, we rely on the following legal bases:",
        ],
        bullets: [
          "Performance of a contract: creating and running your account and team, processing the messages, files, and tasks you send to Setall, delivering replies on the chat channels you link, and billing.",
          "Legitimate interests: keeping the service secure and reliable, preventing abuse and fraud, and understanding aggregate usage to improve Setall, balanced against your rights and freedoms.",
          "Consent: connecting third-party apps through OAuth and any optional processing we ask you to opt in to. You can withdraw consent at any time by disconnecting the app or contacting us; this does not affect processing that took place before.",
          "Legal obligations: keeping billing and tax records and responding to lawful requests.",
        ],
      },
      {
        id: "international-transfers",
        heading: "10. International Data Transfers",
        paragraphs: [
          "AIPay, Inc. is based in the United States (1111B South Governors Avenue, Dover, DE 19904, USA), and the providers listed in Section 6 process data in the United States and other countries. When personal data from the EEA, the UK, or Switzerland is transferred to a country without an adequacy decision, we rely on the EU-U.S. Data Privacy Framework and its UK and Swiss extensions where the recipient is certified, and otherwise on the European Commission's Standard Contractual Clauses, with the UK International Data Transfer Addendum and the Swiss amendments where they apply.",
          "You can request a copy of the relevant safeguards at privacy@openwaka.com.",
        ],
      },
      {
        id: "rights",
        heading: "11. Your Privacy Rights (GDPR, CCPA & LGPD)",
        paragraphs: [
          "Depending on where you live (including the European Economic Area, the UK, Switzerland, California, and Brazil), you may have the right to access, correct, export, or delete your personal data, to restrict or object to certain processing, and to withdraw consent you have given. We do not sell personal information.",
          "To exercise any of these rights, use self-service deletion in /account or /team for immediate removal, or email privacy@openwaka.com. We respond to privacy requests within 30 days and may ask you to verify your identity first. If a request concerns content in a team workspace, we may refer it to that team's administrator.",
          "You also have the right to lodge a complaint with a data protection authority, such as the supervisory authority in your EU or EEA country, the UK Information Commissioner's Office, the Swiss Federal Data Protection and Information Commissioner, or Brazil's ANPD.",
        ],
      },
      {
        id: "contact",
        heading: "12. Changes & Contact",
        paragraphs: [
          "We may update this Privacy Policy as Setall evolves and will revise the \"Last updated\" date at the top of this page when we do. For material changes, we will provide notice in the console or by email.",
          "AIPay, Inc. (dba AIsa) · Privacy: privacy@openwaka.com · Support: support@openwaka.com · Website: https://setall.com",
        ],
      },
    ],
    relatedTitle: "Related pages",
    related: [
      { href: "/terms", label: "Terms of Service" },
      { href: "/support", label: "Help & Support" },
      { href: "/channels", label: "Open Chat apps" },
    ],
  },
  zh: {
    kicker: "法律与隐私",
    title: "隐私政策",
    subtitle:
      "说明 AIPay, Inc.（以 AIsa 名义运营）在你和团队使用 setall.com 托管版 Setall、Setall Slack 应用和 Microsoft Teams 版 Setall 时，如何收集、使用、存储与删除数据。",
    updated: "最后更新：2027 年 1 月 1 日",
    tocTitle: "本页目录",
    sections: [
      {
        id: "scope",
        heading: "1. 适用范围",
        paragraphs: [
          "本隐私政策适用于由 AIPay, Inc.（简称「AIsa」或「我们」）在 setall.com 上运营的托管版 Setall 服务，包括网页控制台、Setall Slack 应用、Microsoft Teams 版 Setall，以及接入的 WhatsApp、Telegram 等聊天渠道。",
          "Setall 也支持自托管部署。如果你使用的是团队自行部署的实例，由该部署的管理员而非 AIPay, Inc. 负责控制和保护你的数据。",
        ],
      },
      {
        id: "information-we-collect",
        heading: "2. 我们收集的信息",
        bullets: [
          "账号与团队信息：邮箱地址、显示名称、界面语言与时区偏好、团队成员关系与角色（所有者、管理员、成员）。",
          "对话、文件与产物：你发给 Setall 的消息、上传的附件或语音、Setall 生成的文档/表格/PDF、定时任务配置，以及你要求记住的团队/个人记忆。",
          "已连接的第三方集成与计费：你在控制台主动授权连接的工具状态，以及开启计费时通过 Stripe 处理的订阅与额度记录。",
          "保持登录的网站：你用 Setall 的浏览器登录网站时，如果勾选「保持登录」，我们会加密保存这个网站的登录状态（例如 Cookie），不保存你的密码。它只用于你自己的任务。你移除这个网站、离开团队，或 30 天没有使用时，我们会删除它。",
          "运行与安全日志：用于保障服务稳定、校验 webhook 签名和防止滥用的请求时间、错误诊断与用量记录。",
        ],
      },
      {
        id: "slack-data-practices",
        heading: "3. Slack 应用数据处理说明",
        paragraphs: [
          "当 Slack 工作区管理员通过 OAuth 安装 Setall 应用时，Setall 会获得该工作区的 bot token，并仅处理响应团队提问所需的 Slack 事件。",
          "每一条来自 Slack 的 webhook 请求都会使用 Slack v0 HMAC 签名校验（含 5 分钟防重放窗口）；签名无效或未匹配到有效安装记录的请求会被直接丢弃。",
          "我们仅申请以下最小化 Slack 权限（bot scopes）：",
        ],
        table: {
          headers: ["Slack 权限范围", "具体用途"],
          rows: [
            ["app_mentions:read, chat:write, assistant:write", "接收频道里的 @Setall 提及、展示执行进度，并把回复或确认按钮发回原话题或私聊。"],
            ["channels:history, groups:history, im:history, mpim:history", "读取成员发给 Setall 的私信，或 @Setall 所在的话题。在 Setall 已加入的频道里，成员提出请求时，它还可以读取近期消息和更早的话题，包括该成员有权访问的其他已加入频道。私有频道和共享频道只能在该频道内，或在与 Setall 的一对一私信中读取。定时任务可以读取生成报告所需的消息和文件，报告由成员自己设置。成员创建并明确批准的事件触发器，会接收该成员所选频道里的新消息，并按设定的要求处理。"],
            ["canvases:read, canvases:write", "按成员的请求，在其权限范围内阅读和编辑 Slack 画布，或新建画布并分享给当前会话或请求人。"],
            ["lists:read, lists:write", "在请求人的权限范围内读写 Slack 清单。新建的清单会分享给当前会话或请求人。"],
            ["channels:join", "让管理员在接入时或在 Slack 频道设置中将 Setall 加入选定的公开频道，或在成员提出要求并批准后加入公开频道。"],
            ["channels:read, groups:read, im:read, mpim:read", "查找成员有权访问的已加入频道，并在 Setall 读取会话或向会话发消息前，确认会话里有哪些人。"],
            ["channels:manage, groups:write", "在 Slack 工作区管理员或所有者提出要求时创建频道，以遵守工作区对创建频道的限制；在正式成员提出要求时邀请工作区正式成员加入频道。两者都需要提出者明确批准后才会执行。"],
            ["files:read, files:write", "读取分享给 Setall 的文件，或成员问到的较早文件，并把做好的文件发回 Slack。"],
            ["mpim:write", "经你批准，打开包含你和指定同事的多人私信。"],
            ["reactions:read", "在你查询历史消息时显示表情回应和回应人。"],
            ["reactions:write", "有人加入频道时挥手欢迎，在处理你的消息期间给它做标记，并确认收到 !mute。"],
            ["search:read.files, search:read.public, search:read.users", "搜索公开频道的消息和文件并识别作者。Setall 仅用搜索结果回答你的问题，不保存搜索结果。"],
            ["users:read, users:read.email", "识别发送者，用已验证的邮箱匹配 Setall 团队成员，按姓名或邮箱查找同事（包括从未给 Setall 发过消息的正式成员），并识别访客、机器人和其他工作区的人。从 Slack 添加 Setall 时，用你在 Slack 的名字、邮箱和时区创建账号或登录。用 Slack 登录时，核实你是已接入工作区的正式成员，并将你加入对应的 Setall 团队。邮箱匹配在我们的服务器上完成。成员邮箱默认不会放进发给 AI 模型的内容，只有当有人让 Setall 查找同事，或在回答关于 Setall 自身功能、团队权限或管理员联系方式的问题时提供团队管理员邮箱。来自 Slack 的邮箱绝不用于营销、未经请求的欢迎邮件，也不用于广告或分析的转化追踪。"],
          ],
        },
        bullets: [
          "Token 加密存储：每个工作区的 Slack bot token 在写入 PostgreSQL 数据库前都会加密。",
          "严格团队隔离：Slack 工作区数据、文件与会话按团队隔离，绝不跨团队共享。",
          "不用于模型训练：我们不出售 Slack 数据，你的 Slack 消息和文件不用于训练任何 AI 模型。",
          "Slack 话题与频道缓存：Setall 会为它参与的每个话题缓存最多 50 条消息，包括消息文字和可用的文件信息。只有一条或没有消息的缓存，会在最后更新 7 天后过期，除非 Setall 已从 Slack 加载完整话题。已加载的完整话题，以及超过一条消息的缓存，会在最后更新 30 天后过期。对于已加入的频道，Setall 还会加密缓存最近最多 20 条顶层消息（含文件信息与回复数），保留 24 小时，以便在 Slack 限流时仍能提供近期频道上下文；消息编辑或删除会同步更新该缓存，重新加入、断开或卸载 Slack 时会立即清除。",
          "外部频道的审核草稿：Slack Connect 或外部频道审核用的草稿、暂存文件和新文档引用会单独保存。审核按钮在 24 小时后失效，随后由定时后台任务自动清除过期草稿、暂存文件和未发布的审核文档。",
          "断开与卸载清理：在控制台「聊天应用」断开连接，或收到 Slack 卸载（app_uninstalled）或吊销（tokens_revoked）事件时，会立即删除加密的 bot token、频道设置、话题缓存和待处理的外部审核草稿。在控制台断开时还会尝试从 Slack 卸载应用。其余来自 Slack 的工作区数据（Slack 聊天记录、Slack 频道事件触发器、仅限 Slack 的占位成员和 Slack 频道记忆）会在 14 个工作日内自动永久删除，无需发邮件申请。在此之前重新连接同一工作区，会取消这次删除。如果改为连接另一个工作区，无法确认属于原工作区的聊天记录，会在新工作区断开后的 14 个工作日内删除。如需立即删除，管理员可以在 /team 删除团队，也可以发信至 privacy@openwaka.com。",
        ],
      },
      {
        id: "other-channels",
        heading: "4. Microsoft Teams、WhatsApp、Telegram 与网页聊天",
        bullets: [
          "Microsoft Teams 账号信息：管理员将你的 Microsoft 组织接入一个 Setall 团队，我们会保存组织 ID 和接入人。对于使用 Setall 的人，Microsoft 会向我们提供姓名、邮箱、登录名和用户 ID。在频道和群聊里，Setall 还会核对成员名单，确认谁能看到它的回复。",
          "Microsoft Teams 消息与文件：你在私聊里发给 Setall 的内容，Setall 都会收到。在安装时已获同意的团队或群聊里，Setall 会收到全部新消息，包括没有提及它的消息，以便回答追问。为了理解上下文，Setall 会为每个会话加密保存最多 20 条近期消息的摘录，保留 24 小时。只有成员提出要求，或成员设置的自动任务需要时，Setall 才会读取更早的消息，以及频道或群聊里分享的文件。成员也可以设置自动任务，接收所选频道的新消息。我们不会用 Teams 消息或文件训练 AI 模型。",
          "网页聊天：每位已登录成员在各自团队内拥有独立私聊，通过控制台登录会话鉴权。",
          "Telegram：仅支持一对一私聊，通过 10 分钟有效的一次性哈希 /start 绑定码关联；解绑后立即移除关联并结束会话。",
          "WhatsApp：通过 Meta 官方 WhatsApp Business Cloud API 提供一对一私聊；解绑或切换团队时自动清除 WhatsApp 线程历史。依据 Meta 的 AI 服务商条款，WhatsApp AI 对话面向欧盟、欧洲经济区、巴西和土耳其号码开放，定时结果遵循 WhatsApp 24 小时消息窗口规则。",
        ],
      },
      {
        id: "how-we-use",
        heading: "5. 信息使用方式",
        bullets: [
          "提供并维护 Setall 网页控制台、各聊天渠道、定时任务与已授权的工具执行。",
          "完成身份校验与权限控制，并在发邮件或已连接工具中的破坏性操作等高影响动作前请求人工确认。",
          "在开启计费时计量额度并处理订阅账单。",
          "排查故障、防范滥用，并响应你的支持与合规请求。",
        ],
      },
      {
        id: "subprocessors",
        heading: "6. 基础设施与子处理方",
        paragraphs: [
          "我们也按团队统计产品使用情况，了解设置在哪里失败、结果是否送达。这些事件可能包含团队和账号标识、登录和邀请步骤、功能使用、连接和审批结果、文件类别、任务和投递状态、耗时、用量限制及结账步骤。这些产品事件不含消息正文、文件名、搜索词或凭据。产品分析可以独立于 Agent 追踪运行。",
          "我们与受保密和数据保护条款约束的服务商协作，运行托管服务并衡量使用情况。setall.com 会以标准 OpenTelemetry 格式向 PostHog 发送 Agent 运行追踪：内部用户、团队与会话 ID，渠道、模型、token 用量、耗时、状态码，以及网页搜索的查询词、来源链接和简短摘录。不包含对话消息、文件及其他工具的输入输出，链接中的令牌和凭证会在导出前去除："],
        table: {
          headers: ["服务商", "职责"],
          rows: [
            ["Vercel", "应用托管、无服务器运行与边缘分发。"],
            ["Neon / PostgreSQL", "主关系数据库，存储团队数据、渠道状态与加密凭证。"],
            ["Amazon Web Services (S3)", "工作区文件、产物与记忆笔记的加密私有存储。"],
            ["Resend", "发送登录验证码与团队邀请邮件。"],
            ["Stripe", "开启计费后的订阅与支付处理。"],
            ["Dub", "通过合作伙伴链接访问时，网站会用第一方 Cookie 记录这次点击，最长保留 90 天。Dub 会根据推荐信息、账号 ID、注册时间、创建团队和 Stripe 支付记录确认佣金归属。"],
            ["Anthropic（Claude）、OpenAI（GPT）和 Google（Gemini），通过 Vercel AI Gateway 接入；以及 AIsa API", "响应单轮对话所需的模型推理（通过 Vercel AI Gateway）与商业数据查询（通过 AIsa API）。网页聊天每次回复结束后，模型还会读取最近几条消息，建议你下一条可以发什么。"],
            ["OOMOL Connector", "仅在成员主动连接第三方应用时托管其 OAuth 授权。"],
            ["聊天平台（Meta WhatsApp Business Cloud API、Telegram、Slack、Microsoft Teams）", "在你的团队接入的聊天渠道上收发消息。各平台也会按其自身条款和隐私政策处理这些数据。"],
            ["PostHog", "接收 Agent 运行追踪（不含消息正文）和产品分析数据，包括假名化的账号 ID、注册方式和支付信息（账单号、金额、币种和类型）。如果你不是通过 Slack 注册，还会包含注册邮箱。来自 Slack 的邮箱绝不会发送给 PostHog 或广告转化平台。"],
            ["通过 PostHog 对接 Google Ads 或 Meta Ads", "经你允许后，我们用第一方 Cookie 保存广告点击 ID 和到访时间。在到访后的 90 天内，我们可以将你的注册、开通订阅和手动充值关联到这次点击，并向提示中指明的平台回传转化。对于 Meta 广告，Meta Pixel 还可能记录页面浏览和注册。用 Slack 登录或从 Slack 添加 Setall 时创建的账号，不参与广告转化追踪。拒绝不影响使用。"],
          ],
        },
        bullets: ["组织如需为团队使用托管服务签署数据处理协议（DPA），可发信至 privacy@openwaka.com 申请。"],
      },
      {
        id: "retention",
        heading: "7. 数据保留与删除",
        bullets: [
          "Slack 数据与 token：在控制台断开连接或从 Slack 卸载应用时，立即删除加密的 bot token、频道设置、话题缓存和待处理的审核草稿。其余来自 Slack 的工作区数据会在 14 个工作日内自动永久删除，无需发邮件申请。如需立即删除，管理员可以在 /team 删除团队，也可以发信至 privacy@openwaka.com。",
          "AI 记忆：团队、频道、个人和任务记忆保存在加密的私有对象存储中，在团队或成员有效期间保留。Slack 频道记忆会在断开或卸载 Slack 后的 14 个工作日内自动清除。在 /team 删除团队会立即删除该团队的全部记忆，在 /account 删除账号会立即删除你的个人记忆。",
          "Microsoft Teams 数据：管理员在控制台「聊天应用」断开 Teams 时，我们会立即删除与你的 Microsoft 组织的关联、使用名单、消息摘录、未发送的草稿和上传请求。只在 Teams 里移除应用，会停止接收该会话的新消息，但不会断开你的组织。你们与 Setall 的对话、已保存的文件和记忆，以及在 Teams 里用过 Setall 的人的姓名和账号会继续保留，直到被删除或团队被删除。如需我们删除，请发信至 privacy@openwaka.com。",
          "WhatsApp / Telegram 绑定：解绑时立即删除，WhatsApp 线程状态同步清除。",
          "文档中的实时数据：成员发布带有已连接账号实时数据的页面时，我们会保存该成员确认过的字段的最新一份副本，供有权打开页面的人查看。每次更新都会替换这份副本。账号断开、工具设为「询问」或「关闭」、该成员离开团队、页面发布新版本或被删除时，副本会被删除。连续七天未能更新的副本不再显示，并由每日清理任务删除。",
          "工作区文件与对话：在团队账号有效期内保留以便持续协作，临时沙箱产物会定期自动清理。",
          "新用户额度：为防止重复领取新用户额度，我们会保留一个无法还原的标记，不保存邮箱、账号或工作区编号本身。断开应用、删除账号或团队后，这个标记仍会保留。",
          "整账号或团队删除：你可直接在控制台「个人资料」（/account）自助立即永久删除个人账号（多人团队唯一管理员需先转交或删除团队，有活跃订阅需先取消），团队管理员也可在「团队设置」（/team）自助永久删除整个团队，系统会立即清除 Setall 数据库记录、工作区文件、AI 记忆与渠道绑定并触发 Slack 卸载与第三方连接器吊销。若无法登录控制台，也可发信至 privacy@openwaka.com，我们会在 14 个工作日内完成 Slack 工作区数据清理、30 天内完成其余记录清理（法律法规或账单合规要求保留的除外）。已发往 Slack、WhatsApp、Telegram 外部服务器的历史消息无法由 Setall 反向删除。",
        ],
      },
      {
        id: "security",
        heading: "8. 安全措施",
        paragraphs: [
          "全站传输采用 TLS 加密，凭证与对象存储静态加密；Slack、Microsoft Teams、WhatsApp 和 Telegram webhook 均做签名校验；绑定码单次有效且仅存哈希；每轮模型调用前均校验当前团队成员权限。",
        ],
      },
      {
        id: "legal-bases",
        heading: "9. 处理的法律依据（欧洲经济区、英国与瑞士）",
        paragraphs: ["如果你位于欧洲经济区、英国或瑞士，我们基于以下法律依据处理你的个人数据："],
        bullets: [
          "履行合同：创建和运行你的账号与团队，处理你发给 Setall 的消息、文件和任务，在你接入的聊天渠道上回复，以及计费。",
          "正当利益：保障服务安全稳定、防范滥用与欺诈、通过汇总用量改进 Setall，并与你的权利和自由相权衡。",
          "同意：通过 OAuth 连接第三方应用，以及我们请你主动开启的其他可选处理。你可随时断开该应用或联系我们撤回同意，撤回不影响此前已进行的处理。",
          "法定义务：保存账单与税务记录，响应合法的调取要求。",
        ],
      },
      {
        id: "international-transfers",
        heading: "10. 跨境数据传输",
        paragraphs: [
          "AIPay, Inc. 位于美国（1111B South Governors Avenue, Dover, DE 19904, USA），第 6 节所列服务商会在美国及其他国家处理数据。来自欧洲经济区、英国或瑞士的个人数据传输到未获充分性认定的国家时，若接收方已加入欧盟—美国数据隐私框架（含英国、瑞士扩展），我们依据该框架传输；否则采用欧盟委员会标准合同条款（SCC），并在适用时附加英国国际数据传输附录和瑞士修订条款。",
          "如需相关保障措施的副本，可发信至 privacy@openwaka.com 索取。",
        ],
      },
      {
        id: "rights",
        heading: "11. 你的隐私权利（GDPR / CCPA / LGPD）",
        paragraphs: [
          "依据你所在地区的法律（包括欧洲经济区、英国、瑞士、美国加州与巴西），你有权查询、更正、导出或删除个人数据，限制或反对特定处理，并撤回已给出的同意。我们不出售个人数据。",
          "如需行使上述权利，可在控制台 /account 或 /team 直接自助立即删除，或发送邮件至 privacy@openwaka.com，我们会在 30 天内回复处理，处理前可能需要核实你的身份。如请求涉及团队工作区内的内容，我们可能会转交该团队管理员处理。",
          "你也有权向数据保护机构投诉，例如你所在欧盟或欧洲经济区国家的监管机构、英国信息专员办公室（ICO）、瑞士联邦数据保护和信息专员（FDPIC）或巴西国家数据保护局（ANPD）。",
        ],
      },
      {
        id: "contact",
        heading: "12. 变更与联系我们",
        paragraphs: [
          "随着产品迭代我们可能更新本政策，并同步更新页面顶部的「最后更新」日期；若有重大变更，我们会在控制台或通过邮件告知。",
          "AIPay, Inc.（dba AIsa） · 隐私：privacy@openwaka.com · 支持：support@openwaka.com · 网站：https://setall.com",
        ],
      },
    ],
    relatedTitle: "相关页面",
    related: [
      { href: "/terms", label: "服务条款" },
      { href: "/support", label: "帮助与支持" },
      { href: "/channels", label: "打开聊天应用" },
    ],
  },
  "pt-BR": {
    kicker: "Legal",
    title: "Política de Privacidade",
    subtitle:
      "Como a AIPay, Inc. (operando como AIsa) coleta, usa, armazena e exclui dados quando sua equipe usa o serviço hospedado da Setall em setall.com, o app Setall para Slack e a Setall para Microsoft Teams.",
    updated: "Última atualização: 1 de janeiro de 2027",
    tocTitle: "Nesta página",
    sections: [
      {
        id: "scope",
        heading: "1. Visão geral e escopo",
        paragraphs: [
          "Esta Política de Privacidade aplica-se ao serviço hospedado da Setall operado pela AIPay, Inc. (\"AIsa\", \"nós\") em setall.com, incluindo o console web, o app Setall para Slack, a Setall para Microsoft Teams e os canais WhatsApp e Telegram.",
          "A Setall também pode ser auto-hospedada. Em implantações próprias, o administrador da sua organização — e não a AIPay, Inc. — controla os dados do workspace sob sua própria política.",
        ],
      },
      {
        id: "information-we-collect",
        heading: "2. Informações que coletamos",
        bullets: [
          "Conta e equipe: e-mail, nome de exibição, idioma, fuso horário, associações de equipe e função (proprietário, admin ou membro).",
          "Mensagens, arquivos e entregas: solicitações enviadas à Setall, arquivos ou áudios anexados, planilhas/PDFs/documentos gerados, tarefas agendadas e notas de memória salvas a seu pedido.",
          "Integrações e cobrança: estado das conexões OAuth que você autorizar no console e registros de assinatura/créditos via Stripe quando a cobrança estiver ativa.",
          "Sites em que você continua conectado: quando você entra em um site no navegador da Setall e escolhe \"Continuar conectado\", guardamos o estado de login desse site (como cookies) de forma criptografada, mas não a sua senha. Ele é usado apenas nas suas próprias tarefas. Nós o excluímos quando você remove o site, sai da equipe ou fica 30 dias sem usá-lo.",
          "Logs operacionais e de segurança: registros de verificação de webhooks, diagnóstico de erros e métricas necessárias para manter o serviço confiável e seguro.",
        ],
      },
      {
        id: "slack-data-practices",
        heading: "3. Práticas de dados do app para Slack",
        paragraphs: [
          "Quando um administrador instala o app Setall via OAuth, a Setall recebe um bot token restrito àquele workspace e processa apenas os eventos necessários para responder à sua equipe.",
          "Todas as requisições de webhook do Slack passam por verificação de assinatura HMAC v0 com janela de cinco minutos. Requisições sem assinatura válida ou instalação ativa são descartadas.",
          "Solicitamos apenas os escopos de bot listados abaixo:",
        ],
        table: {
          headers: ["Escopo de bot do Slack", "Finalidade"],
          rows: [
            ["app_mentions:read, chat:write, assistant:write", "Receber menções @Setall, mostrar andamento e enviar respostas ou botões de confirmação no tópico ou DM."],
            ["channels:history, groups:history, im:history, mpim:history", "Ler o tópico ou a DM em que um membro da equipe conversa com a Setall ou a menciona. Nos canais em que a Setall está, ela também pode ler mensagens recentes e tópicos anteriores quando um membro pede, inclusive em outro canal em que ela está e que esse membro pode acessar. Canais privados ou compartilhados só podem ser lidos dentro do próprio canal ou em uma DM individual com a Setall. Tarefas agendadas podem ler as mensagens e os arquivos necessários para um relatório que um membro configurou. Um gatilho de eventos que um membro cria e aprova explicitamente recebe as novas mensagens dos canais escolhidos por esse membro, e a Setall age conforme as instruções dele."],
            ["canvases:read, canvases:write", "Ler e editar canvases do Slack dentro das permissões de quem fez o pedido. Criar um canvas a pedido de um membro e compartilhá-lo com a conversa atual ou com quem pediu."],
            ["lists:read, lists:write", "Ler e editar listas do Slack dentro das permissões de quem fez o pedido. Compartilhar novas listas com a conversa atual ou com quem pediu."],
            ["channels:join", "Permitir que um administrador adicione a Setall aos canais públicos selecionados na instalação ou nas configurações de canais do Slack, ou entrar em um canal público quando um membro pede e aprova a ação."],
            ["channels:read, groups:read, im:read, mpim:read", "Encontrar os canais em que a Setall está e que o membro pode acessar, e verificar quem participa de uma conversa antes de a Setall ler ou publicar nela."],
            ["channels:manage, groups:write", "Criar um canal quando um administrador ou proprietário do workspace do Slack pede, respeitando as restrições de criação de canais do workspace, ou convidar membros plenos do workspace para um canal quando um membro pleno pede. As duas ações exigem a aprovação explícita de quem pediu."],
            ["files:read, files:write", "Ler arquivos compartilhados com a Setall, ou um arquivo anterior que um membro pedir, e enviar os arquivos prontos de volta ao Slack."],
            ["mpim:write", "Abrir uma conversa em grupo com você e os colegas que você aprovou."],
            ["reactions:read", "Mostrar as reações com emoji e quem reagiu quando você consultar o histórico de mensagens."],
            ["reactions:write", "Acenar quando alguém entra em um canal, marcar sua mensagem enquanto a Setall trabalha nela e confirmar o !mute."],
            ["search:read.files, search:read.public, search:read.users", "Pesquisar mensagens e arquivos públicos e identificar os autores. A Setall usa os resultados apenas para responder à sua pergunta e não os armazena."],
            ["users:read, users:read.email", "Identificar o remetente, associar um e-mail verificado a um membro da equipe na Setall, encontrar colegas por nome ou e-mail (inclusive membros plenos que nunca falaram com a Setall) e reconhecer convidados, bots e pessoas de outros workspaces. Ao adicionar a Setall pelo Slack, criar sua conta ou fazer seu login com seu nome, e-mail e fuso horário do Slack. Ao fazer login com o Slack, confirmar que você é membro pleno de um workspace conectado e adicionar você à equipe dele na Setall. A associação por e-mail acontece nos nossos servidores. Por padrão, os e-mails dos membros não são incluídos nos prompts dos modelos de IA; isso só acontece quando alguém pede à Setall para procurar um colega, ou para administradores da equipe quando a Setall responde sobre como ela funciona, verifica permissões ou informa o contato de administradores. Nunca usamos e-mails vindos do Slack para marketing, e-mails de boas-vindas não solicitados ou rastreamento de conversões de anúncios ou de análise."],
          ],
        },
        bullets: [
          "Armazenamento criptografado: o bot token do Slack é criptografado em repouso no banco PostgreSQL.",
          "Isolamento por equipe: dados, arquivos e sessões do Slack ficam restritos à equipe conectada e nunca são compartilhados com outras equipes.",
          "Sem treino de modelos: não vendemos dados do Slack. Suas mensagens e seus arquivos do Slack não usamos para treinar nenhum modelo de IA.",
          "Cache de tópicos e canais do Slack: a Setall guarda em cache até 50 mensagens por tópico de que participa, incluindo o texto e os metadados de arquivos disponíveis. Uma entrada com no máximo uma mensagem expira 7 dias após a última atualização, a menos que a Setall tenha carregado o tópico completo do Slack. Tópicos carregados por completo e entradas com mais de uma mensagem expiram 30 dias após a última atualização. Para canais em que a Setall entrou, ela também mantém um cache criptografado de até 20 mensagens recentes no topo do canal (com metadados de arquivos e contagem de respostas) por 24 horas, para preservar o contexto durante limites de taxa do Slack; edições e exclusões atualizam esse cache, e entrar novamente, desconectar ou desinstalar o Slack o limpa imediatamente.",
          "Rascunhos de revisão para canais externos: rascunhos, arquivos preparados e referências a novos Docs para revisão no Slack Connect ou em canais externos são guardados separadamente. Os botões de revisão expiram após 24 horas. Depois disso, uma limpeza agendada em segundo plano remove automaticamente os rascunhos expirados, os arquivos preparados e os Docs de revisão não publicados.",
          "Desconexão e desinstalação: desconectar o Slack em Apps de mensagem, ou um evento de desinstalação (app_uninstalled) ou revogação (tokens_revoked) do Slack, exclui imediatamente o bot token criptografado, as políticas de canais, o cache de tópicos e os rascunhos de revisão externa pendentes. Ao desconectar pelo console, também tentamos desinstalar o app no Slack. Em seguida, excluímos de forma automática e permanente os demais dados do workspace originados do Slack (histórico de conversas do Slack, gatilhos de eventos de canais do Slack, membros provisórios que só existem no Slack e memória dos canais do Slack) em até 14 dias úteis, sem necessidade de pedido por e-mail. Reconectar o mesmo workspace antes disso cancela a exclusão agendada. Se você conectar outro workspace, os registros de conversa que não pudermos associar ao workspace anterior são excluídos em até 14 dias úteis após a desconexão do novo. Para exclusão imediata, um administrador pode excluir a equipe em /team, ou escreva para privacy@openwaka.com.",
        ],
      },
      {
        id: "other-channels",
        heading: "4. Microsoft Teams, WhatsApp, Telegram e chat na web",
        bullets: [
          "Microsoft Teams, dados da conta: um administrador conecta sua organização da Microsoft a uma equipe da Setall. Guardamos o ID da organização e quem fez a conexão. De quem usa a Setall, a Microsoft nos informa nome, e-mail, nome de login e ID de usuário. Em canais e chats em grupo, a Setall também verifica a lista de membros para confirmar quem pode ler as respostas.",
          "Microsoft Teams, mensagens e arquivos: a Setall recebe o que você envia a ela em um chat privado. Em uma equipe ou chat em grupo onde foi instalada com consentimento, ela recebe todas as mensagens novas, inclusive as que não a mencionam, para poder responder à continuação da conversa. Para ter contexto, guarda trechos criptografados de até 20 mensagens recentes por conversa durante 24 horas. Ela só lê mensagens anteriores, ou arquivos compartilhados em um canal ou chat em grupo, quando um membro pede ou quando uma automação criada por um membro precisa deles. Um membro também pode criar uma automação que recebe as mensagens novas de um canal que ele escolher. Não usamos mensagens nem arquivos do Teams para treinar modelos de IA.",
          "Chat na web: conversas privadas 1:1 por membro autenticado em cada equipe.",
          "Telegram: apenas chats privados 1:1 vinculados por código /start único com hash válido por 10 minutos; desvincular encerra o vínculo e a sessão imediatamente.",
          "WhatsApp: chats privados 1:1 pela API Cloud do WhatsApp Business (Meta), vinculados por código único. Desvincular ou mudar de equipe apaga o histórico salvo do WhatsApp. Seguindo as regras da Meta para provedores de IA, o chat de IA no WhatsApp atende números da UE, EEE, Brasil e Turquia, e envios agendados respeitam a janela de 24 horas do WhatsApp.",
        ],
      },
      {
        id: "how-we-use",
        heading: "5. Como usamos as informações",
        bullets: [
          "Operar e manter o console web, os apps de mensagem, as tarefas agendadas e as ferramentas conectadas.",
          "Autenticar usuários, aplicar permissões de equipe e exigir confirmação humana explícita antes de ações externas de alto impacto ou destrutivas (como enviar e-mails ou alterações destrutivas em ferramentas conectadas).",
          "Medir créditos e processar assinaturas quando a cobrança estiver ativada.",
          "Garantir confiabilidade, prevenir abuso e responder a solicitações de suporte ou legais.",
        ],
      },
      {
        id: "subprocessors",
        heading: "6. Provedores e subprocessadores",
        paragraphs: [
          "Também medimos o uso do produto por equipe para entender onde a configuração falha e se os resultados chegam às pessoas. Esses eventos podem incluir IDs de equipe e conta, etapas de login e convite, uso de recursos, resultados de conexões e aprovações, categorias de arquivos, estado de tarefas e entregas, duração, limites de uso e etapas de pagamento. Esses eventos de produto não incluem o texto das mensagens, nomes de arquivos, termos de busca nem credenciais. A análise do produto pode funcionar independentemente dos rastros do agente.",
          "Trabalhamos com provedores sujeitos a obrigações contratuais de confidencialidade e proteção de dados para operar o serviço hospedado e medir seu uso. O setall.com envia rastros de execução do agente ao PostHog no formato padrão OpenTelemetry: IDs internos de usuário, equipe e conversa, canal, modelo, uso de tokens, tempos, códigos de status e as consultas de busca na web com links de origem e trechos curtos. Mensagens da conversa, arquivos e entradas e saídas de outras ferramentas não são incluídos, e tokens e credenciais são removidos dos links antes do envio:"],
        table: {
          headers: ["Provedor", "Função"],
          rows: [
            ["Vercel", "Hospedagem da aplicação, runtime serverless e entrega em borda."],
            ["Neon / PostgreSQL", "Banco de dados relacional para contas, estado dos canais e credenciais criptografadas."],
            ["Amazon Web Services (S3)", "Armazenamento privado criptografado de arquivos, entregas e notas de memória."],
            ["Resend", "Envio de códigos de login e convites de equipe por e-mail."],
            ["Stripe", "Cobrança de assinaturas e pagamentos (quando ativado)."],
            ["Dub", "Ao acessar um link de parceiro, um cookie próprio registra o clique por até 90 dias. A Dub usa os dados da indicação, o ID da sua conta, a data de cadastro, a criação da equipe e os pagamentos da Stripe para atribuir comissões."],
            ["Anthropic (Claude), OpenAI (GPT) e Google (Gemini) via Vercel AI Gateway, e API AIsa", "Inferência de modelos pelo Vercel AI Gateway e consultas de dados comerciais pela API AIsa, solicitadas na conversa. Depois de uma resposta no chat na web, um modelo também lê as mensagens mais recentes para sugerir a próxima."],
            ["OOMOL Connector", "Gestão de tokens OAuth apenas para integrações que o membro conectar explicitamente."],
            ["Plataformas de mensagens (API Cloud do WhatsApp Business da Meta, Telegram, Slack, Microsoft Teams)", "Entregam as mensagens nos canais de chat que sua equipe vincular. Cada plataforma também trata esses dados conforme seus próprios termos e política de privacidade."],
            ["PostHog", "Rastros de execução do agente (sem o conteúdo das mensagens) e análise de uso, incluindo IDs de conta pseudônimos, método de cadastro e dados de pagamento (ID da fatura, valor, moeda e tipo). Se você se cadastrar fora do Slack, o e-mail de cadastro também é incluído. E-mails vindos do Slack nunca são enviados ao PostHog nem a plataformas de conversão de anúncios."],
            ["Google Ads ou Meta Ads via PostHog", "Com sua permissão, um cookie próprio salva o ID do clique no anúncio e o horário da visita. Por até 90 dias, podemos associar seu cadastro, nova assinatura e recargas manuais ao anúncio e enviar essas conversões à plataforma indicada no aviso. No caso da Meta, o Pixel também pode registrar visualizações e cadastro. Contas criadas ao entrar com o Slack ou ao adicionar a Setall pelo Slack ficam fora do rastreamento de conversões de anúncios. Recusar não afeta seu acesso."],
          ],
        },
        bullets: [
          "Organizações que precisarem de um acordo de processamento de dados (DPA) para o uso do serviço hospedado pela equipe podem solicitá-lo em privacy@openwaka.com.",
        ],
      },
      {
        id: "retention",
        heading: "7. Retenção e exclusão de dados",
        bullets: [
          "Dados e tokens do Slack: o bot token criptografado, as políticas de canais, o cache de tópicos e os rascunhos de revisão pendentes são excluídos imediatamente ao desconectar no console ou desinstalar no Slack. Os demais dados do workspace originados do Slack são excluídos de forma automática e permanente em até 14 dias úteis, sem necessidade de pedido por e-mail. Para exclusão imediata, um administrador pode excluir a equipe em /team, ou escreva para privacy@openwaka.com.",
          "Memória de IA: as notas de memória da organização, dos canais, pessoais e de tarefas ficam em armazenamento de objetos privado e criptografado enquanto a equipe ou o membro estiver ativo. A memória dos canais do Slack é excluída automaticamente em até 14 dias úteis após desconectar ou desinstalar o Slack. Excluir uma equipe em /team apaga imediatamente toda a memória dela, e excluir sua conta em /account apaga imediatamente sua memória pessoal.",
          "Dados do Microsoft Teams: quando um administrador desconecta o Teams em Apps de mensagem, excluímos imediatamente o vínculo com sua organização da Microsoft, as listas de acesso, os trechos de mensagens, os rascunhos não enviados e os pedidos de envio de arquivos. Remover o app no Teams interrompe as novas mensagens daquele chat, mas não desconecta sua organização. As conversas com a Setall, os arquivos salvos, a memória e os nomes e contas de quem usou a Setall no Teams permanecem até serem excluídos ou até a exclusão da equipe. Para pedir a exclusão, escreva para privacy@openwaka.com.",
          "Vínculos de WhatsApp e Telegram: excluídos imediatamente ao desvincular; o histórico de tópicos do WhatsApp é limpo automaticamente.",
          "Dados ao vivo em Docs: quando um membro publica uma página com dados ao vivo de uma conta conectada, guardamos a cópia mais recente dos campos que esse membro aprovou, para que a página possa mostrá-los a quem tem acesso. Cada atualização substitui a cópia. Ela é excluída quando a conta é desconectada, a ferramenta passa para Perguntar ou Desativar, esse membro sai da equipe ou a página recebe uma nova versão ou é excluída. Após sete dias sem atualização, ela deixa de ser exibida e uma limpeza diária a exclui.",
          "Arquivos e conversas: mantidos enquanto a conta da equipe estiver ativa, com limpeza automática de artefatos temporários de sandbox.",
          "Créditos de novos usuários: para evitar resgates repetidos, guardamos uma marca irreversível do e-mail, login, workspace ou conta de chat que os recebeu, e não o e-mail, a conta ou o ID do workspace em si. Ela permanece depois que você desconecta um app ou exclui sua conta ou equipe.",
          "Exclusão completa de conta ou equipe: você pode excluir imediatamente e de forma permanente sua conta em /account (após transferir ou encerrar equipes com outros membros onde seja o único administrador e cancelar assinaturas ativas) ou excluir uma equipe que administra em /team. A exclusão pelo console apaga imediatamente registros do Setall, arquivos do workspace, memória de IA, vínculos de canais e aciona a desinstalação do Slack e revogação de conectores. Se não puder entrar na conta, envie um e-mail para privacy@openwaka.com e concluiremos em até 14 dias úteis para dados de workspaces do Slack e em até 30 dias para demais registros (salvo retenções legais ou fiscais). Mensagens já entregues aos servidores do Slack, Microsoft Teams, WhatsApp ou Telegram não podem ser apagadas retroativamente pelo Setall.",
        ],
      },
      {
        id: "security",
        heading: "8. Segurança",
        paragraphs: [
          "Usamos criptografia TLS em trânsito, criptografia em repouso para credenciais e armazenamento de objetos, validação de assinatura em webhooks do Slack, Microsoft Teams, WhatsApp e Telegram, códigos de vínculo com hash e verificação de permissão em cada turno.",
        ],
      },
      {
        id: "legal-bases",
        heading: "9. Bases legais do tratamento (EEE, Reino Unido e Suíça)",
        paragraphs: ["Se você estiver no Espaço Econômico Europeu, no Reino Unido ou na Suíça, tratamos seus dados pessoais com base em:"],
        bullets: [
          "Execução de contrato: criar e manter sua conta e equipe, processar as mensagens, arquivos e tarefas que você envia à Setall, responder nos canais de chat que você vincular e cobrar.",
          "Legítimo interesse: manter o serviço seguro e confiável, prevenir abuso e fraude e entender o uso agregado para melhorar a Setall, sempre ponderado com seus direitos e liberdades.",
          "Consentimento: conectar apps de terceiros via OAuth e qualquer tratamento opcional que pedirmos que você ative. Você pode retirar o consentimento a qualquer momento desconectando o app ou falando conosco, sem afetar o tratamento feito antes.",
          "Obrigação legal: manter registros fiscais e de cobrança e atender a solicitações legais.",
        ],
      },
      {
        id: "international-transfers",
        heading: "10. Transferências internacionais de dados",
        paragraphs: [
          "A AIPay, Inc. está sediada nos Estados Unidos (1111B South Governors Avenue, Dover, DE 19904, USA), e os provedores listados na Seção 6 tratam dados nos Estados Unidos e em outros países. Quando dados pessoais do EEE, do Reino Unido ou da Suíça são transferidos para um país sem decisão de adequação, usamos o EU-U.S. Data Privacy Framework e suas extensões para o Reino Unido e a Suíça quando o destinatário é certificado e, nos demais casos, as Cláusulas Contratuais Padrão da Comissão Europeia, com o Adendo de Transferência Internacional do Reino Unido e os ajustes suíços quando aplicáveis.",
          "Você pode solicitar uma cópia das salvaguardas aplicáveis em privacy@openwaka.com.",
        ],
      },
      {
        id: "rights",
        heading: "11. Seus direitos de privacidade (LGPD, GDPR e CCPA)",
        paragraphs: [
          "Conforme a legislação aplicável (incluindo LGPD no Brasil, GDPR na UE e no EEE, as leis do Reino Unido e da Suíça e CCPA na Califórnia), você pode solicitar acesso, correção, portabilidade ou exclusão de seus dados pessoais, limitar ou se opor a determinados tratamentos e retirar um consentimento dado. Não vendemos informações pessoais.",
          "Para exercer seus direitos, use a exclusão imediata no console em /account ou /team, ou escreva para privacy@openwaka.com. Respondemos em até 30 dias e podemos pedir que você confirme sua identidade antes. Se o pedido envolver conteúdo do workspace de uma equipe, podemos encaminhá-lo ao administrador dessa equipe.",
          "Você também pode apresentar reclamação a uma autoridade de proteção de dados, como a ANPD no Brasil, a autoridade de controle do seu país na UE ou no EEE, o ICO no Reino Unido ou o FDPIC na Suíça.",
        ],
      },
      {
        id: "contact",
        heading: "12. Alterações e contato",
        paragraphs: [
          "Podemos atualizar esta política conforme o produto evolui, atualizando a data no topo da página e avisando sobre mudanças relevantes.",
          "AIPay, Inc. (dba AIsa) · Privacidade: privacy@openwaka.com · Suporte: support@openwaka.com · Site: https://setall.com",
        ],
      },
    ],
    relatedTitle: "Páginas relacionadas",
    related: [
      { href: "/terms", label: "Termos de Serviço" },
      { href: "/support", label: "Ajuda e Suporte" },
      { href: "/channels", label: "Abrir Apps de mensagem" },
    ],
  },
};

/** German uses the English original unchanged: legal text is not machine-translated (needs review by counsel). */
const PRIVACY: Record<Locale, InfoDocument> = { ...PRIVACY_TRANSLATED, de: PRIVACY_TRANSLATED.en };

const TERMS_TRANSLATED: Record<Exclude<Locale, "de">, InfoDocument> = {
  en: {
    kicker: "Legal",
    title: "Terms of Service",
    subtitle:
      "Terms governing access to and use of the hosted Setall service at setall.com operated by AIPay, Inc. (dba AIsa).",
    updated: "Last updated: December 26, 2026",
    tocTitle: "On this page",
    sections: [
      {
        id: "acceptance",
        heading: "1. Acceptance & Scope",
        paragraphs: [
          "These Terms of Service (\"Terms\") form an agreement between AIPay, Inc. (dba \"AIsa\", \"we\", \"us\") and you or the organization you represent (\"you\") governing your use of the hosted Setall service at setall.com, including the web console, the Setall Slack App and Setall for Microsoft Teams.",
          "These Terms supplement the AIsa Services Agreement (available at https://aisa.one/legal/terms-of-service). If you self-host the open-source Setall software on your own infrastructure, your use of the source code is governed by the repository license rather than these hosted service terms.",
        ],
      },
      {
        id: "accounts",
        heading: "2. Accounts & Team Administration",
        bullets: [
          "You must provide an accurate, verified email address and keep your sign-in credentials secure.",
          "If you create a team or connect a workspace channel (such as Slack or Microsoft Teams), you represent that you have the authority to bind your organization and authorize Setall to access that workspace.",
          "Team administrators are responsible for managing member invitations, roles, connected chat apps, and third-party integrations for their team.",
        ],
      },
      {
        id: "chat-apps",
        heading: "3. Chat Apps & Third-Party Connectors",
        paragraphs: [
          "Setall integrates with third-party messaging platforms (Slack, Microsoft Teams, WhatsApp, Telegram) and external tools you choose to connect. Your use of those third-party services remains subject to their respective terms and policies.",
          "An administrator may disconnect Slack at any time from Chat apps (which immediately removes Setall's stored bot token and attempts to uninstall the app from Slack) or directly from Slack workspace app settings to confirm removal and revoke workspace access. An administrator may also disconnect Microsoft Teams from Chat apps and remove the Setall app in Teams.",
        ],
      },
      {
        id: "customer-data",
        heading: "4. Your Data & Outputs",
        bullets: [
          "You retain all rights to the messages, files, and business data you submit to Setall, as well as the reports, spreadsheets, and deliverables generated for your team.",
          "You grant us only the limited license necessary to host, process, and transmit your data to deliver the Setall service and fulfill your team's requests.",
          "We do not use your workspace content or Slack messages to train any AI models.",
        ],
      },
      {
        id: "acceptable-use",
        heading: "5. Acceptable Use",
        bullets: [
          "Do not use Setall to violate laws, infringe third-party rights, distribute malware or spam, or bypass security and rate-limit controls.",
          "Do not submit payment card numbers, government IDs, or regulated health records unless explicitly authorized in a separate written agreement.",
          "Review AI-generated outputs and external action confirmations before approving outward messages, emails, or changes to production systems.",
        ],
      },
      {
        id: "billing",
        heading: "6. Credits & Billing",
        paragraphs: [
          "Where paid plans or usage credits apply, fees are displayed in the console and processed via Stripe. Credits are consumed by model turns and paid data tools executed on your team's behalf. You can manage or cancel subscriptions in Billing at any time.",
        ],
      },
      {
        id: "disclaimers",
        heading: "7. Disclaimers & Limitation of Liability",
        paragraphs: [
          "The hosted Setall service is provided \"as is\" and \"as available.\" AI outputs may occasionally contain inaccuracies; you remain responsible for verifying important business, financial, or legal decisions.",
          "To the maximum extent permitted by law, AIPay, Inc. will not be liable for indirect, incidental, special, consequential, or lost-profit damages, and our total aggregate liability under these Terms will not exceed the fees you paid to us for the hosted Setall service in the twelve months preceding the claim (or USD $100 if you used the service free of charge).",
        ],
      },
      {
        id: "termination",
        heading: "8. Suspension & Termination",
        paragraphs: [
          "You may stop using Setall and disconnect your chat apps at any time. We may suspend or terminate access if required by law, to protect the service from abuse, or for material breach of these Terms. Data deletion requests are handled per our Privacy Policy.",
        ],
      },
      {
        id: "contact",
        heading: "9. Changes & Contact",
        paragraphs: [
          "We may update these Terms from time to time by posting a revised version on this page with an updated date. Continued use after changes take effect constitutes acceptance.",
          "AIPay, Inc. (dba AIsa) · Email: support@openwaka.com · Website: https://setall.com",
        ],
      },
    ],
    relatedTitle: "Related pages",
    related: [
      { href: "/privacy", label: "Privacy Policy" },
      { href: "/support", label: "Help & Support" },
      { href: "/channels", label: "Open Chat apps" },
    ],
  },
  zh: {
    kicker: "法律条款",
    title: "服务条款",
    subtitle: "规范你和团队使用由 AIPay, Inc.（AIsa）在 setall.com 上运营的托管版 Setall 服务。",
    updated: "最后更新：2026 年 12 月 26 日",
    tocTitle: "本页目录",
    sections: [
      {
        id: "acceptance",
        heading: "1. 接受与适用范围",
        paragraphs: [
          "本服务条款（下称「本条款」）构成你或你所代表的组织与 AIPay, Inc.（以「AIsa」名义运营）之间关于使用 setall.com 托管版 Setall 服务（含网页控制台、Setall Slack 应用与 Microsoft Teams 版 Setall）的协议。",
          "本条款补充《AIsa 服务协议》（https://aisa.one/legal/terms-of-service）。如果你自行托管开源版 Setall，源代码的使用受仓库开源协议约束，不适用本托管服务条款。",
        ],
      },
      {
        id: "accounts",
        heading: "2. 账号与团队管理",
        bullets: [
          "你需使用真实、已验证的邮箱并妥善保管登录凭证。",
          "当你创建团队或接入 Slack、Microsoft Teams 等工作区渠道时，你确认自己有权代表所属组织授权 Setall 访问该工作区。",
          "团队管理员负责管理成员邀请、权限角色、已连接的聊天应用以及第三方工具授权。",
        ],
      },
      {
        id: "chat-apps",
        heading: "3. 聊天应用与第三方集成",
        paragraphs: [
          "Setall 可连接 Slack、Microsoft Teams、WhatsApp、Telegram 及你主动授权的第三方工具；你对这些第三方平台的使用同时受其各自条款约束。",
          "管理员可随时在控制台「聊天应用 → Slack → 管理」点击「断开连接」（立即删除 Setall 保存的 bot token 并尝试从 Slack 卸载），或直接在 Slack 工作区应用设置中确认卸载并收回访问权限。管理员也可以在「聊天应用」断开 Microsoft Teams，并在 Teams 中移除 Setall 应用。",
        ],
      },
      {
        id: "customer-data",
        heading: "4. 数据权属与产出",
        bullets: [
          "你保留对自己提交给 Setall 的消息、文件和业务数据，以及 Setall 为你生成的报告、表格和产物的全部权利。",
          "你仅授予我们为托管、处理和传输数据以交付服务所必需的有限许可。",
          "我们不会使用你的工作区内容或 Slack 消息来训练任何 AI 模型。",
        ],
      },
      {
        id: "acceptable-use",
        heading: "5. 合规使用规范",
        bullets: [
          "不得利用 Setall 违法违规、侵犯第三方权益、发送垃圾信息或恶意代码，或绕过安全与限流控制。",
          "未经另行书面协议明确授权，请勿提交银行卡敏感数据、政府证件号或受监管的医疗隐私记录。",
          "在批准 Setall 对外发邮件或改动外部业务系统前，请核对 AI 生成的内容与确认卡片。",
        ],
      },
      {
        id: "billing",
        heading: "6. 额度与计费",
        paragraphs: [
          "涉及付费套餐或用量额度时，费用在控制台清晰展示并由 Stripe 结算。额度按实际对话轮次和付费数据工具消耗；你可随时在账单页面管理或取消订阅。",
        ],
      },
      {
        id: "disclaimers",
        heading: "7. 免责声明与责任限制",
        paragraphs: [
          "托管版 Setall 按「现状」及「可用」基础提供。AI 输出可能偶有偏差，重要商业、财务或法律决策仍需由你复核确认。",
          "在法律允许的最大范围内，AIPay, Inc. 不对间接、附带、特殊或利润损失承担责任；我们在本条款下的累计赔偿上限不超过你在索赔前十二个月内为托管版 Setall 实际支付的费用（免费使用情形下不超过 100 美元）。",
        ],
      },
      {
        id: "termination",
        heading: "8. 暂停与终止",
        paragraphs: [
          "你可随时停止使用并断开聊天应用。若因法律要求、防范滥用或严重违反本条款，我们可能暂停或终止访问。数据删除按《隐私政策》执行。",
        ],
      },
      {
        id: "contact",
        heading: "9. 条款变更与联系方式",
        paragraphs: [
          "我们可能适时更新本条款并在页面顶部更新日期；变更生效后继续使用即视为同意。",
          "AIPay, Inc.（dba AIsa） · 邮箱：support@openwaka.com · 网站：https://setall.com",
        ],
      },
    ],
    relatedTitle: "相关页面",
    related: [
      { href: "/privacy", label: "隐私政策" },
      { href: "/support", label: "帮助与支持" },
      { href: "/channels", label: "打开聊天应用" },
    ],
  },
  "pt-BR": {
    kicker: "Legal",
    title: "Termos de Serviço",
    subtitle:
      "Termos que regem o acesso e uso do serviço hospedado da Setall em setall.com, operado pela AIPay, Inc. (AIsa).",
    updated: "Última atualização: 26 de dezembro de 2026",
    tocTitle: "Nesta página",
    sections: [
      {
        id: "acceptance",
        heading: "1. Aceitação e escopo",
        paragraphs: [
          "Estes Termos de Serviço (\"Termos\") constituem um acordo entre a AIPay, Inc. (\"AIsa\", \"nós\") e você ou a organização que você representa (\"você\") para uso do serviço hospedado da Setall em setall.com, incluindo o console web, o app Setall para Slack e a Setall para Microsoft Teams.",
          "Estes Termos complementam o AIsa Services Agreement (https://aisa.one/legal/terms-of-service). Caso você auto-hospede o código aberto da Setall em sua própria infraestrutura, aplica-se a licença do repositório.",
        ],
      },
      {
        id: "accounts",
        heading: "2. Contas e administração de equipe",
        bullets: [
          "Forneça um e-mail válido e verificado e mantenha seu acesso protegido.",
          "Ao criar uma equipe ou conectar um canal de workspace (como o Slack ou o Microsoft Teams), você declara ter autorização para vincular sua organização e aprovar o acesso da Setall.",
          "Administradores são responsáveis por convites, permissões, apps de mensagem conectados e integrações de terceiros da equipe.",
        ],
      },
      {
        id: "chat-apps",
        heading: "3. Apps de mensagem e integrações",
        paragraphs: [
          "A Setall conecta-se a plataformas de terceiros (Slack, Microsoft Teams, WhatsApp, Telegram) e ferramentas externas autorizadas por você, sujeitas aos termos de cada provedor.",
          "Um administrador pode desconectar o Slack a qualquer momento em Apps de mensagem (removendo imediatamente o bot token salvo pela Setall e tentando desinstalar o app no Slack) ou diretamente nas configurações de apps do Slack para confirmar a remoção e revogar o acesso. Um administrador também pode desconectar o Microsoft Teams em Apps de mensagem e remover o app Setall no Teams.",
        ],
      },
      {
        id: "customer-data",
        heading: "4. Seus dados e entregas",
        bullets: [
          "Você mantém a titularidade sobre mensagens, arquivos e dados enviados à Setall, bem como sobre relatórios, planilhas e entregas geradas para sua equipe.",
          "Você nos concede apenas a licença limitada necessária para hospedar, processar e entregar o serviço.",
          "Não usamos o conteúdo do seu workspace nem mensagens do Slack para treinar nenhum modelo de IA.",
        ],
      },
      {
        id: "acceptable-use",
        heading: "5. Uso aceitável",
        bullets: [
          "Não utilize a Setall para atividades ilegais, violação de direitos de terceiros, envio de spam/malware ou tentativa de burlar limites e controles de segurança.",
          "Não envie dados de cartão de pagamento, documentos governamentais sensíveis ou prontuários médicos regulados sem acordo escrito específico.",
          "Revise as respostas geradas por IA e cartões de confirmação antes de aprovar envios externos ou alterações em sistemas.",
        ],
      },
      {
        id: "billing",
        heading: "6. Créditos e cobrança",
        paragraphs: [
          "Quando planos pagos ou créditos estiverem ativos, os valores aparecem no console e são processados via Stripe. Você pode gerenciar ou cancelar sua assinatura na página de cobrança a qualquer momento.",
        ],
      },
      {
        id: "disclaimers",
        heading: "7. Isenções e limitação de responsabilidade",
        paragraphs: [
          "O serviço hospedado é fornecido \"no estado em que se encontra\" e \"conforme disponível\". Respostas de IA podem conter imprecisões; você permanece responsável por validar decisões críticas de negócio.",
          "Na extensão máxima permitida em lei, a AIPay, Inc. não responde por danos indiretos ou lucros cessantes, e nossa responsabilidade total acumulada limita-se ao valor pago por você pelo serviço hospedado da Setall nos 12 meses anteriores ao evento (ou US$ 100 em uso gratuito).",
        ],
      },
      {
        id: "termination",
        heading: "8. Suspensão e encerramento",
        paragraphs: [
          "Você pode deixar de usar a Setall e desconectar seus canais a qualquer momento. Podemos suspender ou encerrar o acesso por exigência legal, prevenção de abuso ou violação material destes Termos. Exclusões de dados seguem nossa Política de Privacidade.",
        ],
      },
      {
        id: "contact",
        heading: "9. Alterações e contato",
        paragraphs: [
          "Podemos atualizar estes Termos periodicamente, atualizando a data no topo desta página. O uso contínuo após a vigência implica aceitação.",
          "AIPay, Inc. (dba AIsa) · E-mail: support@openwaka.com · Site: https://setall.com",
        ],
      },
    ],
    relatedTitle: "Páginas relacionadas",
    related: [
      { href: "/privacy", label: "Política de Privacidade" },
      { href: "/support", label: "Ajuda e Suporte" },
      { href: "/channels", label: "Abrir Apps de mensagem" },
    ],
  },
};

/** German uses the English original unchanged: legal text is not machine-translated (needs review by counsel). */
const TERMS: Record<Locale, InfoDocument> = { ...TERMS_TRANSLATED, de: TERMS_TRANSLATED.en };

const SUPPORT: Record<Locale, InfoDocument> = {
  en: {
    kicker: "Support",
    title: "Help & Support",
    subtitle:
      "Find setup instructions for Slack, Telegram and WhatsApp, troubleshoot a connection or contact support. You can get help without signing in.",
    tocTitle: "On this page",
    contactCard: {
      title: "Email support",
      body: "Include your workspace name, what happened and any error ID you saw.",
      emailLabel: SUPPORT_EMAIL,
      sla: "We usually reply within 1–2 business days, Monday through Friday.",
      ctaLabel: "Open Chat apps",
      ctaHref: "/channels",
    },
    sections: [
      {
        id: "install-slack",
        heading: "1. Connect Setall to Slack",
        paragraphs: [
          "New to Setall? Select Add to Slack on the Slack page (/slack) and approve it in Slack. Setall creates your account and team and connects the workspace.",
          "Each Slack workspace can connect to one Setall team. If you already have a team, an admin can set up the connection in three steps.",
        ],
        steps: [
          {
            title: "Sign in to setall.com",
            body: "Open the Setall console and create or select your team.",
          },
          {
            title: "Connect your workspace",
            body: "In Chat apps (/channels), select Add to Slack. Review the permissions in Slack and approve the connection.",
          },
          {
            title: "Start chatting",
            body: "In Chat apps, select Open chat next to Slack to send Setall a direct message. To ask in a channel, invite Setall to the channel and mention @Setall.",
          },
        ],
      },
      {
        id: "troubleshooting",
        heading: "2. Troubleshooting Slack",
        qa: [
          {
            q: "Why isn’t Setall replying in my channel?",
            a: "Enter /invite @Setall in the channel to invite Setall. Then check that your workspace is still connected at setall.com/channels.",
          },
          {
            q: "How does Setall match Slack members to my Setall team?",
            a: "Setall checks for a team member with the same verified Slack email. If there’s no match, a full workspace member can join the team by sending a DM or mentioning @Setall. Guests need a matching team account. Bots, deleted accounts and users from other workspaces can’t start a request.",
          },
          {
            q: "How do I disconnect Slack and remove stored tokens?",
            a: "A team admin can open Chat apps (setall.com/channels), select Manage next to Slack, then Disconnect. Setall immediately deletes the encrypted bot token, channel policies, thread cache and pending review drafts, and tries to uninstall the Slack app. You can check or remove the app in Slack’s workspace settings. The remaining Slack-sourced data is deleted automatically within 14 business days, so you don’t need to email us. For immediate deletion, an admin can delete the team at setall.com/team, or email privacy@openwaka.com.",
          },
          {
            q: "My workspace says it is already connected to another team.",
            a: "One Slack workspace can connect to one Setall team at a time. Disconnect it from the existing team first, or email support@openwaka.com if you need help locating the previous admin.",
          },
        ],
      },
      {
        id: "other-channels",
        heading: "3. Connecting Telegram and WhatsApp",
        bullets: [
          "To connect Telegram, select Connect next to Telegram in Chat apps (/channels), then tap Start in Telegram within 10 minutes. Use Open chat to start a conversation. To disconnect, select Manage, then Disconnect.",
          "To connect WhatsApp, select Connect next to WhatsApp in Chat apps (/channels) and send the one-time code to the business number. Disconnecting (Manage, then Disconnect) deletes the WhatsApp history stored by Setall. Under Meta’s rules, AI chat is available for numbers from Brazil, Türkiye, the EU and the EEA. Automation results can only arrive within 24 hours of your last message.",
        ],
      },
      {
        id: "data-and-security",
        heading: "4. Security, Privacy & Data Deletion",
        paragraphs: [
          "Need to report a security issue or request deletion of your team's data? Email support@openwaka.com with your team name and verified admin email. We acknowledge security reports promptly. We complete data deletion requests within 14 business days for Slack workspace data and within 30 days for all other records.",
          "You can also reach AIsa directly at https://aisa.one/contact.",
        ],
      },
    ],
    relatedTitle: "Related pages",
    related: [
      { href: "/delete-account", label: "Delete your account" },
      { href: "/privacy", label: "Privacy Policy" },
      { href: "/terms", label: "Terms of Service" },
      { href: "/channels", label: "Open Chat apps" },
    ],
  },
  zh: {
    kicker: "帮助与支持",
    title: "帮助与支持",
    subtitle: "查看 Slack、Telegram 和 WhatsApp 的接入步骤，排查连接问题，或直接联系我们。查阅帮助和联系支持都无需登录。",
    tocTitle: "本页目录",
    contactCard: {
      title: "邮件联系我们",
      body: "请在邮件里写明工作区名称和遇到的问题。如果看到错误编号，也请一并附上。",
      emailLabel: SUPPORT_EMAIL,
      sla: "我们通常会在 1 至 2 个工作日内回复，工作日为周一至周五。",
      ctaLabel: "打开聊天应用",
      ctaHref: "/channels",
    },
    sections: [
      {
        id: "install-slack",
        heading: "1. 将 Setall 接入 Slack",
        paragraphs: [
          "第一次用 Setall？在 Slack 页面（/slack）点击「添加到 Slack」，再到 Slack 里批准。Setall 会为你创建账号和团队，并接入工作区。",
          "每个 Slack 工作区一次只能连接一个 Setall 团队。如果已经有团队，管理员可以按以下三步完成接入。",
        ],
        steps: [
          {
            title: "登录 setall.com",
            body: "进入 Setall 控制台，创建或选择你的团队。",
          },
          {
            title: "连接 Slack 工作区",
            body: "在「聊天应用」里点击「添加到 Slack」，然后在 Slack 中核对并批准 Setall 申请的权限。",
          },
          {
            title: "开始对话",
            body: "在「聊天应用」里点击 Slack 旁的「打开聊天」，就能私信 Setall。想在频道里使用，先邀请 Setall 加入频道，再发消息时 @Setall。",
          },
        ],
      },
      {
        id: "troubleshooting",
        heading: "2. Slack 常见问题排查",
        qa: [
          {
            q: "在频道里 @Setall 没有回复怎么办？",
            a: "在频道里输入 /invite @Setall，邀请 Setall 加入。然后打开 setall.com/channels，确认工作区的状态是「已接入」。",
          },
          {
            q: "在 Slack 里使用 Setall，需要先加入团队吗？",
            a: "如果你在 Slack 验证过的邮箱与团队成员的邮箱一致，Setall 会使用已有账号。否则，工作区正式成员首次私信 Setall 或在频道里 @Setall 时，会自动加入团队。访客只有在邮箱匹配时才能使用。机器人、已删除的账号和其他工作区的用户无法发起请求。",
          },
          {
            q: "如何断开 Slack 连接并删除已保存的令牌？",
            a: "团队管理员可以打开「聊天应用」（setall.com/channels），点击 Slack 旁的「管理」，再点击「断开连接」。Setall 会立即删除已加密保存的机器人令牌、频道设置、话题缓存和待处理的审核草稿，并尝试从 Slack 卸载应用。你也可以在 Slack 工作区的应用设置里检查或手动卸载。其余来自 Slack 的数据会在 14 个工作日内自动删除，无需发邮件申请。如需立即删除，管理员可以在 setall.com/team 删除团队，也可以发邮件至 privacy@openwaka.com。",
          },
          {
            q: "提示工作区已连接到其他团队怎么办？",
            a: "一个 Slack 工作区同一时间只能绑定一个 Setall 团队。请先在原团队断开连接，如需协助可发邮件至 support@openwaka.com。",
          },
        ],
      },
      {
        id: "other-channels",
        heading: "3. Telegram 与 WhatsApp 使用帮助",
        bullets: [
          "要连接 Telegram，请在「聊天应用」里点击 Telegram 旁的「连接」，并在 10 分钟内打开 Telegram，点 Start。连接后可点击「打开聊天」开始对话。要断开，请点击「管理」，再点击「断开连接」。",
          "要连接 WhatsApp，请在「聊天应用」里点击 WhatsApp 旁的「连接」，向企业号码发送一次性关联码。断开连接（「管理」→「断开连接」）会立即删除 Setall 保存的 WhatsApp 聊天记录。根据 Meta 的规定，AI 对话支持巴西、土耳其、欧盟及欧洲经济区的号码。自动任务的结果只能在你上次发消息后的 24 小时内送达。",
        ],
      },
      {
        id: "data-and-security",
        heading: "4. 安全报告与数据删除",
        paragraphs: [
          "如需报告安全问题或申请删除团队数据，请用已验证的管理员邮箱发邮件至 support@openwaka.com，并注明团队名称。我们会优先处理安全问题。数据删除请求中，Slack 工作区数据在 14 个工作日内完成，其余记录在 30 天内完成。",
          "你也可以通过 https://aisa.one/contact 联系 AIsa 团队。",
        ],
      },
    ],
    relatedTitle: "相关页面",
    related: [
      { href: "/delete-account", label: "删除账号" },
      { href: "/privacy", label: "隐私政策" },
      { href: "/terms", label: "服务条款" },
      { href: "/channels", label: "打开聊天应用" },
    ],
  },
  "pt-BR": {
    kicker: "Suporte",
    title: "Ajuda e Suporte",
    subtitle:
      "Veja como conectar o Slack, o Telegram ou o WhatsApp, resolva problemas de conexão ou fale com o suporte. Para pedir ajuda, você não precisa entrar na conta.",
    tocTitle: "Nesta página",
    contactCard: {
      title: "Fale com o suporte por e-mail",
      body: "Informe o nome do workspace, descreva o problema e inclua o código de erro, se houver.",
      emailLabel: SUPPORT_EMAIL,
      sla: "Costumamos responder em um ou dois dias úteis, de segunda a sexta.",
      ctaLabel: "Abrir Apps de mensagens",
      ctaHref: "/channels",
    },
    sections: [
      {
        id: "install-slack",
        heading: "1. Conectar a Setall ao Slack",
        paragraphs: [
          "É novo na Setall? Clique em Adicionar ao Slack na página do Slack (/slack) e aprove no Slack. A Setall cria sua conta e sua equipe e conecta o workspace.",
          "Cada workspace do Slack pode ser conectado a uma equipe da Setall por vez. Se você já tem uma equipe, um administrador pode fazer a conexão em três passos.",
        ],
        steps: [
          {
            title: "Entre em setall.com",
            body: "Abra o console da Setall e crie ou selecione sua equipe.",
          },
          {
            title: "Conecte o workspace",
            body: "Em Apps de mensagens, clique em Adicionar ao Slack. Confira e aprove as permissões solicitadas no Slack.",
          },
          {
            title: "Comece a conversar",
            body: "Em Apps de mensagens, clique em Abrir conversa ao lado de Slack para mandar uma mensagem direta à Setall. Para usar um canal, convide a Setall e marque @Setall na mensagem.",
          },
        ],
      },
      {
        id: "troubleshooting",
        heading: "2. Solução de problemas no Slack",
        qa: [
          {
            q: "Por que a Setall não responde quando marco @Setall em um canal?",
            a: "Digite /invite @Setall para convidar a Setall para o canal. Depois, confira em setall.com/channels se o workspace continua conectado.",
          },
          {
            q: "Preciso entrar na equipe antes de usar a Setall no Slack?",
            a: "Se o e-mail verificado no Slack corresponder ao de uma conta da equipe, a Setall usa essa conta. Caso contrário, membros plenos do workspace entram na equipe ao enviar a primeira mensagem direta ou marcar @Setall. Convidados precisam ter um e-mail correspondente. Bots, contas excluídas e pessoas de outros workspaces não podem iniciar pedidos.",
          },
          {
            q: "Como desconectar o Slack e remover os tokens salvos?",
            a: "Um administrador pode abrir Apps de mensagens (setall.com/channels), clicar em Gerenciar ao lado de Slack e depois em Desconectar. A Setall exclui imediatamente o token criptografado do bot, as políticas de canais, o cache de tópicos e os rascunhos de revisão pendentes, e tenta desinstalar o app. Confira a remoção ou desinstale o app nas configurações do Slack. Os demais dados originados do Slack são excluídos automaticamente em até 14 dias úteis, sem que você precise enviar um e-mail. Para exclusão imediata, um administrador pode excluir a equipe em setall.com/team, ou escreva para privacy@openwaka.com.",
          },
          {
            q: "Aparece que o workspace já está conectado a outra equipe.",
            a: "Cada workspace do Slack pode ficar vinculado a uma equipe por vez. Desconecte-o na equipe anterior ou escreva para support@openwaka.com para ajuda.",
          },
        ],
      },
      {
        id: "other-channels",
        heading: "3. Ajuda para Telegram e WhatsApp",
        bullets: [
          "Para conectar o Telegram, abra Apps de mensagens, clique em Conectar ao lado de Telegram e toque em Start no Telegram em até 10 minutos. Depois, use Abrir conversa para falar com a Setall. Para desconectar, clique em Gerenciar e depois em Desconectar.",
          "Para conectar o WhatsApp, clique em Conectar ao lado de WhatsApp em Apps de mensagens e envie o código de uso único ao número comercial. Desconectar a conta (Gerenciar, depois Desconectar) apaga o histórico do WhatsApp salvo na Setall. Pelas regras da Meta, o chat com IA aceita números do Brasil, da Turquia, da UE e do EEE. Os resultados das automações só podem chegar até 24 horas após sua última mensagem.",
        ],
      },
      {
        id: "data-and-security",
        heading: "4. Segurança, privacidade e exclusão de dados",
        paragraphs: [
          "Para relatar uma vulnerabilidade ou pedir exclusão dos dados da sua equipe, escreva para support@openwaka.com usando o e-mail verificado do administrador com o nome da equipe. Relatos de segurança têm prioridade. Concluímos os pedidos de exclusão em até 14 dias úteis para dados do workspace do Slack e em até 30 dias para os demais registros.",
          "Você também pode falar com a AIsa em https://aisa.one/contact.",
        ],
      },
    ],
    relatedTitle: "Páginas relacionadas",
    related: [
      { href: "/delete-account", label: "Excluir sua conta" },
      { href: "/privacy", label: "Política de Privacidade" },
      { href: "/terms", label: "Termos de Serviço" },
      { href: "/channels", label: "Abrir Apps de mensagem" },
    ],
  },
  de: {
    kicker: "Support",
    title: "Hilfe und Support",
    subtitle:
      "Hier finden Sie Einrichtungsanleitungen für Slack, Telegram und WhatsApp, Hilfe bei Verbindungsproblemen und den direkten Kontakt zum Support. Sie erhalten Hilfe auch ohne Anmeldung.",
    tocTitle: "Auf dieser Seite",
    contactCard: {
      title: "E-Mail-Support",
      body: "Nennen Sie den Namen Ihres Workspaces, was passiert ist und eine eventuell angezeigte Fehler-ID.",
      emailLabel: SUPPORT_EMAIL,
      sla: "Wir antworten in der Regel innerhalb von 1–2 Werktagen, Montag bis Freitag.",
      ctaLabel: "Chat-Apps öffnen",
      ctaHref: "/channels",
    },
    sections: [
      {
        id: "install-slack",
        heading: "1. Setall mit Slack verbinden",
        paragraphs: [
          "Neu bei Setall? Klicken Sie auf der Slack-Seite (/slack) auf „Zu Slack hinzufügen“ und geben Sie die App in Slack frei. Setall erstellt Ihr Konto und Ihr Team und verbindet den Workspace.",
          "Jeder Slack-Workspace kann mit einem Setall-Team verbunden werden. Wenn Sie bereits ein Team haben, richtet ein Admin die Verbindung in drei Schritten ein.",
        ],
        steps: [
          {
            title: "Bei setall.com anmelden",
            body: "Öffnen Sie die Setall-Konsole und erstellen oder wählen Sie Ihr Team.",
          },
          {
            title: "Workspace verbinden",
            body: "Wählen Sie unter „Chat-Apps“ (/channels) die Option „Zu Slack hinzufügen“. Prüfen Sie die Berechtigungen in Slack und geben Sie die Verbindung frei.",
          },
          {
            title: "Loschatten",
            body: "Wählen Sie unter „Chat-Apps“ neben Slack „Chat öffnen“, um Setall eine Direktnachricht zu senden. Für Fragen in einem Kanal laden Sie Setall in den Kanal ein und erwähnen @Setall.",
          },
        ],
      },
      {
        id: "troubleshooting",
        heading: "2. Fehlerbehebung für Slack",
        qa: [
          {
            q: "Warum antwortet Setall in meinem Kanal nicht?",
            a: "Geben Sie im Kanal /invite @Setall ein, um Setall einzuladen. Prüfen Sie anschließend unter setall.com/channels, ob Ihr Workspace noch verbunden ist.",
          },
          {
            q: "Wie ordnet Setall Slack-Mitglieder meinem Setall-Team zu?",
            a: "Setall prüft, ob es ein Teammitglied mit derselben bestätigten Slack-E-Mail-Adresse gibt. Falls nicht, kann ein reguläres Workspace-Mitglied dem Team beitreten, indem es Setall eine Direktnachricht sendet oder @Setall erwähnt. Gäste benötigen ein passendes Teamkonto. Bots, gelöschte Konten und Nutzer aus anderen Workspaces können keine Anfragen starten.",
          },
          {
            q: "Wie trenne ich Slack und entferne gespeicherte Tokens?",
            a: "Ein Team-Admin kann „Chat-Apps“ (setall.com/channels) öffnen, neben Slack auf „Verwalten“ und dann auf „Trennen“ klicken. Setall löscht den verschlüsselten Bot-Token, die Kanalrichtlinien, den Thread-Cache und ausstehende Prüfentwürfe sofort und versucht, die Slack-App zu deinstallieren. Sie können die App auch in den Workspace-Einstellungen von Slack prüfen oder entfernen. Die übrigen aus Slack stammenden Daten werden innerhalb von 14 Arbeitstagen automatisch gelöscht, ohne dass Sie uns schreiben müssen. Für eine sofortige Löschung kann ein Admin das Team unter setall.com/team löschen, oder Sie schreiben an privacy@openwaka.com.",
          },
          {
            q: "Mein Workspace meldet, dass er bereits mit einem anderen Team verbunden ist.",
            a: "Ein Slack-Workspace kann jeweils nur mit einem Setall-Team verbunden sein. Trennen Sie ihn zuerst vom bisherigen Team, oder schreiben Sie an support@openwaka.com, wenn Sie Hilfe beim Auffinden des bisherigen Admins benötigen.",
          },
        ],
      },
      {
        id: "other-channels",
        heading: "3. Telegram und WhatsApp verbinden",
        bullets: [
          "Um Telegram zu verbinden, wählen Sie unter „Chat-Apps“ (/channels) neben Telegram „Verbinden“ und tippen Sie innerhalb von 10 Minuten in Telegram auf Start. Über „Chat öffnen“ starten Sie eine Unterhaltung. Zum Trennen wählen Sie „Verwalten“ und dann „Trennen“.",
          "Um WhatsApp zu verbinden, wählen Sie unter „Chat-Apps“ (/channels) neben WhatsApp „Verbinden“ und senden Sie den Einmalcode an die Geschäftsnummer. Beim Trennen („Verwalten“, dann „Trennen“) wird der bei Setall gespeicherte WhatsApp-Verlauf gelöscht. Nach den Regeln von Meta ist der KI-Chat für Nummern aus Brasilien, der Türkei, der EU und dem EWR verfügbar. Ergebnisse von Automatisierungen können nur innerhalb von 24 Stunden nach Ihrer letzten Nachricht zugestellt werden.",
        ],
      },
      {
        id: "data-and-security",
        heading: "4. Sicherheit, Datenschutz und Datenlöschung",
        paragraphs: [
          "Möchten Sie ein Sicherheitsproblem melden oder die Löschung Ihrer Teamdaten beantragen? Schreiben Sie mit Ihrem Teamnamen und einer bestätigten Admin-E-Mail-Adresse an support@openwaka.com. Sicherheitsmeldungen bestätigen wir umgehend. Löschanfragen schließen wir für Slack-Workspace-Daten innerhalb von 14 Arbeitstagen und für alle anderen Daten innerhalb von 30 Tagen ab.",
          "Sie erreichen AIsa außerdem direkt unter https://aisa.one/contact.",
        ],
      },
    ],
    relatedTitle: "Verwandte Seiten",
    related: [
      { href: "/delete-account", label: "Konto löschen" },
      { href: "/privacy", label: "Datenschutzerklärung" },
      { href: "/terms", label: "Nutzungsbedingungen" },
      { href: "/channels", label: "Chat-Apps öffnen" },
    ],
  },
};

export function getInfoDocument(page: InfoPageId, locale: Locale): InfoDocument {
  if (page === "privacy") {
    const document = PRIVACY[locale];
    if (!earlyAccessSince()) return document;
    const notice = {
      en: {
        heading: "Early access applications",
        paragraphs: ["When you apply, we store your email, company, role, company size and type, selected chat apps and tools, the countries or regions your customers are in if you name them, first-task answer, language and application source. We also store the country or region you apply from, derived from your IP address at that time; the IP address itself is not stored with the application. If you apply through a connected service, we also store the website and the chat contact you give there, and use the contact only to reach you about your application. Authorized operators review these answers and record the decision, email delivery and whether your team received the offer. Our staff may review applications in our internal Slack workspace. Approval emails use our email provider. Analytics receives categories and outcomes, never your email, company name or typed answers.", "Pending applications are deleted 90 days after their latest submission; declined applications 90 days after the decision. Unused approvals expire and are deleted 365 days after approval. Resending does not extend this period. Used applications remain until account deletion, which also removes applications matching your verified email. Deleting a team clears its reference without renewing the offer. Contact us to request deletion."],
      },
      zh: {
        heading: "内测申请",
        paragraphs: ["申请时，我们保存你的邮箱、公司、职位、公司规模和类型、所选聊天应用和工具、你选填的客户所在国家或地区、首项任务描述、语言及申请来源。我们还会保存你申请时所在的国家或地区，它由当时的 IP 地址推断得出；IP 地址本身不会随申请保存。如果你通过关联的服务申请，我们还会保存你在那里填写的官网和聊天联系方式，联系方式只用于就申请与你联系。获授权的运营人员审核这些回答，并记录决定、邮件发送结果和团队是否领取额度。我们的工作人员可能会在公司内部的 Slack 工作区中审核申请。批准邮件由邮件服务商发送。分析数据仅含类别和结果，不含邮箱、公司名或自由填写的回答。", "待审核申请在最近一次提交 90 天后删除；未通过的申请在决定 90 天后删除。未使用的内测资格在批准 365 天后失效并删除，重发邮件不会延长有效期。已使用的申请保留至账号删除，同时删除与已验证邮箱匹配的申请。删除团队只会清除关联，不会恢复领取资格。你可联系我们请求删除。"],
      },
      "pt-BR": {
        heading: "Solicitações de acesso antecipado",
        paragraphs: ["Ao solicitar acesso, armazenamos e-mail, empresa, cargo, porte e tipo da empresa, apps de conversa e ferramentas selecionados, os países ou regiões dos seus clientes, se você os informar, primeira tarefa, idioma e origem da solicitação. Também armazenamos o país ou a região de onde você envia a solicitação, obtido a partir do seu endereço IP naquele momento; o endereço IP em si não é armazenado com a solicitação. Se você solicitar por um serviço conectado, também armazenamos o site e o contato de chat informados ali e usamos o contato somente para falar com você sobre a solicitação. Operadores autorizados analisam as respostas e registram a decisão, o envio do e-mail e o uso da oferta pela equipe. Nossa equipe pode analisar as solicitações em nosso workspace interno do Slack. Nosso provedor de e-mail envia a aprovação. A análise recebe categorias e resultados, nunca seu e-mail, nome da empresa ou respostas digitadas.", "Solicitações pendentes são excluídas 90 dias após o último envio; recusadas, 90 dias após a decisão. Aprovações não utilizadas expiram e são excluídas 365 dias após a aprovação. Reenviar não estende esse prazo. Solicitações utilizadas permanecem até a exclusão da conta, que também remove solicitações do e-mail verificado. Excluir uma equipe remove sua referência sem renovar a oferta. Entre em contato para solicitar exclusão."],
      },
      de: {
        heading: "Anträge auf Early Access",
        paragraphs: ["Bei einem Antrag speichern wir E-Mail-Adresse, Unternehmen, Rolle, Unternehmensgröße und -art, ausgewählte Chat-Apps und Werkzeuge, die Länder oder Regionen Ihrer Kunden, sofern Sie sie angeben, erste Aufgabe, Sprache und Antragsquelle. Wir speichern auch das Land oder die Region, aus der Sie den Antrag stellen, abgeleitet aus Ihrer IP-Adresse zu diesem Zeitpunkt; die IP-Adresse selbst wird nicht mit dem Antrag gespeichert. Stellen Sie den Antrag über einen verbundenen Dienst, speichern wir auch die dort angegebene Website und den Chat-Kontakt und nutzen den Kontakt nur, um Sie wegen Ihres Antrags zu erreichen. Berechtigte Betreiber prüfen die Antworten und erfassen Entscheidung, E-Mail-Versand und Nutzung des Angebots durch Ihr Team. Unsere Mitarbeitenden können Anträge in unserem internen Slack-Workspace prüfen. Unser E-Mail-Anbieter versendet die Zusage. Analysedaten enthalten nur Kategorien und Ergebnisse, niemals Ihre E-Mail-Adresse, den Unternehmensnamen oder eingegebene Antworten.", "Offene Anträge werden 90 Tage nach der letzten Einreichung gelöscht, abgelehnte 90 Tage nach der Entscheidung. Ungenutzte Zusagen verfallen und werden 365 Tage nach der Zusage gelöscht. Ein erneuter Versand verlängert diese Frist nicht. Genutzte Anträge bleiben bis zur Kontolöschung erhalten; diese entfernt auch Anträge mit Ihrer bestätigten E-Mail-Adresse. Das Löschen eines Teams entfernt dessen Verweis, erneuert aber nicht das Angebot. Für eine Löschanfrage kontaktieren Sie uns."],
      },
    }[locale];
    const draftNotice = {
      en: "When you change the form language, unfinished answers are temporarily stored in this browser tab and restored on the next form load. Closing the tab clears that storage.",
      zh: "切换表单语言时，未完成的回答会暂存在当前浏览器标签页，并在下次打开表单时恢复。关闭标签页会清除这份暂存数据。",
      "pt-BR": "Ao mudar o idioma do formulário, respostas inacabadas ficam temporariamente nesta aba e são restauradas na próxima abertura do formulário. Fechar a aba limpa esse armazenamento.",
      de: "Beim Sprachwechsel werden unfertige Antworten vorübergehend in diesem Browser-Tab gespeichert und beim nächsten Laden des Formulars wiederhergestellt. Das Schließen des Tabs löscht diesen Speicher.",
    }[locale];
    return { ...document, sections: [...document.sections, { id: "early-access", ...notice, paragraphs: [...notice.paragraphs, draftNotice] }] };
  }
  if (page === "terms") return TERMS[locale];
  if (page === "security") return SECURITY[locale];
  if (page === "delete-account") return DELETE_ACCOUNT[locale];
  return SUPPORT[locale];
}
