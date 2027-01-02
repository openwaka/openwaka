import { db } from "@waka/db";
// The .js entry also loads in the Eve agent (Node ESM needs the extension).
import { after } from "next/server.js";

import { appBaseURL } from "./auth/origin";
import { isPlaceholderEmail } from "./auth/placeholder-email";
import { isHiddenCatalogService } from "./connector-connect-mode";
import { emailSenderFromEnv, type EmailMessage, type EmailSender } from "./email";
import { renderEmailHtml } from "./email-layout";
import { emailLocale, localeTag, type Locale } from "./locale";
import { withOrg } from "./org-link";
import type { Department } from "./departments";
import { DOC_ACCESS_COPY } from "@waka/protocol/doc-access-copy";
import { SKILL_REVIEW_COPY } from "./skill-review-copy";

/** Nothing can be shared with "other", see NO_DEPARTMENT. */
export type SharedDepartment = Exclude<Department, "other">;

/** The button opens a page of this team, which the reader may not have open. A goal's path already names its team. */
type InTeam = { organizationId: string };

/**
 * Notices that tell people about something that already happened to their account, team, tasks or billing.
 * Each is best effort: without a sender, for placeholder addresses, or on a delivery failure nothing else changes.
 */
export type Notice =
  | { kind: "welcome" }
  | InTeam & { kind: "email_confirmation" }
  | { kind: "account_deleted" }
  | { kind: "team_deleted"; team: string; byYou: boolean }
  | { kind: "removed_from_team"; team: string }
  | InTeam & { kind: "role_changed"; team: string; role: "admin" | "member" }
  | InTeam & { kind: "invite_accepted"; team: string; member: string }
  | InTeam & { kind: "joined_by_link"; team: string; member: string }
  | InTeam & { kind: "grace_ending"; team: string; deadline: Date }
  | InTeam & { kind: "subscription_ended"; team: string }
  | InTeam & { kind: "credits_added"; team: string; credits: string; source: "plan" | "top_up" }
  | { kind: "goal_shared"; owner: string; title: string; path: string; /** The goal is offered to this person, who is already in it. */ offer?: true }
  | { kind: "goal"; title: string; state: "waiting" | "paused" | "finished"; path: string }
  | InTeam & { kind: "task_failed"; task: string; detail: string; path: string }
  | InTeam & { kind: "task_summary"; subject: string; paragraphs: string[]; path: string }
  | InTeam & { kind: "task_auto_paused"; task: string; detail: string; path: string }
  | InTeam & { kind: "task_creator_left"; count: number; team: string; task: string; detail: string; path: string }
  | InTeam & { kind: "connector_expired"; provider: string; service: string; account: string; team: string }
  | InTeam & { kind: "department_access"; team: string; member: string; service: string; department: SharedDepartment }
  | InTeam & { kind: "doc_requested"; team: string; member: string; title: string; /** The reader created the Doc. An admin is asked when nobody in the team did. */ created: boolean }
  | { kind: "doc_shared"; title: string; path: string }
  | InTeam & { kind: "mcp_sign_in_lost"; server: string; team: string; path: string; personal?: boolean }
  | InTeam & { kind: "plugin_requested"; team: string; member: string; plugin: string; path: string }
  | InTeam & { kind: "skill_submitted"; team: string; member: string; skill: string; path: string }
  | InTeam & { kind: "skill_decided"; team: string; admin: string; skill: string; returnReason: string | null; /** Published, but the skill is switched off. */ off?: boolean };

type Accent = Array<string | { accent: string }>;
type Content = {
  subject: string;
  title: Accent;
  paragraphs: string[];
  action?: { label: string; path: string };
  note?: string;
  reason: string;
};

const ROLE: Record<Locale, Record<"admin" | "member", string>> = {
  en: { admin: "admin", member: "member" },
  zh: { admin: "管理员", member: "成员" },
  "pt-BR": { admin: "administrador", member: "membro" },
  de: { admin: "Admin", member: "Mitglied" },
};

/** The names the console shows. Its dictionary is a client module, which server code cannot read. */
export const DEPARTMENT: Record<Locale, Record<SharedDepartment, string>> = {
  en: { marketing: "Marketing", sales: "Sales", engineering: "Engineering", finance: "Finance", operations: "Operations" },
  zh: { marketing: "市场", sales: "销售", engineering: "研发", finance: "财务", operations: "运营" },
  "pt-BR": { marketing: "Marketing", sales: "Vendas", engineering: "Engenharia", finance: "Financeiro", operations: "Operações" },
  de: { marketing: "Marketing", sales: "Vertrieb", engineering: "Entwicklung", finance: "Finanzen", operations: "Betrieb" },
};

function deadlineText(deadline: Date, locale: Locale): string {
  return new Intl.DateTimeFormat(localeTag(locale), {
    year: "numeric", month: "long", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "UTC", timeZoneName: "short",
  }).format(deadline);
}

/** The service's accounts, where an expired one has its reconnect button. */
const servicePath = (provider: string) => `/connector/${encodeURIComponent(provider)}`;

