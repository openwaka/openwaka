import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, asc, desc, eq, exists, gt, inArray, isNotNull, isNull, lt, lte, ne, notExists, or, sql } from "drizzle-orm";
import { db, transaction, type Database } from "./client";
import { openChannelSecret, sealChannelSecret } from "./channel-secret";
import { ensureChat, webThreadId } from "./chat";
import { connectionAccountStatus, visibleConnectionWhere } from "./connector";
import { eventSource as source, eventHandler as handler, eventHandlerRun as run, chatStateCache, message, type ConnectorCursor } from "./schema";

type Actor = { organizationId: string; userId: string };
type Source = typeof source.$inferSelect;
type Handler = typeof handler.$inferSelect;
type SourceInput = { kind: "webhook"; name: string; authMode: NonNullable<Source["webhookAuthMode"]> }
  | { kind: "slack_channel"; name: string; slackTeamId: string; slackChannelId: string | null }
  | { kind: "connector_trigger"; name: string; connectionId: string; triggerType: string; config: Record<string, unknown> }
  | { sourceId: string };
type Instruction = Pick<Handler, "title" | "instruction"> & Partial<Pick<Handler, "filterDescription" | "handlerType" | "scriptSource" | "deliveryChannel">>;

export const MAX_SCRIPT_SOURCE = 16_000;
export class EventHandlerConfigError extends Error {}

/** Match the event_handler_script_cfg constraint, so callers get a readable error instead of a database one. */
function validScript(type: Handler["handlerType"], source?: string | null) {
  if (type === "agent") {
    if (source != null) throw new EventHandlerConfigError("Only a script handler can have a script.");
    return null;
  }
  const script = source?.trim();
  if (!script) throw new EventHandlerConfigError("A script handler needs a script.");
  if (script.length > MAX_SCRIPT_SOURCE || script.includes("\0")) {
    throw new EventHandlerConfigError("The script must be text of at most " + MAX_SCRIPT_SOURCE + " characters.");
  }
  return script;
}

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
function setupToken() {
  const token = randomBytes(32).toString("hex");
  return { token, changes: { setupTokenHash: hash(token), setupTokenExpiresAt: new Date(Date.now() + 30 * 60_000), setupTokenConsumedAt: null } };
}

async function membership(actor: Actor, tx: Database) {
  const member = await tx.query.member.findFirst({
    where: { organizationId: actor.organizationId, userId: actor.userId }, columns: { id: true, role: true },
  });
  if (!member) throw new Error("A current member is required.");
  return member;
}

// Select only public fields. Even authorized list and management calls never load credentials.
export async function eventTriggers(actor: Actor, tx: Database = db) {
  const member = await membership(actor, tx);
  const visible = and(eq(source.organizationId, actor.organizationId), or(isNull(source.ownerMemberId), eq(source.ownerMemberId, member.id)));
  const rows = await tx.select({
    id: source.id, name: source.name, kind: source.kind, status: source.status, slackChannelId: source.slackChannelId,
    webhookAuthMode: source.webhookAuthMode, lastEventAt: source.lastEventAt, createdByUserId: source.createdByUserId,
    ownerMemberId: source.ownerMemberId, connectorService: source.connectorService, connectorTriggerType: source.connectorTriggerType,
    connectorConfig: source.connectorConfig, lastError: source.lastError,
  }).from(source).where(visible).orderBy(source.name);
  const sources = rows.map(({ createdByUserId, ownerMemberId, ...item }) => ({
    ...item, personal: ownerMemberId !== null, canManage: ownerMemberId !== null || member.role === "admin" || createdByUserId === actor.userId,
  }));
  const byId = new Map(sources.map(item => [item.id, item]));
  // A run skipped because its handler was paused has no output summary and did not run.
  const latest = tx.select({ status: run.status, output: run.outputSummary }).from(run).where(and(
    eq(run.handlerId, handler.id), inArray(run.status, ["completed", "failed", "skipped"]),
    or(ne(run.status, "skipped"), isNotNull(run.outputSummary)),
  )).orderBy(desc(run.createdAt)).limit(1).as("latest");
  const handlers = await tx.select({ item: handler, status: latest.status, output: latest.output }).from(handler)
    .leftJoinLateral(latest, sql`true`).where(and(eq(handler.organizationId, actor.organizationId),
      inArray(handler.sourceId, [...byId.keys()]), or(eq(handler.visibility, "org"), eq(handler.createdByUserId, actor.userId))))
    .orderBy(handler.title);
  const items = handlers.map(({ item: { createdByUserId, ...item }, status, output }) => ({
    ...item, source: byId.get(item.sourceId)!, canManage: createdByUserId === actor.userId || member.role === "admin",
    // Results go to the creator's private chat, so teammates see only how the run ended.
    lastRun: status && { status, output: item.handlerType === "script" && createdByUserId === actor.userId ? output : null },
  }));
  return { sources, items };
}

