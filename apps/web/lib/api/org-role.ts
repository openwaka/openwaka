/** Teams have two roles. Only admin can change team-wide configuration. */
export function isOrgAdminRole(role: string | null | undefined): boolean {
  return role === "admin";
}

type AccountActor = { userId: string; role?: string | null };

/** Admins manage every team account. The member who connected one keeps managing it after sharing it with the whole team. */
export function managesTeamAccount(actor: AccountActor, account: { connectedByUserId: string | null }): boolean {
  return isOrgAdminRole(actor.role) || account.connectedByUserId === actor.userId;
}

type ManagedAccount = { ownerMemberId: string | null; connectedByUserId: string | null; owner: { userId: string } | null };

/** Only the owner manages a private or shared account, whoever else can use it. Team accounts follow managesTeamAccount. */
export function canManageAccount(actor: AccountActor, row: ManagedAccount): boolean {
  return row.ownerMemberId === null ? managesTeamAccount(actor, row) : row.owner?.userId === actor.userId;
}