function en(notice: Notice): Content {
  const admin = (team: string) => `You received this because you are an admin of ${team}.`;
  const account = "You received this because of a change to your Setall account.";
  const deletionCleanup = "Setall continues any unfinished file and memory cleanup in the background.";
  switch (notice.kind) {
    case "email_confirmation": return {
      subject: "Did you send Setall an email?", title: ["An email needs your confirmation"],
      paragraphs: ["An email sent in your name is waiting for confirmation. To review it, sign in and choose Email → Manage. If you didn’t send it, you can ignore this notice."],
      action: { label: "Open Chat apps", path: "/channels" }, reason: "Setall couldn’t verify the sender of an email using your sign-in address.",
    };
    case "welcome": return {
      subject: "Welcome to Setall", title: ["Welcome to ", { accent: "Setall" }],
      paragraphs: [
        "Setall is your AI coworker. Ask it in web chat to look things up, work with files, and use the apps your team connects.",
        "You can also reach Setall from Slack, WhatsApp or Telegram, and ask it to set up automations.",
      ],
      action: { label: "Open Setall", path: "/chat" }, reason: "You received this because you created a Setall account.",
    };
    case "account_deleted": return {
      subject: "Your Setall account was deleted", title: ["Your account ", { accent: "was deleted" }],
      paragraphs: ["Your Setall account was permanently deleted, as you confirmed.", deletionCleanup],
      reason: account,
    };
    case "team_deleted": return {
      subject: `The team ${notice.team} was deleted`, title: [{ accent: notice.team }, " was deleted"],
      paragraphs: [notice.byYou
        ? `You permanently deleted the team ${notice.team} on Setall.`
        : `An admin permanently deleted the team ${notice.team} on Setall. Its chats, automations and connections are gone.`, deletionCleanup],
      reason: `You received this because you were a member of ${notice.team}.`,
    };
    case "removed_from_team": return {
      subject: `You were removed from ${notice.team}`, title: ["You were removed from ", { accent: notice.team }],
      paragraphs: [`An admin removed you from the team ${notice.team} on Setall. You can no longer open its chats, files or automations.`],
      note: "If you think this was a mistake, ask an admin of the team to invite you again.",
      reason: `You received this because you were a member of ${notice.team}.`,
    };
    case "role_changed": return {
      subject: `You are now ${notice.role === "admin" ? "an admin" : "a member"} of ${notice.team}`,
      title: ["You are now ", { accent: notice.role === "admin" ? "an admin" : "a member" }],
      paragraphs: [notice.role === "admin"
        ? `An admin made you an admin of ${notice.team} on Setall. You can now invite people, manage members and change team settings.`
        : `An admin changed your role in ${notice.team} on Setall to member. Team settings, members and billing are now managed by admins.`],
      action: { label: "Open Setall", path: "/chat" },
      reason: `You received this because you are a member of ${notice.team}.`,
    };
    case "invite_accepted": return {
      subject: `${notice.member} joined ${notice.team}`, title: [{ accent: notice.member }, " joined your team"],
      paragraphs: [`${notice.member} accepted your invitation and joined ${notice.team} on Setall.`],
      action: { label: "View members", path: "/members" }, reason: "You received this because you sent this invitation.",
    };
    case "joined_by_link": return {
      subject: `${notice.member} joined ${notice.team}`, title: [{ accent: notice.member }, " joined your team"],
      paragraphs: [`${notice.member} joined ${notice.team} on Setall with the team join link.`],
      note: "If you did not expect this, remove them on the Members page and reset the join link.",
      action: { label: "View members", path: "/members" }, reason: admin(notice.team),
    };
    case "grace_ending": return {
      subject: "Your Setall plan payment is still due", title: ["Your plan payment ", { accent: "is still due" }],
      paragraphs: [`The renewal invoice for ${notice.team} is unpaid. The temporary credits end on ${deadlineText(notice.deadline, "en")}. Pay the invoice before then to keep this period's plan credits.`],
      action: { label: "View billing", path: "/billing" }, reason: admin(notice.team),
    };
    case "subscription_ended": return {
      subject: "Your Setall plan has ended", title: ["Your plan ", { accent: "has ended" }],
      paragraphs: [`The plan for ${notice.team} has ended. Its plan credits have expired and automatic top-up is off. Top-up and free credits are kept.`],
      action: { label: "Choose a plan", path: "/billing" }, reason: admin(notice.team),
    };
    case "credits_added": return {
      subject: notice.source === "plan" ? "Payment received: Setall plan credits added" : "Payment received: Setall credits added",
      title: [{ accent: `${notice.credits} credits` }, " added"],
      paragraphs: [notice.source === "plan"
        ? `The plan payment for ${notice.team} was received and ${notice.credits} credits were added for this billing period.`
        : `The top-up payment for ${notice.team} was received and ${notice.credits} credits were added.`],
      action: { label: "View billing", path: "/billing" }, reason: admin(notice.team),
    };
    case "goal_shared": {
      const subject = notice.offer ? `${notice.owner} wants to hand a goal over to you` : `${notice.owner} shared a goal with you`;
      return { subject, title: [subject], paragraphs: [notice.title],
        action: { label: "Open goal", path: notice.path }, reason: "You received this because you were added to this goal." };
    }
    case "goal": {
      const subject = { waiting: "Your goal needs your input", paused: "Your goal is paused", finished: "Your goal is complete" }[notice.state];
      return { subject, title: [subject], paragraphs: [notice.title],
        action: { label: "Open goal", path: notice.path }, reason: "You received this because you started this goal." };
    }
    case "task_failed": return {
      subject: `Your automation “${notice.task}” did not finish`, title: [{ accent: notice.task }, " did not finish"],
      paragraphs: [notice.detail],
      action: { label: "View this run", path: notice.path }, reason: "You received this because you created this automation.",
    };
    case "task_summary": return {
      subject: notice.subject, title: [notice.subject],
      paragraphs: notice.paragraphs,
      action: { label: "View automations", path: notice.path }, reason: "You received this weekly summary because your recurring automations need attention. You can turn it off in Account settings.",
    };
    case "task_auto_paused": return {
      subject: `“${notice.task}” was paused automatically`, title: [{ accent: notice.task }, " was paused"],
      paragraphs: [notice.detail],
      action: { label: "View automation", path: notice.path }, reason: "You received this because you created this automation.",
    };
    case "task_creator_left": return {
      ...(notice.count > 1 ? { subject: `${notice.count} team automations were paused`, title: [`${notice.count} team automations were paused`] } : {
        subject: `Team automation “${notice.task}” was paused`, title: [{ accent: notice.task }, " was paused"],
      }),
      paragraphs: [notice.detail],
      action: { label: "View automations", path: notice.path }, reason: admin(notice.team),
    };
    case "doc_requested": return {
      subject: `${notice.member} wants to see “${notice.title}”`, title: [{ accent: notice.member }, " wants to see a document"],
      paragraphs: [DOC_ACCESS_COPY.en[notice.created ? "toCreator" : "toAdmin"](notice.member, notice.title), `The document belongs to ${notice.team}. Allow or refuse it in your chat with Setall.`],
      action: { label: DOC_ACCESS_COPY.en.answer, path: "/chat" }, reason: "You received this because you can share this document.",
    };
    case "doc_shared": return {
      subject: `“${notice.title}” is now shared with you`, title: [{ accent: notice.title }, " is now shared with you"],
      paragraphs: [`You asked to see “${notice.title}” in Setall. You can open it now.`],
      action: { label: DOC_ACCESS_COPY.en.open, path: notice.path }, reason: "You received this because you asked to see this document.",
    };
    case "plugin_requested": return {
      subject: `${notice.member} asks for the plugin ${notice.plugin}`, title: [{ accent: notice.plugin }, " was requested"],
      paragraphs: [`${notice.member} asked an admin of ${notice.team} to install the plugin ${notice.plugin} in Setall. You see what it contains before you install it.`],
      action: { label: "View the plugin", path: notice.path }, reason: admin(notice.team),
    };
    case "skill_submitted": return {
      subject: `${notice.member} submitted the skill ${notice.skill}`, title: [{ accent: notice.skill }, " is waiting for you"],
      paragraphs: [`${notice.member} submitted the skill ${notice.skill} for ${notice.team} on Setall. The team can use it once an admin publishes it.`],
      action: { label: "Review the skill", path: notice.path }, reason: admin(notice.team),
    };
    case "skill_decided": return {
      subject: `${notice.skill} was ${notice.returnReason === null ? "published" : "returned"}`, title: [{ accent: notice.skill }, notice.returnReason === null ? " was published" : " was returned"],
      paragraphs: notice.returnReason === null
        ? [notice.off ? SKILL_REVIEW_COPY.en.toMember.publishedOff(notice.skill, notice.admin) : `${notice.admin} published your skill. Everyone in ${notice.team} can use it from the next conversation.`]
        : [`${notice.admin} returned your skill. The reason: ${notice.returnReason}`, "Tell Setall what to change and it will submit the skill again."],
      action: { label: "Open Setall", path: "/chat" }, reason: "You received this because you submitted this skill.",
    };
    case "connector_expired": return isHiddenCatalogService(notice.provider) ? {
      subject: `${notice.service} connection expired in Setall`, title: [{ accent: notice.service }, " connection expired"],
      paragraphs: [`The connection for ${notice.service} (${notice.account}) in ${notice.team} has expired and cannot be signed in to again. Automations that need it will fail, and ones started by its events stay paused.`],
      action: { label: "View connection", path: servicePath(notice.provider) },
      reason: "You received this because you manage this connection.",
    } : {
      subject: `Reconnect ${notice.service} in Setall`, title: ["Reconnect ", { accent: notice.service }],
      paragraphs: [`The sign-in for ${notice.service} (${notice.account}) in ${notice.team} expired, so Setall cannot use it until it is reconnected. Automations that need it will fail until then. Ones started by its events stay paused until someone resumes them.`],
      action: { label: "Reconnect", path: servicePath(notice.provider) },
      reason: "You received this because you manage this connection.",
    };
    case "department_access": return {
      subject: `${notice.member} shared ${notice.service} with ${DEPARTMENT.en[notice.department]}`, title: [{ accent: notice.member }, " shared an account with their department"],
      paragraphs: [`${notice.member} shared their ${notice.service} account with the ${DEPARTMENT.en[notice.department]} department of ${notice.team} on Setall. Everyone whom an admin confirmed in this department can read data with it in their private chats, but change nothing.`],
      note: `Admins confirm departments on the Members page. Only ${notice.member} can change who can use the account.`,
      action: { label: "View members", path: "/members" }, reason: admin(notice.team),
    };
    case "mcp_sign_in_lost": return {
      subject: `Sign in to ${notice.server} again in Setall`, title: ["Sign in to ", { accent: notice.server }, " again"],
      paragraphs: [notice.personal
        ? `The sign-in to your personal MCP server ${notice.server} in ${notice.team} stopped working. Setall cannot use its tools until you sign in again, and your personal automations that need them will fail until then.`
        : `The sign-in to the MCP server ${notice.server} in ${notice.team} stopped working. Setall cannot use its tools until an admin signs in again, and automations that need them will fail until then.`],
      action: { label: "Sign in again", path: notice.path },
      reason: notice.personal ? "You received this because you added this personal MCP server." : admin(notice.team),
    };
  }
}