/** The columns of a new source. A personal account makes a personal source, which only its owner can see. */
async function newSource(actor: Actor, memberId: string, input: Exclude<SourceInput, { sourceId: string }>, tx: Database) {
  switch (input.kind) {
    case "slack_channel":
      return { ownerMemberId: memberId, slackTeamId: input.slackTeamId, slackChannelId: input.slackChannelId, slackEventTypes: ["message"] };
    case "webhook":
      return { webhookAuthMode: input.authMode, webhookSecretSealed: sealChannelSecret(randomBytes(32).toString("hex")) };
    case "connector_trigger": {
      const account = await tx.query.connection.findFirst({
        where: { ...visibleConnectionWhere(actor.organizationId, actor.userId), id: input.connectionId },
      });
      if (!account || connectionAccountStatus(account, new Date()) !== "active") throw new EventHandlerConfigError("Connect or reconnect the account first.");
      return {
        ownerMemberId: account.ownerMemberId, connectionId: account.id, connectorService: account.provider,
        connectorTriggerType: input.triggerType, connectorConfig: input.config, nextPollAt: new Date(),
      };
    }
  }
}

export async function createEventTrigger(actor: Actor, input: SourceInput, instruction: Instruction) {
  const handlerType = instruction.handlerType ?? "agent";
  const scriptSource = validScript(handlerType, instruction.scriptSource);
  return transaction(async tx => {
    const member = await membership(actor, tx);
    const common = { organizationId: actor.organizationId, createdByUserId: actor.userId };
    if (instruction.deliveryChannel === "slack_dm" &&
        !await tx.query.slackConnection.findFirst({ where: { organizationId: actor.organizationId }, columns: { id: true } })) {
      throw new EventHandlerConfigError("Slack is not connected. Connect Slack to the team first, or deliver to web chat.");
    }
    let parent;
    let token;
    if ("sourceId" in input) {
      const existing = (await eventTriggers(actor, tx)).sources.find(item => item.id === input.sourceId && item.canManage);
      if (!existing) throw new Error("Event source unavailable.");
      parent = existing;
    } else {
      const setup = input.kind === "webhook" ? setupToken() : null;
      token = setup?.token;
      const [created] = await tx.insert(source).values({
        ...common, name: input.name, kind: input.kind, ...await newSource(actor, member.id, input, tx), ...setup?.changes,
      }).returning({ id: source.id, kind: source.kind, ownerMemberId: source.ownerMemberId });
      parent = { ...created, personal: created.ownerMemberId !== null };
    }
    const [created] = await tx.insert(handler).values({
      ...common, sourceId: parent.id, visibility: parent.personal ? "personal" : "org",
      title: instruction.title, instruction: instruction.instruction, filterDescription: instruction.filterDescription,
      handlerType, scriptSource, deliveryChannel: instruction.deliveryChannel,
    }).returning({ id: handler.id });
    return { sourceId: parent.id, kind: parent.kind, handlerId: created.id, token };
  });
}

type Change = "delete" | { status: Handler["status"] } | { instruction?: string; scriptSource?: string | null };
export async function changeEventHandler(actor: Actor, id: string, change: Change) {
  return transaction(async tx => {
    const current = (await eventTriggers(actor, tx)).items.find(item => item.id === id && item.canManage);
    if (!current) return null;
    const where = and(eq(handler.id, id), eq(handler.organizationId, actor.organizationId));
    if (change === "delete") {
      const [deleted] = await tx.delete(handler).where(where).returning({ id: handler.id });
      return deleted ? current : null;
    }
    const [next] = await tx.update(handler).set({
      ...change,
      ...("scriptSource" in change && change.scriptSource !== undefined && { scriptSource: validScript(current.handlerType, change.scriptSource) }),
      ...("status" in change && change.status === "active" && current.status === "paused" && { consecutiveFailures: 0, lastError: null }),
    }).where(where).returning();
    return next ? { ...current, status: next.status, instruction: next.instruction, scriptSource: next.scriptSource, lastError: next.lastError, consecutiveFailures: next.consecutiveFailures, updatedAt: next.updatedAt } : null;
  });
}

