import * as tables from "./schema";
import { and, eq, sql } from "drizzle-orm";
import { db, type Where } from "./client";


/** Whose sign-in an account uses: the team's or one member's. A member's account stays "personal" while it is shared. */
export type ConnectionScope = "team" | "personal";
/** Who can use an account: every member, its owner and the confirmed members of one department, its owner and the teammates they picked, or its owner alone. */
export type ConnectionAccessScope = "team" | "department" | "shared" | "personal";

/** Most teammates one account can be shared with. */
export const CONNECTION_SHARE_LIMIT = 50;

/** `other` says only that none of the named departments fits, so its people have nothing in common to share an account with. */
export const NO_DEPARTMENT = "other";

export function connectionAccessScope(row: { ownerMemberId: string | null; department: string | null; memberAccess: readonly unknown[] }): ConnectionAccessScope {
  if (row.ownerMemberId === null) return "team";
  if (row.department !== null) return "department";
  return row.memberAccess.length > 0 ? "shared" : "personal";
}

/**
 * The department that counts for accounts: the one the member is in now, once an admin confirmed exactly that one. Null
 * while they have none or wait for an admin. departmentWhere is the same rule in SQL.
 */
export function confirmedDepartment(row: { department: string | null; confirmedDepartment: string | null } | undefined): string | null {
  return row && row.department !== NO_DEPARTMENT && row.confirmedDepartment === row.department ? row.department : null;
}

/** Accounts shared with the confirmed department this person is in now. Someone without one matches none. */
function departmentWhere(organizationId: string, userId: string): Where<"connection"> {
  const { member } = tables;
  return { ownerMemberId: { isNotNull: true }, RAW: (connection) => sql`${connection.department} = (
    SELECT ${member.department} FROM ${member}
    WHERE ${member.organizationId} = ${organizationId} AND ${member.userId} = ${userId}
      AND ${member.confirmedDepartment} = ${member.department} AND ${member.department} <> ${NO_DEPARTMENT})` };
}

/**
 * Shared account visibility rule: team accounts, the current member's own accounts and accounts a teammate shares with
 * them. Without a trusted user identity, return only team accounts. A scope selects by ownership, so "personal" leaves out
 * accounts owned by a teammate.
 *
 * Accounts shared with the member's confirmed department are left out unless the caller asks for them with `department`. Ask only
 * where departmentReader is honored: colleagues may read with such an account in their private chats and nothing else.
 */
export function visibleConnectionWhere(
  organizationId: string, userId?: string | null, scope?: ConnectionScope, { department = false }: { department?: boolean } = {},
): Where<"connection"> {
  const team = { ownerMemberId: { isNull: true as const } };
  const own: Where<"connection"> = userId
    ? { owner: { organizationId, userId } }
    : { id: { in: [] } };
  if (scope) return { organizationId, ...(scope === "team" ? team : own) };
  const shared: Where<"connection">[] = userId
    ? [{ ownerMemberId: { isNotNull: true }, department: { isNull: true }, memberAccess: { organizationId, member: { organizationId, userId } } }]
    : [];
  if (userId && department) shared.push(departmentWhere(organizationId, userId));
  return { organizationId, OR: [team, own, ...shared] };
}

/** Accounts a member may change: their own, and team accounts when the caller has checked that they are an admin or connected it. */
export function managedConnectionWhere(organizationId: string, userId: string): Where<"connection"> {
  return { organizationId, OR: [{ ownerMemberId: { isNull: true } }, { owner: { organizationId, userId } }] };
}

/** Display-only external name for a team connection. Embed the team ID between the fixed prefix and provider without storing it. */
export function orgConnectionExternalName(orgId: string, provider: string): string {
  return `waka_${orgId}_${provider}`;
}

/** Maximum account name length in code points. Keep names short because the model refers to them verbatim. */
export const ACCOUNT_LABEL_MAX = 40;

/** Trim surrounding whitespace. Return null for empty, overlong or control-character-containing names. */
export function normalizeAccountLabel(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const label = value.trim().replace(/\s+/g, " ");
  if (!label || Array.from(label).length > ACCOUNT_LABEL_MAX) return null;
  if (/[\u0000-\u001f\u007f]/.test(label)) return null;
  return label;
}

/**
 * How long a sign-in attempt (`pending`) may wait for its result. After that it counts as abandoned: the web's confirmPending
 * fails it (a new-account attempt is deleted, a reconnect goes back to `expired`). Lives here so the agent uses the same limit.
 */
export const ATTEMPT_TTL_MS = 60 * 60 * 1000;

/** active can execute; reconnecting has a sign-in in progress that someone must finish; expired must be reconnected. */
export type ConnectionAccountStatus = "active" | "reconnecting" | "expired";

/**
 * The one rule for an account's status, used by the web pages and by the agent's tools and <turn-context>.
 * It reads only the row and `now`, so the agent can tell an abandoned reconnect from a live one without a web read.
 */