function zh(notice: Notice): Content {
  const admin = (team: string) => `你收到这封邮件，是因为你是 ${team} 的管理员。`;
  const account = "你收到这封邮件，是因为你的 Setall 账号发生了变更。";
  const deletionCleanup = "尚未完成的文件和记忆清理会在后台继续。";
  switch (notice.kind) {
    case "email_confirmation": return {
      subject: "你给 Setall 发过邮件吗？", title: ["有一封邮件等你确认"],
      paragraphs: ["有一封以你名义发来的邮件等你确认。登录后，打开「邮件 → 管理」查看。如果不是你发的，可以忽略这封提醒。"],
      action: { label: "打开聊天应用", path: "/channels" }, reason: "来信使用了你的登录邮箱，Setall 无法核实发件人。",
    };
    case "welcome": return {
      subject: "欢迎使用 Setall", title: ["欢迎使用 ", { accent: "Setall" }],
      paragraphs: [
        "Setall 是你的 AI 同事。在网页聊天里请它查资料、处理文件，或使用团队连接的应用。",
        "你也可以在 Slack、WhatsApp 或 Telegram 里找 Setall，还可以让它设置自动任务。",
      ],
      action: { label: "打开 Setall", path: "/chat" }, reason: "你收到这封邮件，是因为你注册了 Setall 账号。",
    };
    case "account_deleted": return {
      subject: "你的 Setall 账号已删除", title: ["你的账号", { accent: "已删除" }],
      paragraphs: ["你的 Setall 账号已按你的确认永久删除。", deletionCleanup],
      reason: account,
    };
    case "team_deleted": return {
      subject: `团队「${notice.team}」已删除`, title: [{ accent: `「${notice.team}」` }, "已删除"],
      paragraphs: [notice.byYou
        ? `你已永久删除 Setall 上的团队「${notice.team}」。`
        : `管理员已永久删除 Setall 上的团队「${notice.team}」，其中的聊天、自动任务和连接都已删除。`, deletionCleanup],
      reason: `你收到这封邮件，是因为你曾是「${notice.team}」的成员。`,
    };
    case "removed_from_team": return {
      subject: `你已被移出团队「${notice.team}」`, title: ["你已被移出", { accent: `「${notice.team}」` }],
      paragraphs: [`管理员已将你移出 Setall 上的团队「${notice.team}」，你不能再查看其中的聊天、文件和自动任务。`],
      note: "如果这是误操作，请联系团队管理员重新邀请你。",
      reason: `你收到这封邮件，是因为你曾是「${notice.team}」的成员。`,
    };
    case "role_changed": return {
      subject: `你在「${notice.team}」的角色已变为${ROLE.zh[notice.role]}`,
      title: ["你现在是", { accent: ROLE.zh[notice.role] }],
      paragraphs: [notice.role === "admin"
        ? `管理员已将你设为 Setall 上「${notice.team}」的管理员。你现在可以邀请成员、管理成员和修改团队设置。`
        : `管理员已将你在 Setall 上「${notice.team}」的角色改为成员。团队设置、成员和计费改由管理员管理。`],
      action: { label: "打开 Setall", path: "/chat" },
      reason: `你收到这封邮件，是因为你是「${notice.team}」的成员。`,
    };
    case "invite_accepted": return {
      subject: `${notice.member} 加入了「${notice.team}」`, title: [{ accent: notice.member }, " 加入了团队"],
      paragraphs: [`${notice.member} 接受了你的邀请，加入了 Setall 上的团队「${notice.team}」。`],
      action: { label: "查看成员", path: "/members" }, reason: "你收到这封邮件，是因为这份邀请是你发出的。",
    };
    case "joined_by_link": return {
      subject: `${notice.member} 加入了「${notice.team}」`, title: [{ accent: notice.member }, " 加入了团队"],
      paragraphs: [`${notice.member} 通过团队加入链接加入了 Setall 上的团队「${notice.team}」。`],
      note: "如果这不在预期内，可以在成员页移除对方并重置加入链接。",
      action: { label: "查看成员", path: "/members" }, reason: admin(notice.team),
    };
    case "grace_ending": return {
      subject: "Setall 套餐费用仍未支付", title: ["套餐费用", { accent: "仍未支付" }],
      paragraphs: [`${notice.team} 的续费发票尚未支付，临时积分将于 ${deadlineText(notice.deadline, "zh")} 失效。请在此之前支付发票，以保留本期套餐积分。`],
      action: { label: "查看积分", path: "/billing" }, reason: admin(notice.team),
    };
    case "subscription_ended": return {
      subject: "你的 Setall 套餐已结束", title: ["套餐", { accent: "已结束" }],
      paragraphs: [`${notice.team} 的套餐已结束，套餐积分已失效，自动充值已关闭。充值积分和免费积分会保留。`],
      action: { label: "选择套餐", path: "/billing" }, reason: admin(notice.team),
    };
    case "credits_added": return {
      subject: notice.source === "plan" ? "已收到付款：Setall 套餐积分已到账" : "已收到付款：Setall 积分已到账",
      title: [{ accent: `${notice.credits} 积分` }, "已到账"],
      paragraphs: [notice.source === "plan"
        ? `已收到 ${notice.team} 的套餐付款，本账单周期的 ${notice.credits} 积分已到账。`
        : `已收到 ${notice.team} 的充值付款，${notice.credits} 积分已到账。`],
      action: { label: "查看积分", path: "/billing" }, reason: admin(notice.team),
    };
    case "goal_shared": {
      const subject = notice.offer ? `${notice.owner} 想把一个目标转交给你` : `${notice.owner} 邀请你加入目标`;
      return { subject, title: [subject], paragraphs: [notice.title],
        action: { label: "查看目标", path: notice.path }, reason: "你收到这封邮件，是因为你已加入这个目标。" };
    }
    case "goal": {
      const subject = { waiting: "目标需要你回复", paused: "目标已暂停", finished: "目标已完成" }[notice.state];
      return { subject, title: [subject], paragraphs: [notice.title],
        action: { label: "查看目标", path: notice.path }, reason: "你收到这封邮件，是因为这个目标由你发起。" };
    }
    case "task_failed": return {
      subject: `你的自动任务「${notice.task}」未能完成`, title: [{ accent: `「${notice.task}」` }, "未能完成"],
      paragraphs: [notice.detail],
      action: { label: "查看这次运行", path: notice.path }, reason: "你收到这封邮件，是因为这个自动任务是你创建的。",
    };
    case "task_summary": return {
      subject: notice.subject, title: [notice.subject],
      paragraphs: notice.paragraphs,
      action: { label: "查看自动任务", path: notice.path }, reason: "你收到这份每周小结，是因为你有需要处理的重复任务。你可以在账号设置中随时关闭。",
    };
    case "task_auto_paused": return {
      subject: `「${notice.task}」已自动暂停`, title: [{ accent: `「${notice.task}」` }, "已自动暂停"],
      paragraphs: [notice.detail],
      action: { label: "查看自动任务", path: notice.path }, reason: "你收到这封邮件，是因为这个自动任务是你创建的。",
    };
    case "task_creator_left": return {
      ...(notice.count > 1 ? { subject: `${notice.count} 个团队定时任务已自动暂停`, title: [`${notice.count} 个团队定时任务已自动暂停`] } : {
        subject: `团队定时任务「${notice.task}」已自动暂停`, title: [{ accent: `「${notice.task}」` }, "已自动暂停"],
      }),
      paragraphs: [notice.detail],
      action: { label: "查看自动任务", path: notice.path }, reason: admin(notice.team),
    };
    case "doc_requested": return {
      subject: `${notice.member}想查看「${notice.title}」`, title: [{ accent: notice.member }, "想查看一份文档"],
      paragraphs: [DOC_ACCESS_COPY.zh[notice.created ? "toCreator" : "toAdmin"](notice.member, notice.title), `这份文档属于「${notice.team}」。请在和 Setall 的聊天里选择允许或不允许。`],
      action: { label: DOC_ACCESS_COPY.zh.answer, path: "/chat" }, reason: "你收到这封邮件，是因为你可以分享这份文档。",
    };
    case "doc_shared": return {
      subject: `「${notice.title}」现在可以查看了`, title: [{ accent: `「${notice.title}」` }, "现在可以查看了"],
      paragraphs: [`你在 Setall 申请查看「${notice.title}」，现在可以打开了。`],
      action: { label: DOC_ACCESS_COPY.zh.open, path: notice.path }, reason: "你收到这封邮件，是因为你申请查看这份文档。",
    };
    case "plugin_requested": return {
      subject: `${notice.member} 申请安装插件 ${notice.plugin}`, title: ["有人申请安装 ", { accent: notice.plugin }],
      paragraphs: [`${notice.member} 请「${notice.team}」的管理员在 Setall 中安装插件 ${notice.plugin}。安装前可以先查看它包含的内容。`],
      action: { label: "查看插件", path: notice.path }, reason: admin(notice.team),
    };
    case "skill_submitted": return {
      subject: `${notice.member}提交了技能 ${notice.skill}`, title: [{ accent: notice.skill }, " 等你发布"],
      paragraphs: [`${notice.member}在 Setall 上向「${notice.team}」提交了技能 ${notice.skill}，管理员发布后全团队就能使用。`],
      action: { label: "查看技能", path: notice.path }, reason: admin(notice.team),
    };
    case "skill_decided": return {
      subject: `${notice.skill} ${notice.returnReason === null ? "已发布" : "被退回"}`, title: [{ accent: notice.skill }, notice.returnReason === null ? " 已发布" : " 被退回"],
      paragraphs: notice.returnReason === null
        ? [notice.off ? SKILL_REVIEW_COPY.zh.toMember.publishedOff(notice.skill, notice.admin) : `${notice.admin}发布了你提交的技能，「${notice.team}」的所有人从下一次对话起都可以用。`]
        : [`${notice.admin}退回了你提交的技能，原因是：${notice.returnReason}`, "告诉 Setall 怎么改，它改好后会再帮你提交。"],
      action: { label: "打开 Setall", path: "/chat" }, reason: "你收到这封邮件，是因为你提交了这个技能。",
    };
    case "connector_expired": return isHiddenCatalogService(notice.provider) ? {
      subject: `Setall 中的 ${notice.service} 连接已失效`, title: [{ accent: notice.service }, " 连接已失效"],
      paragraphs: [`「${notice.team}」中 ${notice.service}（${notice.account}）的此连接已失效，无法重新登录。依赖它的自动任务将会失败；由它的事件触发的任务会保持暂停。`],
      action: { label: "查看连接", path: servicePath(notice.provider) },
      reason: "你收到这封邮件，是因为你管理这个连接。",
    } : {
      subject: `请在 Setall 中重新连接 ${notice.service}`, title: ["请重新连接 ", { accent: notice.service }],
      paragraphs: [`「${notice.team}」中 ${notice.service}（${notice.account}）的登录已过期，重新连接前 Setall 无法使用它，依赖它的自动任务也会失败。由它的事件触发的任务会一直暂停，直到有人手动恢复。`],
      action: { label: "重新连接", path: servicePath(notice.provider) },
      reason: "你收到这封邮件，是因为你管理这个连接。",
    };
    case "department_access": return {
      subject: `${notice.member} 把 ${notice.service} 共享给了「${DEPARTMENT.zh[notice.department]}」部门`, title: [{ accent: notice.member }, " 把一个账号共享给了部门"],
      paragraphs: [`${notice.member} 在 Setall 上把自己的 ${notice.service} 账号共享给了「${notice.team}」的「${DEPARTMENT.zh[notice.department]}」部门。经管理员确认属于这个部门的人，都可以在自己的私聊里用它读取数据，但不能修改。`],
      note: `部门由管理员在「成员」页确认。只有 ${notice.member} 能更改谁可以使用这个账号。`,
      action: { label: "查看成员", path: "/members" }, reason: admin(notice.team),
    };
    case "mcp_sign_in_lost": return {
      subject: `请在 Setall 中重新登录 ${notice.server}`, title: ["请重新登录 ", { accent: notice.server }],
      paragraphs: [notice.personal
        ? `你在「${notice.team}」添加的个人 MCP 服务器 ${notice.server} 登录已失效。你重新登录前，Setall 无法使用它的工具，依赖它的个人自动任务也会失败。`
        : `「${notice.team}」的 MCP 服务器 ${notice.server} 登录已失效。管理员重新登录前，Setall 无法使用它的工具，依赖它的自动任务也会失败。`],
      action: { label: "重新登录", path: notice.path },
      reason: notice.personal ? "你收到这封邮件，是因为这个个人 MCP 服务器是你添加的。" : admin(notice.team),
    };
  }
}