export async function issueWebhookSetup(actor: Actor, sourceId: string) {
  return transaction(async tx => {
    const item = (await eventTriggers(actor, tx)).sources.find(s => s.id === sourceId && s.kind === "webhook" && s.canManage);
    if (!item) return null;
    const { token, changes } = setupToken();
    const updated = await tx.update(source).set(changes).where(eq(source.id, sourceId));
    return updated.rowCount ? token : null;
  });
}

export async function webhookSetup(token: string, userId: string, consume: boolean, tx?: Database) {
  const missing = { state: "missing" } as const;
  const expired = { state: "expired" } as const;
  if (!/^[a-f0-9]{64}$/.test(token)) return missing;
  const runInTx = async (dbTx: Database) => {
    const key = hash(token);
    const item = await dbTx.query.eventSource.findFirst({
      where: { setupTokenHash: key, kind: "webhook" },
      columns: { id: true, organizationId: true, createdByUserId: true, ownerMemberId: true, setupTokenConsumedAt: true, setupTokenExpiresAt: true },
    });
    if (!item) return missing;
    const member = await dbTx.query.member.findFirst({ where: { organizationId: item.organizationId, userId }, columns: { id: true, role: true } });
    if (!member || (item.ownerMemberId ? item.ownerMemberId !== member.id : member.role !== "admin" && item.createdByUserId !== userId)) return missing;
    if (item.setupTokenConsumedAt || !item.setupTokenExpiresAt || item.setupTokenExpiresAt <= new Date()) return expired;
    if (!consume) return { state: "ready" } as const;
    const nowUtc = sql`clock_timestamp() AT TIME ZONE 'UTC'`;
    const [row] = await dbTx.update(source).set({ setupTokenConsumedAt: nowUtc }).where(and(
      eq(source.id, item.id), eq(source.setupTokenHash, key), isNull(source.setupTokenConsumedAt), gt(source.setupTokenExpiresAt, nowUtc),
    )).returning({ sealed: source.webhookSecretSealed, mode: source.webhookAuthMode });
    if (!row?.sealed) return expired;
    return { state: "ready", sourceId: item.id, mode: row.mode, secret: openChannelSecret(row.sealed) } as const;
  };
  return tx ? runInTx(tx) : transaction(runInTx);
}

const pending = inArray(run.status, ["queued", "running"]);
const LIMIT = 240;
export const SCRIPT_CONCURRENT_LIMIT = 10;
export const SCRIPT_MINUTE_LIMIT = 30;

