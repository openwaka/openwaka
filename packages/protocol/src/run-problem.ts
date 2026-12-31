import type { JobTask } from "./api";
import type { Locale } from "./locale";

/** The chat apps that a task can send its results to. */
export const CHAT_APPS = { slack: "Slack", teams: "Teams", whatsapp: "WhatsApp", telegram: "Telegram", imessage: "iMessage" };

const en = {
  missed: "Setall was offline at that time.",
  link: (app: string) => `${app} isn't connected to Setall any more. Connect it again in Chat apps.`,
  room: (app: string) => `Setall can't post in that ${app} conversation. Check that it isn't archived and that Setall is still in it.`,
  window: "WhatsApp lets Setall write only within 24 hours of your last message there. Send Setall a message first.",
  credits: "Your team has used up its Setall credits.",
  approval: "A step needed approval, so Setall stopped there.",
  unsent: (app: string) => `The result didn't get to ${app}.`,
  failed: "Something went wrong along the way.",
};

const COPY: Record<Locale, typeof en> = {
  en,
  zh: {
    missed: "到点的时候 Setall 不在线。",
    link: app => `${app} 没和 Setall 连着。请到「聊天应用」里重新连接。`,
    room: app => `Setall 没法发到原来的 ${app} 对话。看看它有没有归档，Setall 还在不在里面。`,
    window: "WhatsApp 只让 Setall 在你发过消息后的 24 小时内回复。先去给 Setall 发一条。",
    credits: "团队的 Setall 积分用完了。",
    approval: "有一步需要批准，Setall 就停在了那里。",
    unsent: app => `结果没能发到 ${app}。`,
    failed: "Setall 做到一半出了问题。",
  },
  "pt-BR": {
    missed: "A Setall estava offline nesse horário.",
    link: app => `O ${app} não está mais conectado à Setall. Conecte de novo em Apps de mensagens.`,
    room: app => `A Setall não consegue publicar nessa conversa do ${app}. Veja se ela foi arquivada e se a Setall ainda participa dela.`,
    window: "O WhatsApp só deixa a Setall escrever até 24 horas depois da sua última mensagem. Mande uma mensagem para ela primeiro.",
    credits: "Sua equipe usou todos os créditos da Setall.",
    approval: "Uma etapa precisava de aprovação, e a Setall parou ali.",
    unsent: app => `O resultado não chegou ao ${app}.`,
    failed: "Algo deu errado no caminho.",
  },
  de: {
    missed: "Setall war zu dieser Zeit offline.",
    link: app => `${app} ist nicht mehr mit Setall verbunden. Verbinden Sie es unter „Chat-Apps“ neu.`,
    room: app => `Setall kann in dieser ${app}-Unterhaltung nicht posten. Prüfen Sie, ob sie archiviert ist und ob Setall noch dabei ist.`,
    window: "Auf WhatsApp darf Setall nur in den 24 Stunden nach Ihrer letzten Nachricht schreiben. Schicken Sie Setall dort zuerst eine Nachricht.",
    credits: "Ihr Team hat sein Setall-Guthaben aufgebraucht.",
    approval: "Ein Schritt brauchte eine Freigabe, daher hat Setall dort angehalten.",
    unsent: app => `Das Ergebnis ist nicht in ${app} angekommen.`,
    failed: "Unterwegs ist etwas schiefgegangen.",
  },
};

/** Why a run brought no result, by the server's code (docs/scheduled-tasks.md). `channel` is where the result was to go. */
export function runProblemText(code: string, channel: JobTask["channel"], locale: Locale): string {
  const copy = COPY[locale];
  const appOf = (name: string) => CHAT_APPS[name as keyof typeof CHAT_APPS] as string | undefined;
  // The code of a problem with an app starts with the app's name.
  const named = appOf(code.split("_")[0]!);
  const app = named ?? appOf(channel) ?? "";
  switch (code) {
    case "missed": return copy.missed;
    case "channel_not_connected": case "whatsapp_not_linked": case "telegram_not_linked": case "imessage_not_linked": return copy.link(app);
    case "slack_task_audience_unavailable": case "teams_recipient_unavailable": return copy.room(app);
    case "whatsapp_window_closed": return copy.window;
    case "credits_exhausted": return copy.credits;
    case "approval_required": return copy.approval;
    default: return named ? copy.unsent(app) : copy.failed;
  }
}