function pt(notice: Notice): Content {
  const admin = (team: string) => `Você recebeu este e-mail porque é administrador de ${team}.`;
  const account = "Você recebeu este e-mail por causa de uma alteração na sua conta Setall.";
  const deletionCleanup = "A Setall continua em segundo plano a limpeza de arquivos e memórias que ainda estiver pendente.";
  switch (notice.kind) {
    case "email_confirmation": return {
      subject: "Você enviou um e-mail à Setall?", title: ["Um e-mail aguarda sua confirmação"],
      paragraphs: ["Um e-mail enviado em seu nome aguarda confirmação. Entre na sua conta e acesse E-mail → Gerenciar para conferir. Se não foi você, ignore este aviso."],
      action: { label: "Abrir Apps de mensagens", path: "/channels" }, reason: "A Setall não conseguiu verificar o remetente de um e-mail enviado com seu endereço de login.",
    };
    case "welcome": return {
      subject: "Boas-vindas à Setall", title: ["Boas-vindas à ", { accent: "Setall" }],
      paragraphs: [
        "Setall é seu colega de trabalho com IA. Peça no chat da web para pesquisar, trabalhar com arquivos e usar os apps que sua equipe conecta.",
        "Você também pode falar com a Setall no Slack, WhatsApp ou Telegram e pedir que ela configure automações.",
      ],
      action: { label: "Abrir a Setall", path: "/chat" }, reason: "Você recebeu este e-mail porque criou uma conta Setall.",
    };
    case "account_deleted": return {
      subject: "Sua conta Setall foi excluída", title: ["Sua conta ", { accent: "foi excluída" }],
      paragraphs: ["Sua conta Setall foi excluída permanentemente, como você confirmou.", deletionCleanup],
      reason: account,
    };
    case "team_deleted": return {
      subject: `A equipe ${notice.team} foi excluída`, title: ["A equipe ", { accent: notice.team }, " foi excluída"],
      paragraphs: [notice.byYou
        ? `Você excluiu permanentemente a equipe ${notice.team} na Setall.`
        : `Um administrador excluiu permanentemente a equipe ${notice.team} na Setall. Os chats, automações e conexões dela foram apagados.`, deletionCleanup],
      reason: `Você recebeu este e-mail porque era membro de ${notice.team}.`,
    };
    case "removed_from_team": return {
      subject: `Você foi removido de ${notice.team}`, title: ["Você foi removido de ", { accent: notice.team }],
      paragraphs: [`Um administrador removeu você da equipe ${notice.team} na Setall. Você não pode mais abrir os chats, arquivos ou automações dela.`],
      note: "Se acha que foi um engano, peça a um administrador da equipe para convidar você de novo.",
      reason: `Você recebeu este e-mail porque era membro de ${notice.team}.`,
    };
    case "role_changed": return {
      subject: `Agora você é ${ROLE["pt-BR"][notice.role]} de ${notice.team}`,
      title: ["Agora você é ", { accent: ROLE["pt-BR"][notice.role] }],
      paragraphs: [notice.role === "admin"
        ? `Um administrador tornou você administrador de ${notice.team} na Setall. Agora você pode convidar pessoas, gerenciar membros e alterar as configurações da equipe.`
        : `Um administrador mudou sua função em ${notice.team} na Setall para membro. Configurações, membros e cobrança passam a ser gerenciados pelos administradores.`],
      action: { label: "Abrir a Setall", path: "/chat" },
      reason: `Você recebeu este e-mail porque é membro de ${notice.team}.`,
    };
    case "invite_accepted": return {
      subject: `${notice.member} entrou em ${notice.team}`, title: [{ accent: notice.member }, " entrou na sua equipe"],
      paragraphs: [`${notice.member} aceitou seu convite e entrou em ${notice.team} na Setall.`],
      action: { label: "Ver membros", path: "/members" }, reason: "Você recebeu este e-mail porque enviou este convite.",
    };
    case "joined_by_link": return {
      subject: `${notice.member} entrou em ${notice.team}`, title: [{ accent: notice.member }, " entrou na sua equipe"],
      paragraphs: [`${notice.member} entrou em ${notice.team} na Setall pelo link de entrada da equipe.`],
      note: "Se você não esperava por isso, remova a pessoa na página Membros e redefina o link de entrada.",
      action: { label: "Ver membros", path: "/members" }, reason: admin(notice.team),
    };
    case "grace_ending": return {
      subject: "O pagamento do seu plano Setall continua pendente", title: ["O pagamento do plano ", { accent: "continua pendente" }],
      paragraphs: [`A fatura de renovação de ${notice.team} não foi paga. Os créditos temporários acabam em ${deadlineText(notice.deadline, "pt-BR")}. Pague a fatura antes disso para manter os créditos do plano deste período.`],
      action: { label: "Ver cobrança", path: "/billing" }, reason: admin(notice.team),
    };
    case "subscription_ended": return {
      subject: "Seu plano Setall terminou", title: ["Seu plano ", { accent: "terminou" }],
      paragraphs: [`O plano de ${notice.team} terminou. Os créditos do plano expiraram e a recarga automática foi desativada. Os créditos de recarga e gratuitos são mantidos.`],
      action: { label: "Escolher um plano", path: "/billing" }, reason: admin(notice.team),
    };
    case "credits_added": return {
      subject: notice.source === "plan" ? "Pagamento recebido: créditos do plano Setall adicionados" : "Pagamento recebido: créditos Setall adicionados",
      title: [{ accent: `${notice.credits} créditos` }, " adicionados"],
      paragraphs: [notice.source === "plan"
        ? `O pagamento do plano de ${notice.team} foi recebido e ${notice.credits} créditos foram adicionados para este período de cobrança.`
        : `O pagamento da recarga de ${notice.team} foi recebido e ${notice.credits} créditos foram adicionados.`],
      action: { label: "Ver cobrança", path: "/billing" }, reason: admin(notice.team),
    };
    case "goal_shared": {
      const subject = notice.offer ? `${notice.owner} quer transferir uma meta para você` : `${notice.owner} compartilhou uma meta com você`;
      return { subject, title: [subject], paragraphs: [notice.title],
        action: { label: "Abrir meta", path: notice.path }, reason: "Você recebeu este e-mail porque foi adicionado a esta meta." };
    }
    case "goal": {
      const subject = { waiting: "Sua meta precisa da sua resposta", paused: "Sua meta foi pausada", finished: "Sua meta foi concluída" }[notice.state];
      return { subject, title: [subject], paragraphs: [notice.title],
        action: { label: "Ver meta", path: notice.path }, reason: "Você recebeu este e-mail porque iniciou esta meta." };
    }
    case "task_failed": return {
      subject: `Sua automação “${notice.task}” não foi concluída`, title: [{ accent: notice.task }, " não foi concluída"],
      paragraphs: [notice.detail],
      action: { label: "Ver esta execução", path: notice.path }, reason: "Você recebeu este e-mail porque criou esta automação.",
    };
    case "task_summary": return {
      subject: notice.subject, title: [notice.subject],
      paragraphs: notice.paragraphs,
      action: { label: "Ver automações", path: notice.path }, reason: "Você recebeu este resumo semanal porque há automações recorrentes que precisam de atenção. Você pode desativá-lo nas configurações da conta.",
    };
    case "task_auto_paused": return {
      subject: `“${notice.task}” foi pausada automaticamente`, title: [{ accent: notice.task }, " foi pausada"],
      paragraphs: [notice.detail],
      action: { label: "Ver automação", path: notice.path }, reason: "Você recebeu este e-mail porque criou esta automação.",
    };
    case "task_creator_left": return {
      ...(notice.count > 1 ? { subject: `${notice.count} automações da equipe foram pausadas`, title: [`${notice.count} automações da equipe foram pausadas`] } : {
        subject: `A automação da equipe “${notice.task}” foi pausada`, title: [{ accent: notice.task }, " foi pausada"],
      }),
      paragraphs: [notice.detail],
      action: { label: "Ver automações", path: notice.path }, reason: admin(notice.team),
    };
    case "doc_requested": return {
      subject: `${notice.member} quer ver “${notice.title}”`, title: [{ accent: notice.member }, " quer ver um documento"],
      paragraphs: [DOC_ACCESS_COPY["pt-BR"][notice.created ? "toCreator" : "toAdmin"](notice.member, notice.title), `O documento é da equipe ${notice.team}. Permita ou recuse na sua conversa com a Setall.`],
      action: { label: DOC_ACCESS_COPY["pt-BR"].answer, path: "/chat" }, reason: "Você recebeu este e-mail porque pode compartilhar este documento.",
    };
    case "doc_shared": return {
      subject: `“${notice.title}” agora está compartilhado com você`, title: [{ accent: notice.title }, " agora está compartilhado com você"],
      paragraphs: [`Você pediu para ver “${notice.title}” na Setall. Agora já pode abrir.`],
      action: { label: DOC_ACCESS_COPY["pt-BR"].open, path: notice.path }, reason: "Você recebeu este e-mail porque pediu para ver este documento.",
    };
    case "plugin_requested": return {
      subject: `${notice.member} pediu o plugin ${notice.plugin}`, title: ["Pedido do plugin ", { accent: notice.plugin }],
      paragraphs: [`${notice.member} pediu a um administrador de ${notice.team} para instalar o plugin ${notice.plugin} na Setall. Você vê o que ele contém antes de instalar.`],
      action: { label: "Ver o plugin", path: notice.path }, reason: admin(notice.team),
    };
    case "skill_submitted": return {
      subject: `${notice.member} enviou a habilidade ${notice.skill}`, title: [{ accent: notice.skill }, " aguarda você"],
      paragraphs: [`${notice.member} enviou a habilidade ${notice.skill} para ${notice.team} na Setall. A equipe pode usá-la depois que um administrador publicar.`],
      action: { label: "Revisar a habilidade", path: notice.path }, reason: admin(notice.team),
    };
    case "skill_decided": return {
      subject: `${notice.skill} foi ${notice.returnReason === null ? "publicada" : "devolvida"}`, title: [{ accent: notice.skill }, notice.returnReason === null ? " foi publicada" : " foi devolvida"],
      paragraphs: notice.returnReason === null
        ? [notice.off ? SKILL_REVIEW_COPY["pt-BR"].toMember.publishedOff(notice.skill, notice.admin) : `${notice.admin} publicou a sua habilidade. Todos em ${notice.team} podem usá-la a partir da próxima conversa.`]
        : [`${notice.admin} devolveu a sua habilidade. O motivo: ${notice.returnReason}`, "Diga à Setall o que mudar e ela envia a habilidade de novo."],
      action: { label: "Abrir a Setall", path: "/chat" }, reason: "Você recebeu este e-mail porque enviou esta habilidade.",
    };
    case "connector_expired": return isHiddenCatalogService(notice.provider) ? {
      subject: `Conexão de ${notice.service} expirou na Setall`, title: ["Conexão de ", { accent: notice.service }, " expirou"],
      paragraphs: [`A conexão de ${notice.service} (${notice.account}) em ${notice.team} expirou e não pode ser reconectada. As automações que dependem dela vão falhar, e as iniciadas por eventos dela continuam pausadas.`],
      action: { label: "Ver conexão", path: servicePath(notice.provider) },
      reason: "Você recebeu este e-mail porque gerencia esta conexão.",
    } : {
      subject: `Reconecte ${notice.service} na Setall`, title: ["Reconecte ", { accent: notice.service }],
      paragraphs: [`O acesso a ${notice.service} (${notice.account}) em ${notice.team} expirou, e a Setall não pode usá-lo até que seja reconectado. As automações que dependem dele vão falhar até lá. As iniciadas por eventos dele ficam pausadas até que alguém as retome.`],
      action: { label: "Reconectar", path: servicePath(notice.provider) },
      reason: "Você recebeu este e-mail porque gerencia esta conexão.",
    };
    case "department_access": return {
      subject: `${notice.member} compartilhou ${notice.service} com ${DEPARTMENT["pt-BR"][notice.department]}`, title: [{ accent: notice.member }, " compartilhou uma conta com o departamento"],
      paragraphs: [`${notice.member} compartilhou a própria conta de ${notice.service} com o departamento ${DEPARTMENT["pt-BR"][notice.department]} de ${notice.team} na Setall. Quem um administrador confirmou nesse departamento pode ler dados com ela nas próprias conversas privadas, mas não altera nada.`],
      note: `Os administradores confirmam os departamentos na página Membros. Só ${notice.member} pode mudar quem usa a conta.`,
      action: { label: "Ver membros", path: "/members" }, reason: admin(notice.team),
    };
    case "mcp_sign_in_lost": return {
      subject: `Entre de novo em ${notice.server} na Setall`, title: ["Entre de novo em ", { accent: notice.server }],
      paragraphs: [notice.personal
        ? `O acesso ao seu servidor MCP pessoal ${notice.server} em ${notice.team} deixou de funcionar. A Setall não pode usar as ferramentas dele até que você entre de novo, e suas automações pessoais que dependem delas vão falhar até lá.`
        : `O acesso ao servidor MCP ${notice.server} em ${notice.team} deixou de funcionar. A Setall não pode usar as ferramentas dele até que um administrador entre de novo, e as automações que dependem delas vão falhar até lá.`],
      action: { label: "Entrar de novo", path: notice.path },
      reason: notice.personal ? "Você recebeu este e-mail porque adicionou este servidor MCP pessoal." : admin(notice.team),
    };
  }
}

