import { and, asc, desc, eq, gt, inArray, isNull, lte, ne, or } from "drizzle-orm";
import { db, transaction, type Database } from "./client";
import { connection, member, slackConnection, teamRequest as request, teamRequestRecipient as recipient, user } from "./schema";

export type RequestActor = { organizationId: string; userId: string; memberId: string };
type Request = typeof request.$inferSelect;
type Recipient = typeof recipient.$inferSelect;
type Draft = Pick<Request, "title" | "summary" | "prompt" | "senderPlatform"> &
  Partial<Pick<Request, "note" | "dueAt" | "requestedConnectionProvider" | "senderChannelId" | "senderThreadId">> &
  { recipients: "all" | string[] };

export class TeamRequestError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

function missing(): never { throw new TeamRequestError("not_found", 404); }

async function currentMember(actor: RequestActor, database: Database) {
  const row = await database.query.member.findFirst({
    where: { id: actor.memberId, organizationId: actor.organizationId, userId: actor.userId },
    columns: { id: true }, with: { user: { columns: { name: true } } },
  });
  return row ?? missing();
}

export async function createTeamRequest(actor: RequestActor, { recipients, ...draft }: Draft) {
  if (!draft.prompt.trim() && !draft.requestedConnectionProvider) throw new TeamRequestError("A prompt or app is required.");
  return transaction(async tx => {
    const sender = await currentMember(actor, tx);
    const others = await tx.query.member.findMany({
      where: { organizationId: actor.organizationId, id: { ne: actor.memberId } },
      columns: { id: true, userId: true }, with: { user: { columns: { name: true, email: true } } },
    });
    const targets = recipients === "all" ? others : [...new Set(recipients.map(value => {
      const term = value.trim().toLowerCase();
      const matches = others.filter(m => m.id === value || m.user.email.toLowerCase() === term || m.user.name.toLowerCase() === term);
      if (matches.length !== 1) throw new TeamRequestError("Use a unique teammate name, email or member ID. You cannot target yourself.");
      return matches[0];
    }))];
    if (!targets.length && recipients !== "all") throw new TeamRequestError("Choose at least one teammate.");
    const [created] = await tx.insert(request).values({
      ...draft, prompt: draft.prompt.trim() ? draft.prompt : "",
      organizationId: actor.organizationId, senderMemberId: actor.memberId, senderUserId: actor.userId,
      audience: recipients === "all" ? "all" : "specific",
    }).returning();
    const rows = targets.length ? await tx.insert(recipient).values(targets.map(m => ({
      requestId: created.id, organizationId: created.organizationId, recipientMemberId: m.id, recipientUserId: m.userId,
    }))).returning() : [];
    return { request: created, sender: sender.user.name, recipients: rows };
  });
}

const accepted = new Set<Recipient["status"]>(["accepted", "running", "completed", "failed"]);

function shareable(actor: RequestActor, provider: string) {
  return and(eq(connection.organizationId, actor.organizationId), eq(connection.ownerMemberId, actor.memberId),
    eq(connection.connectedByUserId, actor.userId), eq(connection.provider, provider), eq(connection.status, "active"),
    ne(connection.connectedAccountId, ""), ne(connection.providerConfigId, ""), ne(connection.remoteProjectId, ""));
}

function visible(actor: RequestActor, id?: string) {
  const mine = and(eq(recipient.recipientMemberId, actor.memberId), eq(recipient.organizationId, actor.organizationId));
  return and(eq(request.organizationId, actor.organizationId), id === undefined ? undefined : eq(request.id, id),
      or(eq(request.senderMemberId, actor.memberId), eq(request.audience, "all"),
        inArray(request.id, db.select({ id: recipient.requestId }).from(recipient).where(mine))));
}

export async function canReviewTeamRequest(actor: RequestActor, id: string) {
  return !!await db.$count(request, visible(actor, id));
}