export function connectionAccountStatus(
  row: {
    status: string;
    accountLabel: string | null;
    connectedAccountId: string | null;
    providerConfigId: string | null;
    remoteProjectId: string | null;
    updatedAt: Date;
  },
  now: Date,
): ConnectionAccountStatus {
  // An active row without all three SaaS fields cannot execute.
  if (row.status === "active" && row.connectedAccountId && row.providerConfigId && row.remoteProjectId) return "active";
  // A reconnect in progress is not expired: treating it as expired sent a new sign-in link, and using that link
  // restarted the attempt and failed the sign-in the user was finishing. A new-account attempt (no label) is not an account.
  if (row.status === "pending" && row.accountLabel && now.getTime() - row.updatedAt.getTime() <= ATTEMPT_TTL_MS) return "reconnecting";
  // Expired, incomplete, and attempts older than ATTEMPT_TTL_MS (abandoned) all need a new sign-in.
  return "expired";
}

export type ConnectionAccount = {
  id: string;
  provider: string;
  label: string;
  scope: ConnectionScope;
  accessScope: ConnectionAccessScope;
  /** The department it is shared with. */
  department: string | null;
  /** The current member owns this account. False for team accounts and for accounts a teammate shares with them. */
  isOwner: boolean;
  /** Display name of the teammate who shares this account with the current member, otherwise null. */
  sharedBy: string | null;
  /** Whether an admin explicitly enabled this team account for authorized external Slack channels. */
  allowExternalChannels: boolean;
  /** User who connected the account; on a team account they manage it like an admin. Keep it out of model input. */
  connectedByUserId: string | null;
  /** External OOMOL principal selected by the trusted server. Keep it out of model input. */
  subjectId: string;
  /** From connectionAccountStatus. Only active can execute. */
  status: ConnectionAccountStatus;
  connectedAccountId: string | null;
  providerConfigId: string | null;
};

/** The current member has this account through their department, so they may only read with it, in a private chat. */
export function departmentReader(account: Pick<ConnectionAccount, "accessScope" | "isOwner">): boolean {
  return account.accessScope === "department" && !account.isOwner;
}

/**
 * This team's accounts: rows with an account label. `department` adds those shared with the member's department, see
 * visibleConnectionWhere. Each status comes from connectionAccountStatus, the same rule the web uses,
 * so the model is not told an account being reconnected has expired.
 */
export async function listConnectionAccounts(orgId: string, provider?: string, userId?: string | null, connectionId?: string, options?: { department?: boolean }): Promise<ConnectionAccount[]> {
  if (!orgId) return [];
  const rows = await db.query.connection.findMany({
    where: {
      ...visibleConnectionWhere(orgId, userId, undefined, options),
      ...(connectionId && { id: connectionId }),
      accountLabel: { isNotNull: true },
      ...(provider ? { provider } : {}),
    },
    orderBy: { provider: "asc", createdAt: "asc", id: "asc" },
    with: {
      owner: { columns: { userId: true }, with: { user: { columns: { name: true, email: true } } } },
      memberAccess: { columns: { memberId: true }, limit: 1 },
    },
  });
  const now = new Date();
  return rows.flatMap((row) => {
    const label = row.accountLabel ?? "";
    if (!label) return [];
    const isOwner = Boolean(userId) && row.owner?.userId === userId;
    return [
      {
        id: row.id,
        provider: row.provider,
        label,
        scope: row.ownerMemberId ? "personal" : "team",
        accessScope: connectionAccessScope(row),
        department: row.department,
        isOwner,
        sharedBy: row.owner && !isOwner ? row.owner.user.name.trim() || row.owner.user.email.split("@")[0]! : null,
        allowExternalChannels: row.ownerMemberId ? false : row.allowExternalChannels,
        connectedByUserId: row.connectedByUserId,
        subjectId: row.remoteUserId,
        status: connectionAccountStatus(row, now),
        connectedAccountId: row.connectedAccountId,
        providerConfigId: row.providerConfigId,
      },
    ];
  });
}

export type ActiveManagedConnection = {
  id: string;
  provider: string;
  label: string;
  connectedAccountId: string;
  providerConfigId: string;
};

/**
 * SaaS accounts this team can use to execute actions.
 * connectedAccountId identifies the connected account in the project, and providerConfigId identifies the shared
 * configuration.
 */
export async function listActiveManagedConnections(orgId: string, userId?: string | null): Promise<ActiveManagedConnection[]> {
  const accounts = await listConnectionAccounts(orgId, undefined, userId);
  return accounts.flatMap((account) =>
    account.status === "active" && account.connectedAccountId && account.providerConfigId
      ? [
          {
            id: account.id,
            provider: account.provider,
            label: account.label,
            connectedAccountId: account.connectedAccountId,
            providerConfigId: account.providerConfigId,
          },
        ]
      : [],
  );
}

/**
 * When execution reports credential_expired or connected_account_not_found, mark the account expired.
 * Update only an active row that still points to the same remote account so a later reconnect remains valid.
 */
export async function markConnectionExpired(input: { id: string; connectedAccountId: string }): Promise<boolean> {
  const updated = await db
    .update(tables.connection)
    .set({ status: "expired" })
    .where(
      and(
        eq(tables.connection.id, input.id),
        eq(tables.connection.status, "active"),
        eq(tables.connection.connectedAccountId, input.connectedAccountId),
      ),
    )
    .then(({ rowCount }) => ({ count: rowCount ?? 0 }));
  return updated.count === 1;
}