function de(notice: Notice): Content {
  const admin = (team: string) => `Sie erhalten diese E-Mail, weil Sie Admin von ${team} sind.`;
  const account = "Sie erhalten diese E-Mail wegen einer Änderung an Ihrem Setall-Konto.";
  const deletionCleanup = "Setall setzt die ausstehende Löschung von Dateien und Erinnerungen im Hintergrund fort.";
  switch (notice.kind) {
    case "email_confirmation": return {
      subject: "Haben Sie Setall eine E-Mail geschickt?", title: ["Eine E-Mail wartet auf Ihre Bestätigung"],
      paragraphs: ["Eine in Ihrem Namen gesendete E-Mail wartet auf Bestätigung. Melden Sie sich an und öffnen Sie E-Mail → Verwalten. Falls die E-Mail nicht von Ihnen stammt, können Sie diesen Hinweis ignorieren."],
      action: { label: "Chat-Apps öffnen", path: "/channels" }, reason: "Setall konnte den Absender einer E-Mail mit Ihrer Anmeldeadresse nicht verifizieren.",
    };
    case "welcome": return {
      subject: "Willkommen bei Setall", title: ["Willkommen bei ", { accent: "Setall" }],
      paragraphs: [
        "Setall ist Ihr KI-Kollege. Bitten Sie Setall im Web-Chat, etwas nachzuschlagen, mit Dateien zu arbeiten und die Apps zu nutzen, die Ihr Team verbindet.",
        "Sie erreichen Setall auch über Slack, WhatsApp oder Telegram und können dort Automatisierungen einrichten lassen.",
      ],
      action: { label: "Setall öffnen", path: "/chat" }, reason: "Sie erhalten diese E-Mail, weil Sie ein Setall-Konto erstellt haben.",
    };
    case "account_deleted": return {
      subject: "Ihr Setall-Konto wurde gelöscht", title: ["Ihr Konto ", { accent: "wurde gelöscht" }],
      paragraphs: ["Ihr Setall-Konto wurde wie bestätigt endgültig gelöscht.", deletionCleanup],
      reason: account,
    };
    case "team_deleted": return {
      subject: `Das Team ${notice.team} wurde gelöscht`, title: ["Das Team ", { accent: notice.team }, " wurde gelöscht"],
      paragraphs: [notice.byYou
        ? `Sie haben das Team ${notice.team} bei Setall endgültig gelöscht.`
        : `Ein Admin hat das Team ${notice.team} bei Setall endgültig gelöscht. Seine Chats, Automatisierungen und Verbindungen sind entfernt.`, deletionCleanup],
      reason: `Sie erhalten diese E-Mail, weil Sie Mitglied von ${notice.team} waren.`,
    };
    case "removed_from_team": return {
      subject: `Sie wurden aus ${notice.team} entfernt`, title: ["Sie wurden aus ", { accent: notice.team }, " entfernt"],
      paragraphs: [`Ein Admin hat Sie aus dem Team ${notice.team} bei Setall entfernt. Sie können seine Chats, Dateien und Automatisierungen nicht mehr öffnen.`],
      note: "Wenn Sie das für einen Fehler halten, bitten Sie einen Admin des Teams, Sie erneut einzuladen.",
      reason: `Sie erhalten diese E-Mail, weil Sie Mitglied von ${notice.team} waren.`,
    };
    case "role_changed": return {
      subject: `Sie sind jetzt ${ROLE.de[notice.role]} von ${notice.team}`,
      title: ["Sie sind jetzt ", { accent: ROLE.de[notice.role] }],
      paragraphs: [notice.role === "admin"
        ? `Ein Admin hat Sie zum Admin von ${notice.team} bei Setall gemacht. Sie können jetzt Personen einladen, Mitglieder verwalten und Team-Einstellungen ändern.`
        : `Ein Admin hat Ihre Rolle in ${notice.team} bei Setall auf Mitglied geändert. Team-Einstellungen, Mitglieder und Abrechnung verwalten jetzt die Admins.`],
      action: { label: "Setall öffnen", path: "/chat" },
      reason: `Sie erhalten diese E-Mail, weil Sie Mitglied von ${notice.team} sind.`,
    };
    case "invite_accepted": return {
      subject: `${notice.member} ist ${notice.team} beigetreten`, title: [{ accent: notice.member }, " ist Ihrem Team beigetreten"],
      paragraphs: [`${notice.member} hat Ihre Einladung angenommen und ist ${notice.team} bei Setall beigetreten.`],
      action: { label: "Mitglieder ansehen", path: "/members" }, reason: "Sie erhalten diese E-Mail, weil Sie diese Einladung gesendet haben.",
    };
    case "joined_by_link": return {
      subject: `${notice.member} ist ${notice.team} beigetreten`, title: [{ accent: notice.member }, " ist Ihrem Team beigetreten"],
      paragraphs: [`${notice.member} ist ${notice.team} bei Setall über den Beitrittslink des Teams beigetreten.`],
      note: "Wenn Sie das nicht erwartet haben, entfernen Sie die Person auf der Seite Mitglieder und setzen Sie den Beitrittslink zurück.",
      action: { label: "Mitglieder ansehen", path: "/members" }, reason: admin(notice.team),
    };
    case "grace_ending": return {
      subject: "Die Zahlung für Ihren Setall-Tarif ist noch offen", title: ["Die Zahlung für Ihren Tarif ", { accent: "ist noch offen" }],
      paragraphs: [`Die Verlängerungsrechnung für ${notice.team} ist unbezahlt. Die vorläufigen Credits enden am ${deadlineText(notice.deadline, "de")}. Bezahlen Sie die Rechnung vorher, um die Tarif-Credits dieses Zeitraums zu behalten.`],
      action: { label: "Abrechnung ansehen", path: "/billing" }, reason: admin(notice.team),
    };
    case "subscription_ended": return {
      subject: "Ihr Setall-Tarif ist beendet", title: ["Ihr Tarif ", { accent: "ist beendet" }],
      paragraphs: [`Der Tarif für ${notice.team} ist beendet. Die Tarif-Credits sind abgelaufen und automatisches Aufladen ist aus. Aufgeladene und kostenlose Credits bleiben erhalten.`],
      action: { label: "Tarif wählen", path: "/billing" }, reason: admin(notice.team),
    };
    case "credits_added": return {
      subject: notice.source === "plan" ? "Zahlung erhalten: Setall-Tarif-Credits gutgeschrieben" : "Zahlung erhalten: Setall-Credits gutgeschrieben",
      title: [{ accent: `${notice.credits} Credits` }, " gutgeschrieben"],
      paragraphs: [notice.source === "plan"
        ? `Die Tarifzahlung für ${notice.team} ist eingegangen und ${notice.credits} Credits wurden für diesen Abrechnungszeitraum gutgeschrieben.`
        : `Die Zahlung für das Aufladen von ${notice.team} ist eingegangen und ${notice.credits} Credits wurden gutgeschrieben.`],
      action: { label: "Abrechnung ansehen", path: "/billing" }, reason: admin(notice.team),
    };
    case "goal_shared": {
      const subject = notice.offer ? `${notice.owner} möchte Ihnen ein Ziel übergeben` : `${notice.owner} hat ein Ziel mit Ihnen geteilt`;
      return { subject, title: [subject], paragraphs: [notice.title],
        action: { label: "Ziel öffnen", path: notice.path }, reason: "Sie erhalten diese E-Mail, weil Sie zu diesem Ziel hinzugefügt wurden." };
    }
    case "goal": {
      const subject = { waiting: "Ihr Ziel wartet auf Ihre Antwort", paused: "Ihr Ziel wurde pausiert", finished: "Ihr Ziel ist erreicht" }[notice.state];
      return { subject, title: [subject], paragraphs: [notice.title],
        action: { label: "Ziel öffnen", path: notice.path }, reason: "Sie erhalten diese E-Mail, weil Sie dieses Ziel gestartet haben." };
    }
    case "task_failed": return {
      subject: `Ihre Automatisierung „${notice.task}“ wurde nicht abgeschlossen`, title: [{ accent: notice.task }, " wurde nicht abgeschlossen"],
      paragraphs: [notice.detail],
      action: { label: "Diesen Durchlauf ansehen", path: notice.path }, reason: "Sie erhalten diese E-Mail, weil Sie diese Automatisierung erstellt haben.",
    };
    case "task_summary": return {
      subject: notice.subject, title: [notice.subject],
      paragraphs: notice.paragraphs,
      action: { label: "Automatisierungen ansehen", path: notice.path }, reason: "Sie erhalten diese wöchentliche Zusammenfassung, weil wiederkehrende Automatisierungen geprüft werden sollten. Sie können sie in den Kontoeinstellungen ausschalten.",
    };
    case "task_auto_paused": return {
      subject: `„${notice.task}“ wurde automatisch pausiert`, title: [{ accent: notice.task }, " wurde pausiert"],
      paragraphs: [notice.detail],
      action: { label: "Automatisierung ansehen", path: notice.path }, reason: "Sie erhalten diese E-Mail, weil Sie diese Automatisierung erstellt haben.",
    };
    case "task_creator_left": return {
      ...(notice.count > 1 ? { subject: `${notice.count} Team-Automatisierungen wurden pausiert`, title: [`${notice.count} Team-Automatisierungen wurden pausiert`] } : {
        subject: `Team-Automatisierung „${notice.task}“ wurde pausiert`, title: [{ accent: notice.task }, " wurde pausiert"],
      }),
      paragraphs: [notice.detail],
      action: { label: "Automatisierungen ansehen", path: notice.path }, reason: admin(notice.team),
    };
    case "doc_requested": return {
      subject: `${notice.member} möchte „${notice.title}“ sehen`, title: [{ accent: notice.member }, " möchte ein Dokument sehen"],
      paragraphs: [DOC_ACCESS_COPY.de[notice.created ? "toCreator" : "toAdmin"](notice.member, notice.title), `Das Dokument gehört zu ${notice.team}. Erlauben Sie es oder lehnen Sie es in Ihrem Chat mit Setall ab.`],
      action: { label: DOC_ACCESS_COPY.de.answer, path: "/chat" }, reason: "Sie erhalten diese E-Mail, weil Sie dieses Dokument freigeben können.",
    };
    case "doc_shared": return {
      subject: `„${notice.title}“ ist jetzt für Sie freigegeben`, title: [{ accent: notice.title }, " ist jetzt für Sie freigegeben"],
      paragraphs: [`Sie wollten „${notice.title}“ in Setall sehen. Jetzt können Sie das Dokument öffnen.`],
      action: { label: DOC_ACCESS_COPY.de.open, path: notice.path }, reason: "Sie erhalten diese E-Mail, weil Sie dieses Dokument sehen wollten.",
    };
    case "plugin_requested": return {
      subject: `${notice.member} bittet um das Plugin ${notice.plugin}`, title: ["Anfrage für das Plugin ", { accent: notice.plugin }],
      paragraphs: [`${notice.member} hat einen Admin von ${notice.team} gebeten, das Plugin ${notice.plugin} in Setall zu installieren. Sie sehen vor der Installation, was es enthält.`],
      action: { label: "Plugin ansehen", path: notice.path }, reason: admin(notice.team),
    };
    case "skill_submitted": return {
      subject: `${notice.member} hat den Skill ${notice.skill} eingereicht`, title: [{ accent: notice.skill }, " wartet auf Sie"],
      paragraphs: [`${notice.member} hat den Skill ${notice.skill} für ${notice.team} in Setall eingereicht. Das Team kann ihn nutzen, sobald ein Admin ihn veröffentlicht.`],
      action: { label: "Skill prüfen", path: notice.path }, reason: admin(notice.team),
    };
    case "skill_decided": return {
      subject: `${notice.skill} wurde ${notice.returnReason === null ? "veröffentlicht" : "zurückgegeben"}`, title: [{ accent: notice.skill }, notice.returnReason === null ? " wurde veröffentlicht" : " wurde zurückgegeben"],
      paragraphs: notice.returnReason === null
        ? [notice.off ? SKILL_REVIEW_COPY.de.toMember.publishedOff(notice.skill, notice.admin) : `${notice.admin} hat Ihren Skill veröffentlicht. Alle in ${notice.team} können ihn ab der nächsten Unterhaltung nutzen.`]
        : [`${notice.admin} hat Ihren Skill zurückgegeben. Der Grund: ${notice.returnReason}`, "Sagen Sie Setall, was geändert werden soll, dann reicht Setall den Skill erneut ein."],
      action: { label: "Setall öffnen", path: "/chat" }, reason: "Sie erhalten diese E-Mail, weil Sie diesen Skill eingereicht haben.",
    };
    case "connector_expired": return isHiddenCatalogService(notice.provider) ? {
      subject: `Verbindung zu ${notice.service} in Setall abgelaufen`, title: [{ accent: notice.service }, "-Verbindung abgelaufen"],
      paragraphs: [`Die Verbindung für ${notice.service} (${notice.account}) in ${notice.team} ist abgelaufen und eine erneute Anmeldung ist nicht mehr möglich. Automatisierungen, die sie brauchen, schlagen fehl, und durch Ereignisse dieses Kontos gestartete bleiben pausiert.`],
      action: { label: "Verbindung ansehen", path: servicePath(notice.provider) },
      reason: "Sie erhalten diese E-Mail, weil Sie diese Verbindung verwalten.",
    } : {
      subject: `${notice.service} in Setall erneut verbinden`, title: [{ accent: notice.service }, " erneut verbinden"],
      paragraphs: [`Die Anmeldung für ${notice.service} (${notice.account}) in ${notice.team} ist abgelaufen. Setall kann sie erst nach dem erneuten Verbinden nutzen, und Automatisierungen, die sie brauchen, schlagen bis dahin fehl. Durch Ereignisse dieses Kontos gestartete bleiben pausiert, bis jemand sie fortsetzt.`],
      action: { label: "Erneut verbinden", path: servicePath(notice.provider) },
      reason: "Sie erhalten diese E-Mail, weil Sie diese Verbindung verwalten.",
    };
    case "department_access": return {
      subject: `${notice.member} hat ${notice.service} mit ${DEPARTMENT.de[notice.department]} geteilt`, title: [{ accent: notice.member }, " hat ein Konto mit der eigenen Abteilung geteilt"],
      paragraphs: [`${notice.member} hat das eigene ${notice.service}-Konto bei Setall mit der Abteilung ${DEPARTMENT.de[notice.department]} von ${notice.team} geteilt. Alle, die ein Admin in dieser Abteilung bestätigt hat, können damit in ihren privaten Chats Daten lesen, aber nichts ändern.`],
      note: `Admins bestätigen Abteilungen auf der Seite „Mitglieder“. Nur ${notice.member} kann ändern, wer das Konto nutzen darf.`,
      action: { label: "Mitglieder ansehen", path: "/members" }, reason: admin(notice.team),
    };
    case "mcp_sign_in_lost": return {
      subject: `Bei ${notice.server} in Setall erneut anmelden`, title: ["Bei ", { accent: notice.server }, " erneut anmelden"],
      paragraphs: [notice.personal
        ? `Die Anmeldung bei Ihrem persönlichen MCP-Server ${notice.server} in ${notice.team} funktioniert nicht mehr. Setall kann seine Tools erst wieder nutzen, wenn Sie sich erneut anmelden. Persönliche Automatisierungen, die sie brauchen, schlagen bis dahin fehl.`
        : `Die Anmeldung beim MCP-Server ${notice.server} in ${notice.team} funktioniert nicht mehr. Setall kann seine Tools erst wieder nutzen, wenn sich ein Admin erneut anmeldet. Automatisierungen, die sie brauchen, schlagen bis dahin fehl.`],
      action: { label: "Erneut anmelden", path: notice.path },
      reason: notice.personal ? "Sie erhalten diese E-Mail, weil Sie diesen persönlichen MCP-Server hinzugefügt haben." : admin(notice.team),
    };
  }
}