/** Only the sender receives other people's edits and results. All-team links also work for later joiners. */
export async function listTeamRequests(actor: RequestActor, id?: string) {
  await currentMember(actor, db);
  const rows = await db.select({ request, sender: user.name }).from(request)
    .leftJoin(user, eq(user.id, request.senderUserId))
    .where(visible(actor, id))
    .orderBy(desc(request.createdAt));
  if (!rows.length) return [];
  const people = await db.select({
    requestId: recipient.requestId, mine: recipient.recipientMemberId, name: user.name, status: recipient.status,
    reportText: recipient.reportText, editedPrompt: recipient.editedPrompt, reportedAt: recipient.reportedAt,
  }).from(recipient).innerJoin(user, eq(user.id, recipient.recipientUserId))
    .where(and(eq(recipient.organizationId, actor.organizationId), inArray(recipient.requestId, rows.map(r => r.request.id))))
    .orderBy(asc(user.name));
  const byRequest = new Map<string, typeof people>();
  for (const person of people) {
    const group = byRequest.get(person.requestId) ?? [];
    group.push(person);
    byRequest.set(person.requestId, group);
  }
  return rows.map(({ request: r, sender }) => {
    const sent = r.senderMemberId === actor.memberId;
    const members = byRequest.get(r.id) ?? [];
    const own = members.find(p => p.mine === actor.memberId);
    return {
      id: r.id, title: r.title, summary: r.summary, prompt: r.prompt, note: r.note, provider: r.requestedConnectionProvider,
      dueAt: r.dueAt?.toISOString() ?? null, sender, sent, withdrawn: r.status === "withdrawn",
      status: own?.status ?? (r.status === "withdrawn" ? "withdrawn" : "pending"),
      people: members.filter(p => sent || p === own).map(p => ({
        name: p.name, status: p.status, editedPrompt: p.editedPrompt, reportText: p.reportText,
      })),
      counts: {
        total: members.length, accepted: members.filter(p => accepted.has(p.status)).length,
        declined: members.filter(p => p.status === "declined").length,
        pending: members.filter(p => p.status === "pending").length,
        reported: members.filter(p => p.reportedAt).length,
      },
    };
  });
}

export async function reviewTeamRequest(actor: RequestActor, id: string) {
  const [item] = await listTeamRequests(actor, id);
  if (!item) return null;
  const pending = !item.sent && !item.withdrawn && item.status === "pending";
  const accounts = pending && item.provider ? await db.select({ id: connection.id, label: connection.accountLabel })
    .from(connection).where(shareable(actor, item.provider)).orderBy(asc(connection.accountLabel)) : [];
  const slack = pending && !!await db.$count(slackConnection, eq(slackConnection.organizationId, actor.organizationId));
  return { item, accounts, slack };
}

export async function withdrawTeamRequest(actor: RequestActor, id: string) {
  return transaction(async tx => {
    await currentMember(actor, tx);
    const [changed] = await tx.update(request).set({ status: "withdrawn", withdrawnAt: new Date() })
      .where(and(eq(request.id, id), eq(request.organizationId, actor.organizationId),
        eq(request.senderMemberId, actor.memberId), eq(request.status, "open"))).returning();
    if (!changed) missing();
    const cancelled = await tx.update(recipient).set({ status: "withdrawn" })
      .where(and(eq(recipient.requestId, id), eq(recipient.status, "pending")));
    return { withdrawn: cancelled.rowCount, continuing: await tx.$count(recipient,
      and(eq(recipient.requestId, id), inArray(recipient.status, ["accepted", "running"]))) };
  });
}

type Decision = { decision: "decline" } | {
  decision: "accept"; editedPrompt?: string; sharedConnectionId?: string; runChannel?: "web" | "slack_dm";
};

