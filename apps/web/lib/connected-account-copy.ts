import type { AccountKind } from "@waka/protocol/web-chat";
import type { Locale } from "./locale";

/** What admins read when someone connects an ad or social account for the team, in web chat, Slack and email. */

export const isAccountKind = (value: unknown): value is AccountKind => value === "ads" || value === "social";

type Connected = { member: string; service: string; account: string; /** The account was already the team's: only the sign-in is new. */ again: boolean };

const en = {
  someone: "A former member",
  title: ({ member, service, account, again }: Connected) => again
    ? `${member} signed in again to the team's ${service} account ${account}`
    : `${member} connected the ${service} account ${account} for the team`,
  body: {
    ads: "Everyone on the team can use it with Setall now. By default, changes still need approval. Disconnecting removes Setall's access. Campaigns keep running on the platform.",
    social: "Everyone on the team can use it with Setall now. By default, posts still need approval. Disconnecting removes Setall's access. Published posts stay on the platform.",
  } satisfies Record<AccountKind, string>,
  disconnect: "Disconnect",
  disconnected: "Disconnected. Setall can no longer use this account.",
  gone: "This account is no longer connected.",
  adminOnly: "Only a team admin can disconnect this account.",
  failed: "That did not work. The account is still connected. Try again.",
  unknown: "Setall could not confirm that the account was disconnected. Check again in a moment.",
};
export type ConnectedAccountCopy = typeof en;

export const CONNECTED_ACCOUNT_COPY: Record<Locale, ConnectedAccountCopy> = {
  en,
  zh: {
    someone: "已离开的成员",
    title: ({ member, service, account, again }) => again
      ? `${member}重新登录了团队的 ${service} 账号 ${account}`
      : `${member}为团队连接了 ${service} 账号 ${account}`,
    body: {
      ads: "团队里的每个人现在都可以通过 Setall 使用它，改动默认仍需批准。断开后 Setall 不能再访问它，已有的广告系列会继续在平台上运行。",
      social: "团队里的每个人现在都可以通过 Setall 使用它，发帖默认仍需批准。断开后 Setall 不能再访问它，已发布的帖子会留在平台上。",
    },
    disconnect: "断开连接",
    disconnected: "已断开，Setall 不能再使用这个账号。",
    gone: "这个账号已经不在连接中。",
    adminOnly: "只有团队管理员可以断开这个账号。",
    failed: "没有成功，账号仍然连接着，请再试一次。",
    unknown: "Setall 无法确认账号是否已断开，请稍后再查看。",
  },
  "pt-BR": {
    someone: "Uma pessoa que saiu da equipe",
    title: ({ member, service, account, again }) => again
      ? `${member} entrou de novo na conta ${account} do ${service} da equipe`
      : `${member} conectou a conta ${account} do ${service} para a equipe`,
    body: {
      ads: "Todos da equipe já podem usá-la com a Setall. Por padrão, alterações continuam precisando de aprovação. Desconectar remove o acesso da Setall. As campanhas continuam rodando na plataforma.",
      social: "Todos da equipe já podem usá-la com a Setall. Por padrão, postagens continuam precisando de aprovação. Desconectar remove o acesso da Setall. As postagens publicadas continuam na plataforma.",
    },
    disconnect: "Desconectar",
    disconnected: "Desconectada. A Setall não pode mais usar esta conta.",
    gone: "Esta conta não está mais conectada.",
    adminOnly: "Só um administrador da equipe pode desconectar esta conta.",
    failed: "Não funcionou. A conta continua conectada. Tente de novo.",
    unknown: "A Setall não conseguiu confirmar se a conta foi desconectada. Confira de novo daqui a pouco.",
  },
  de: {
    someone: "Ein ehemaliges Mitglied",
    title: ({ member, service, account, again }) => again
      ? `${member} hat sich erneut beim ${service}-Konto ${account} des Teams angemeldet`
      : `${member} hat das ${service}-Konto ${account} für das Team verbunden`,
    body: {
      ads: "Alle im Team können es jetzt mit Setall nutzen. Änderungen brauchen standardmäßig weiterhin eine Freigabe. Beim Trennen verliert Setall den Zugriff. Kampagnen laufen auf der Plattform weiter.",
      social: "Alle im Team können es jetzt mit Setall nutzen. Beiträge brauchen standardmäßig weiterhin eine Freigabe. Beim Trennen verliert Setall den Zugriff. Veröffentlichte Beiträge bleiben auf der Plattform.",
    },
    disconnect: "Trennen",
    disconnected: "Getrennt. Setall kann dieses Konto nicht mehr nutzen.",
    gone: "Dieses Konto ist nicht mehr verbunden.",
    adminOnly: "Nur ein Team-Admin kann dieses Konto trennen.",
    failed: "Das hat nicht geklappt. Das Konto ist weiterhin verbunden. Versuchen Sie es erneut.",
    unknown: "Setall konnte nicht bestätigen, dass das Konto getrennt wurde. Sehen Sie gleich noch einmal nach.",
  },
};

export type DisconnectStatus = "disconnected" | "gone" | "admin_required" | "failed" | "unknown";

export function disconnectOutcome(status: DisconnectStatus, copy: ConnectedAccountCopy) {
  return status === "admin_required" ? copy.adminOnly : copy[status];
}