const CONTENT: Record<Locale, (notice: Notice) => Content> = { en, zh, "pt-BR": pt, de };

/** Build one notice email. Links point at the deployment's public origin; without one the email has no button. */
export function noticeEmail(to: string, locale: Locale, notice: Notice, baseURL: string | null = appBaseURL() ?? null): EmailMessage {
  const content = CONTENT[locale](notice);
  const origin = baseURL?.replace(/\/+$/, "") ?? null;
  const page = (path: string) => "organizationId" in notice ? withOrg(path, notice.organizationId) : path;
  const action = content.action && origin ? { label: content.action.label, url: `${origin}${page(content.action.path)}` } : undefined;
  const text = [
    ...content.paragraphs,
    ...(content.note ? [content.note] : []),
    ...(action ? [`${action.label}: ${action.url}`] : []),
  ].join("\n\n");
  const html = renderEmailHtml({
    locale,
    subject: content.subject,
    preheader: content.paragraphs[0],
    title: content.title,
    paragraphs: content.paragraphs,
    action,
    note: content.note,
    reason: content.reason,
    baseURL: origin,
  });
  return { to, subject: content.subject, text, html };
}

export type NoticeRecipient = { email: string; locale?: unknown };

/**
 * Send one notice to each recipient in their saved language, one at a time. Placeholder addresses are skipped.
 * Failures are logged by kind only, never with the address. In a Next.js request the emails go out after the response, so
 * a slow mail service never delays the action; the Eve agent and scripts wait for them.
 */