// Serialize admission across sources in the same workspace. Count events once even when several handlers match.
export async function enqueueEvent(organizationId: string, sourceId: string, bytes: number, handlerId?: string) {
  return transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"event:" + organizationId}, 0))`);
    const parent = await tx.query.eventSource.findFirst({ where: { organizationId, id: sourceId, status: "active" }, columns: { kind: true } });
    if (!parent) return { status: 409, runs: [] } as const;
    const targets = await tx.select({ handlerId: handler.id, handlerType: handler.handlerType }).from(handler).where(and(
      eq(handler.organizationId, organizationId), eq(handler.sourceId, sourceId), eq(handler.status, "active"),
      handlerId ? eq(handler.id, handlerId) : undefined,
    )).limit(LIMIT + 1);
    const now = Date.now();
    const key = { keyPrefix: "event-source", cacheKey: sourceId };
    const row = await tx.query.chatStateCache.findFirst({ where: key, columns: { value: true } });
    const recent = row ? (JSON.parse(row.value) as number[]).filter(time => time > now - 60_000) : [];
    if (recent.length >= LIMIT || (await tx.$count(run, and(eq(run.organizationId, organizationId), pending))) + targets.length > LIMIT) {
      return { status: 429, runs: [] } as const;
    }
    const scriptTargets = targets.filter(target => target.handlerType === "script").length;
    const scriptKey = { keyPrefix: "event-script-org", cacheKey: organizationId };
    let scriptRecent: number[] | null = null;
    if (scriptTargets > 0) {
      const [{ count: pendingScripts }] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(run)
        .innerJoin(handler, eq(run.handlerId, handler.id))
        .where(and(eq(run.organizationId, organizationId), pending, eq(handler.handlerType, "script")));
      const scriptRow = await tx.query.chatStateCache.findFirst({ where: scriptKey, columns: { value: true } });
      scriptRecent = scriptRow ? (JSON.parse(scriptRow.value) as number[]).filter(time => time > now - 60_000) : [];
      if (pendingScripts + scriptTargets > SCRIPT_CONCURRENT_LIMIT || scriptRecent.length + scriptTargets > SCRIPT_MINUTE_LIMIT) {
        return { status: 429, runs: [] } as const;
      }
    }
    const window = { value: JSON.stringify([...recent, now]), expiresAt: new Date(now + 60_000) };
    await tx.insert(chatStateCache).values({ ...key, ...window }).onConflictDoUpdate({
      target: [chatStateCache.keyPrefix, chatStateCache.cacheKey], set: window,
    });
    if (scriptTargets > 0 && scriptRecent) {
      const scriptWindow = { value: JSON.stringify([...scriptRecent, ...Array<number>(scriptTargets).fill(now)]), expiresAt: new Date(now + 60_000) };
      await tx.insert(chatStateCache).values({ ...scriptKey, ...scriptWindow }).onConflictDoUpdate({
        target: [chatStateCache.keyPrefix, chatStateCache.cacheKey], set: scriptWindow,
      });
    }
    await tx.update(source).set({ lastEventAt: new Date(now), lastError: null }).where(eq(source.id, sourceId));
    const runs = targets.length ? await tx.insert(run).values(targets.map(({ handlerId: id }) => ({
      handlerId: id, organizationId, sourceId, status: "queued" as const, eventSummary: parent.kind + " · " + bytes + " bytes",
    }))).returning({ id: run.id }) : [];
    return { status: 202, runs } as const;
  });
}

type Outcome = "failed" | "completed" | "skipped";
type SettleOptions = { countFailure?: boolean };
/** Settle a run that did its work. "skipped" means a script ran and had nothing to report, so it clears earlier failures too. */
export function finishEventRun(id: string, status: Outcome, error?: string | null, outputSummary?: string, options?: SettleOptions) {
  return transaction(tx => settleRun(tx, id, status, error, outputSummary, options));
}

async function settleRun(tx: Database, id: string, status: Outcome, error?: string | null, outputSummary?: string, options?: SettleOptions) {
  const now = new Date();
  const [done] = await tx.update(run).set({
    status, errorMessage: error ?? null, finishedAt: now, outputSummary: outputSummary ?? (status === "completed" ? "Completed" : null),
  }).where(and(eq(run.id, id), pending)).returning({ handlerId: run.handlerId, organizationId: run.organizationId });
  if (!done) return;
  const failed = status === "failed";
  const countFailure = failed && options?.countFailure !== false;
  const [{ handlerType }] = await tx.update(handler).set({
    lastRunAt: now, lastError: error ?? null,
    ...(failed
      ? countFailure
        ? {
          consecutiveFailures: sql`${handler.consecutiveFailures} + 1`,
          status: sql`CASE WHEN ${handler.consecutiveFailures} >= 2 THEN 'paused' ELSE ${handler.status} END`,
        }
        : {}
      : { consecutiveFailures: 0 }),
  }).where(eq(handler.id, done.handlerId)).returning({ handlerType: handler.handlerType });
  return { ...done, handlerType };
}

// Interrupted admissions cannot be replayed. Reap abandoned slots even if no new event arrives.
export async function expireEventRuns() {
  await db.delete(chatStateCache).where(and(inArray(chatStateCache.keyPrefix, ["event-source", "event-script-org"]), lt(chatStateCache.expiresAt, new Date())));
  const stale = await db.select({ id: run.id }).from(run).where(and(pending, lt(run.createdAt, new Date(Date.now() - 30 * 60_000)))).limit(240);
  for (const item of stale) await finishEventRun(item.id, "failed", "Event run timed out.");
}

export async function startEventRun(id: string) {
  return transaction(async tx => {
    const [job] = await tx.update(run).set({ status: "running", startedAt: new Date() }).where(and(
      eq(run.id, id), eq(run.status, "queued"),
    )).returning();
    if (!job) return;
    const { organizationId } = job;
    const item = await tx.query.eventHandler.findFirst({ where: { organizationId, id: job.handlerId } });
    const parent = await tx.query.eventSource.findFirst({ where: { organizationId, id: job.sourceId }, columns: { status: true, ownerMemberId: true } });
    if (!item || item.status !== "active" || parent?.status !== "active") {
      // Nothing ran, so keep the handler's failure count and last run.
      await tx.update(run).set({ status: "skipped", finishedAt: new Date() }).where(eq(run.id, id));
      return;
    }
    const userId = item.createdByUserId;
    const recipient = userId && await tx.query.member.findFirst({ where: { organizationId, userId }, columns: { id: true } });
    if (!recipient || !userId || (parent.ownerMemberId && parent.ownerMemberId !== recipient.id)) {
      await settleRun(tx, id, "failed", "The creator is no longer a team member.");
      return;
    }
    const started = { item, memberId: recipient.id, userId, turnId: randomUUID(), segmentId: randomUUID() };
    // Finding the creator's Slack DM takes calls to Slack, so that chat is recorded later, outside this transaction.
    if (item.deliveryChannel === "slack_dm") return { ...started, chat: null };
    const threadId = webThreadId(recipient.id);
    const chat = item.targetChatId
      ? await tx.query.chat.findFirst({ where: { id: item.targetChatId, organizationId } })
      : await ensureChat({ organizationId, platform: "web", chatType: "p2p", channelId: threadId, threadRootId: recipient.id }, tx);
    if (!chat || chat.platform !== "web" || chat.threadRootId !== recipient.id || chat.channelId !== threadId) {
      await settleRun(tx, id, "failed", "Delivery chat unavailable.");
      return;
    }
    if (item.handlerType === "agent") await recordTurn(tx, id, started, chat.id);
    return { ...started, chat: { id: chat.id, threadId } };
  });
}

type StartedRun = { item: Handler; memberId: string; userId: string; turnId: string; segmentId: string };

/** The billing anchor and reply of an agent run. A script has no model turn to record or bill. */
async function recordTurn(tx: Database, runId: string, { item: { organizationId }, userId, turnId, segmentId }: StartedRun, chatId: string) {
  await tx.insert(message).values([
    { id: turnId, organizationId, chatId, role: "user", parts: [], turnId, createdByUserId: userId },
    { id: segmentId, organizationId, chatId, role: "assistant", parts: [], turnId, status: "unknown" },
  ]);
  await tx.update(run).set({ turnMessageId: turnId }).where(eq(run.id, runId));
}

/** Record the creator's Slack DM as the chat of an agent run that delivers there. */
export function startSlackEventTurn(runId: string, started: StartedRun, channelId: string) {
  return transaction(async tx => {
    const chat = await ensureChat({
      organizationId: started.item.organizationId, platform: "slack", chatType: "p2p", channelId, threadRootId: started.memberId,
    }, tx);
    await recordTurn(tx, runId, started, chat.id);
    return { id: chat.id, threadId: channelId };
  });
}

const activeHandler = db.select({ id: handler.id }).from(handler).where(and(eq(handler.sourceId, source.id), eq(handler.status, "active")));

/**
 * Take the connector triggers whose next poll is due. Moving nextPollAt to the end of the lease keeps a concurrent tick
 * away, and a poll that never finishes becomes due again after it.
 */
export async function claimConnectorPolls(limit: number, leaseMs: number, now = new Date()) {
  const trigger = eq(source.kind, "connector_trigger");
  // Nobody listens while every handler is paused or deleted. Start from the present when one resumes.
  await db.update(source).set({ connectorCursor: null }).where(and(trigger, isNotNull(source.connectorCursor), notExists(activeHandler)));
  return transaction(async tx => {
    const due = await tx.select({ id: source.id }).from(source)
      .where(and(trigger, eq(source.status, "active"), lte(source.nextPollAt, now), exists(activeHandler)))
      .orderBy(asc(source.nextPollAt)).limit(limit).for("update", { skipLocked: true });
    if (!due.length) return [];
    return tx.update(source).set({ nextPollAt: new Date(now.getTime() + leaseMs) })
      .where(inArray(source.id, due.map(item => item.id))).returning();
  });
}

/** Store where a poll stopped. Only the tick that still holds the lease can write it. */
export async function finishConnectorPoll(
  claimed: Pick<Source, "id" | "nextPollAt">, result: { nextPollAt: Date; lastError: string | null; connectorCursor?: ConnectorCursor },
) {
  await db.update(source).set(result).where(and(eq(source.id, claimed.id), eq(source.nextPollAt, claimed.nextPollAt!)));
}