export async function decideTeamRequest(actor: RequestActor, id: string, input: Decision) {
  return transaction(async tx => {
    const me = await currentMember(actor, tx);
    // Serialize with withdrawal before materializing a later joiner's decision.
    const [r] = await tx.select().from(request).where(and(eq(request.id, id),
      eq(request.organizationId, actor.organizationId))).for("update");
    if (!r || r.senderMemberId === me.id || r.senderUserId === actor.userId) missing();
    const mine = and(eq(recipient.requestId, id), eq(recipient.organizationId, r.organizationId),
      eq(recipient.recipientMemberId, me.id), eq(recipient.recipientUserId, actor.userId));
    const [prior] = await tx.select().from(recipient).where(mine);
    if (!prior && r.audience !== "all") missing();
    if (r.status !== "open" || (prior && prior.status !== "pending")) throw new TeamRequestError("already_decided", 409);
    if (!prior) await tx.insert(recipient).values({
      organizationId: r.organizationId, requestId: id, recipientMemberId: me.id, recipientUserId: actor.userId,
    });
    const decidedAt = new Date();
    const values: Partial<Recipient> = { status: "declined", decidedAt };
    if (input.decision === "accept") {
      const prompt = input.editedPrompt ?? r.prompt;
      if (!!prompt.trim() !== !!r.prompt) throw new TeamRequestError("invalid_prompt");
      if (input.sharedConnectionId) {
        if (!r.requestedConnectionProvider) throw new TeamRequestError("invalid_connection");
        // Scope is ownerMemberId. Keep the provider's original remoteUserId to use the existing grant.
        const [shared] = await tx.update(connection).set({ ownerMemberId: null, allowExternalChannels: false })
          .where(and(eq(connection.id, input.sharedConnectionId), shareable(actor, r.requestedConnectionProvider)))
          .returning({ id: connection.id });
        if (!shared) throw new TeamRequestError("invalid_connection");
        values.sharedConnectionId = shared.id;
      }
      if (r.prompt) {
        if (input.runChannel === "slack_dm" && !await tx.$count(slackConnection, eq(slackConnection.organizationId, r.organizationId))) {
          throw new TeamRequestError("slack_unavailable");
        }
        values.status = "accepted";
        values.runChannel = input.runChannel ?? "web";
        if (prompt !== r.prompt) values.editedPrompt = prompt;
      } else {
        values.status = "completed";
        values.reportedAt = decidedAt;
        values.reportText = values.sharedConnectionId ? "Shared a connection with the team." : "No connection was shared.";
      }
    }
    const [row] = await tx.update(recipient).set(values).where(and(mine, eq(recipient.status, "pending"))).returning();
    if (!row) throw new TeamRequestError("already_decided", 409);
    return { request: r, recipient: row, name: me.user.name };
  });
}

export async function claimTeamRequestRun(id: string, actor?: RequestActor) {
  return transaction(async tx => {
    const [row] = await tx.update(recipient).set({ status: "running" }).where(and(
      eq(recipient.id, id), eq(recipient.status, "accepted"),
      actor && eq(recipient.organizationId, actor.organizationId), actor && eq(recipient.recipientMemberId, actor.memberId),
      actor && eq(recipient.recipientUserId, actor.userId),
    )).returning();
    if (!row || !row.recipientUserId) return null;
    const identity = { organizationId: row.organizationId, memberId: row.recipientMemberId, userId: row.recipientUserId };
    await currentMember(identity, tx);
    const [r] = await tx.select().from(request).where(eq(request.id, row.requestId));
    return { actor: identity, recipient: row, prompt: row.editedPrompt ?? r.prompt, title: r.title };
  });
}

export async function finishTeamRequest(actor: RequestActor, id: string, reportText: string, failed: boolean) {
  const [row] = await db.update(recipient).set({
    status: failed ? "failed" : "completed", reportedAt: new Date(), reportText, needsSenderAttention: failed,
  }).where(and(eq(recipient.id, id), eq(recipient.status, "running"), eq(recipient.organizationId, actor.organizationId),
    eq(recipient.recipientMemberId, actor.memberId), eq(recipient.recipientUserId, actor.userId))).returning();
  if (!row) return null;
  const [r] = await db.select().from(request).where(eq(request.id, row.requestId));
  if (!r) return null;
  const me = await currentMember(actor, db);
  return { request: r, recipient: row, name: me.user.name };
}

export async function claimTeamRequestReminders(now: Date) {
  const due = and(eq(request.status, "open"), gt(request.dueAt, now),
    lte(request.dueAt, new Date(now.getTime() + 86_400_000)), eq(recipient.status, "pending"),
    or(isNull(recipient.remindedDueAt), ne(recipient.remindedDueAt, request.dueAt)));
  return db.update(recipient).set({ remindedDueAt: request.dueAt }).from(request)
    .where(and(eq(request.id, recipient.requestId), due))
    .returning({ id: recipient.id, memberId: recipient.recipientMemberId, requestId: request.id,
      organizationId: request.organizationId, title: request.title, summary: request.summary });
}