export async function sendNotice(recipients: NoticeRecipient | NoticeRecipient[], notice: Notice | ((locale: Locale) => Notice), sender?: EmailSender | null) {
  const list = (Array.isArray(recipients) ? recipients : [recipients]).filter((r) => r.email && !isPlaceholderEmail(r.email));
  if (!list.length) return;
  const deliver = () => deliverNotice(list, notice, sender);
  try {
    after(deliver);
  } catch {
    await deliver();
  }
}

async function deliverNotice(list: NoticeRecipient[], notice: Notice | ((locale: Locale) => Notice), sender?: EmailSender | null) {
  const send = sender === undefined ? await emailSenderFromEnv() : sender;
  if (!send) return;
  const kind = typeof notice === "function" ? notice("en").kind : notice.kind;
  for (const recipient of list) {
    const locale = emailLocale(recipient.locale);
    try {
      await send(noticeEmail(recipient.email, locale, typeof notice === "function" ? notice(locale) : notice));
    } catch {
      console.warn("[email] Could not send notice", kind);
    }
  }
}

export const MAX_ADMIN_RECIPIENTS = 5;

/** Up to five of a team's earliest verified admins with real addresses, and the team name. */
export async function teamAdminRecipients(organizationId: string) {
  const org = await db.query.organization
    .findFirst({
      where: { id: organizationId },
      columns: { name: true },
      with: {
        members: {
          where: { role: "admin", user: { emailVerified: true } },
          orderBy: { createdAt: "asc", id: "asc" },
          columns: {},
          with: { user: { columns: { id: true, name: true, email: true, locale: true } } },
        },
      },
    })
    .then((row) => row ?? null);
  if (!org) return null;
  const recipients = org.members
    .filter(({ user }) => !isPlaceholderEmail(user.email))
    .slice(0, MAX_ADMIN_RECIPIENTS)
    .map(({ user }) => user);
  return { name: org.name, recipients };
}

/**
 * Email a member's request to the team's admins and wait for it. Returns how many admins it was meant for and the name
 * (or email) of each admin that received it, or null without email.
 */
export async function emailTeamAdmins(organizationId: string, message: (to: string, locale: Locale, team: string) => EmailMessage) {
  const send = await emailSenderFromEnv();
  if (!send) return null;
  const org = await teamAdminRecipients(organizationId);
  if (!org) return { recipients: 0, admins: [] };
  const sent = await Promise.all(org.recipients.map(async (user) => {
    try {
      await send(message(user.email, emailLocale(user.locale), org.name));
      return user.name.trim() || user.email;
    } catch {
      console.error("[email] Failed to send a member's request", organizationId);
      return null;
    }
  }));
  return { recipients: org.recipients.length, admins: sent.filter((name) => name !== null) };
}

/** Run a notice's lookup and send. The action already happened, so a failed lookup is logged and never reaches the caller. */
export async function bestEffortNotice(send: () => Promise<void>) {
  try {
    await send();
  } catch {
    console.warn("[email] Could not prepare a notice");
  }
}

/** Email a team's admins. Errors, including the lookup, are swallowed. */
export async function notifyTeamAdmins(organizationId: string, notice: (team: string, locale: Locale) => Notice) {
  try {
    const org = await teamAdminRecipients(organizationId);
    if (org?.recipients.length) await sendNotice(org.recipients, (locale) => notice(org.name, locale));
  } catch {
    console.warn("[email] Could not notify team admins");
  }
}

function serviceName(provider: string): string {
  return provider.split(/[_-]+/).filter(Boolean).map((word) => word[0]!.toUpperCase() + word.slice(1)).join(" ") || provider;
}

/**
 * A connected account's sign-in expired. A personal account's owner is told; for a team account, the team's admins.
 */
export async function notifyConnectorExpired(connectionId: string) {
  try {
    const row = await db.query.connection
      .findFirst({
        where: { id: connectionId },
        columns: { organizationId: true, provider: true, accountLabel: true },
        with: {
          organization: { columns: { name: true } },
          owner: { columns: {}, with: { user: { columns: { email: true, locale: true } } } },
        },
      })
      .then((value) => value ?? null);
    if (!row?.organization) return;
    const notice = (team: string): Notice => ({
      kind: "connector_expired", organizationId: row.organizationId, team, provider: row.provider, service: serviceName(row.provider), account: row.accountLabel ?? serviceName(row.provider),
    });
    if (row.owner?.user) await sendNotice(row.owner.user, notice(row.organization.name));
    else await notifyTeamAdmins(row.organizationId, notice);
  } catch {
    console.warn("[email] Could not notify about an expired connection");
  }
}

/**
 * A member let their department read with an account of theirs. The team's admins hear of it, because the account itself stays
 * hidden from those outside the department. For the same reason the notice leaves out the account's name.
 */
export async function notifyDepartmentAccess({ organizationId, userId, provider, department }: InTeam & { userId: string; provider: string; department: SharedDepartment }) {
  await bestEffortNotice(async () => {
    const user = await db.query.user.findFirst({ where: { id: userId }, columns: { name: true, email: true } });
    if (user) await notifyTeamAdmins(organizationId, team => ({
      kind: "department_access", organizationId, team, member: user.name.trim() || user.email, service: serviceName(provider), department,
    }));
  });
}

/** The sign-in to an MCP server is gone. A personal server's owner is told; for a team server, the team's admins. */
export async function notifyMcpSignInLost(organizationId: string, id: string, path: string) {
  await bestEffortNotice(async () => {
    const server = await db.query.mcpServer.findFirst({
      where: { id, organizationId },
      columns: { name: true, ownerMemberId: true },
      with: {
        organization: { columns: { name: true } },
        owner: { columns: {}, with: { user: { columns: { email: true, locale: true } } } },
      },
    });
    if (!server) return;
    if (server.ownerMemberId) {
      if (server.owner?.user && server.organization) {
        await sendNotice(server.owner.user, { kind: "mcp_sign_in_lost", organizationId, team: server.organization.name, server: server.name, path, personal: true });
      }
      return;
    }
    await notifyTeamAdmins(organizationId, team => ({ kind: "mcp_sign_in_lost", organizationId, team, server: server.name, path }));
  });
}
