import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, desc, eq, gt, inArray, isNotNull, isNull, lt, ne, notExists, or, sql } from "drizzle-orm";
import { db, transaction, type Database } from "./client";
import { openChannelSecret, sealChannelSecret } from "./channel-secret";
import { webhookTargets, webhookMemoryKeys } from "./deletion";
import { manualGoalOccurrence, pauseGoal } from "./goals";
import { memberPhotoUrl } from "./member-photo";
import { GOOGLE_COMMENT_PREFIXES, GOOGLE_COMMENTS } from "./google-comments";
import { resolveScheduledTarget, scheduledTriggerParts, type ScheduledRunJob } from "./reminder-run";
import { ensureChat, parseWebThreadId, webThreadId, type ChatType } from "./chat";
import { connectionAccountStatus, visibleConnectionWhere } from "./connector";
import { chat as chats, slackConnection, connection, eventSource as source, eventHandler as handler, eventHandlerRun as run, chatStateCache, message, reminder, user } from "./schema";

type Actor = { organizationId: string; userId: string };
type Source = typeof source.$inferSelect;
type Handler = typeof handler.$inferSelect;
export const PAGE_CHANGED = "web.page_changed";
export function isBuiltInSource(item: { appTriggerId?: string | null }) {
  return item.appTriggerId === PAGE_CHANGED;
}

type PageBaseline = { value: string; updatedAt: Date };
type SourceInput = { kind: "webhook"; id?: string; name: string; authMode: NonNullable<Source["webhookAuthMode"]>; webhookSecret?: string }
  | { kind: "slack_channel"; name: string; slackTeamId: string; slackChannelId: string | null }
  | { kind: "teams_channel"; name: string; teamsChannelId: string }
  | { kind: "app"; name: string; appTriggerId: typeof PAGE_CHANGED; appTriggerConfig: { url: string; everyMinutes: number }; baseline: PageBaseline }
  | { kind: "app"; name: string; connectionId: string; connectedAccountId: string; remoteUserId: string;
      personal: boolean; appTriggerId: string; appTriggerConfig: Record<string, unknown>; appSubscriptionId: string }
  | { sourceId: string };
type SubscriptionInput = { userId: string; connectedAccountId: string; triggerId: string; config: Record<string, unknown> };
/** Kept until the ID is saved, so a creation whose response was lost can still be found by its key and deleted. */
export type SubscriptionCreation = { input: SubscriptionInput; idempotencyKey: string; result: Promise<{ id: string }> };
export type SubscriptionAction = {
  readPage?(url: string): Promise<PageBaseline>;
  change(tx: Database, id: string, action: "delete" | "active" | "paused"): Promise<void>;
  create(input: SubscriptionInput): SubscriptionCreation;
  undo(creation: SubscriptionCreation): Promise<void>;
};
/** Saved as the failure count when a reconnect pauses a running automation. Resuming or marking it complete resets the count, and
 * late runs leave it alone, so an automation its owner paused never carries it. */
export const RECONNECT_PAUSE = -1;
const pauseFailed = "Could not pause the app subscription.";
export type EventDelivery = { deliveryChannel?: Handler["deliveryChannel"]; destination?:
  | { channelId: string; connectionId: string; external?: boolean }
  | { platform: "telegram" | "whatsapp" | "imessage"; channelId: string; memberId: string }
  | { platform: "teams"; channelId: string; memberId: string; chatType: ChatType } };
type Instruction = EventDelivery & { goal?: { id: string; followUp?: boolean; match: NonNullable<Handler["match"]> } } & Pick<Handler, "title" | "instruction"> & Partial<Pick<Handler, "filterDescription" | "handlerType" | "scriptSource">>;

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
    ownerMemberId: source.ownerMemberId, lastError: source.lastError, connectionId: source.connectionId,
    appTriggerId: source.appTriggerId, appTriggerConfig: source.appTriggerConfig,
    missingSubscription: and(eq(source.kind, "app"), ne(source.appTriggerId, PAGE_CHANGED), isNull(source.appSubscriptionId))!.mapWith(Boolean),
    lastCheckAt: chatStateCache.updatedAt,
    // Comment requests have their own switch on the account.
  }).from(source).leftJoin(chatStateCache, and(eq(chatStateCache.keyPrefix, PAGE_CHANGED), eq(chatStateCache.cacheKey, source.id)))
    .where(and(visible, or(isNull(source.appTriggerId), ne(source.appTriggerId, GOOGLE_COMMENTS)))).orderBy(source.name);
  const sources = rows.map(({ createdByUserId, ownerMemberId, ...item }) => ({
    ...item, status: item.missingSubscription ? "paused" as const : item.status, personal: ownerMemberId !== null, canManage: ownerMemberId !== null || member.role === "admin" || createdByUserId === actor.userId,
  }));
  const byId = new Map(sources.map(item => [item.id, item]));
  // A run skipped because its handler was paused has no output summary and did not run.
  const latest = tx.select({ receivedAt: run.createdAt, status: run.status, output: run.outputSummary }).from(run).where(and(
    eq(run.handlerId, handler.id), inArray(run.status, ["completed", "failed", "skipped"]),
    or(ne(run.status, "skipped"), isNotNull(run.outputSummary)),
  )).orderBy(desc(run.createdAt)).limit(1).as("latest");
  const handlers = await tx.select({ item: handler, platform: chats.platform, channelId: chats.channelId, installation: slackConnection.id, lastRunReceivedAt: latest.receivedAt, status: latest.status, output: latest.output,
    createdBy: { id: user.id, name: user.name, image: user.image } }).from(handler)
    .leftJoin(user, eq(user.id, handler.createdByUserId))
    .leftJoin(chats, and(eq(chats.id, handler.targetChatId), eq(chats.organizationId, handler.organizationId)))
    .leftJoin(slackConnection, and(eq(slackConnection.id, chats.threadRootId), eq(slackConnection.organizationId, handler.organizationId)))
    .leftJoinLateral(latest, sql`true`).where(and(eq(handler.organizationId, actor.organizationId),
      isNull(handler.reminderId), inArray(handler.sourceId, [...byId.keys()]), or(eq(handler.visibility, "org"), eq(handler.createdByUserId, actor.userId))))
    .orderBy(handler.title);
  const items = handlers.map(({ item: { createdByUserId, ...item }, platform, channelId, installation, lastRunReceivedAt, status, output, createdBy }) => ({
    isCreator: createdByUserId === actor.userId, createdBy: createdBy && { ...createdBy, image: memberPhotoUrl(createdBy.id, createdBy.image) },
    deliveryPlatform: item.deliveryChannel === "chat" ? platform : null,
    deliverySlackChannel: platform === "slack" && installation && createdByUserId === actor.userId ? channelId : null,
    ...item, status: byId.get(item.sourceId)?.missingSubscription ? "paused" as const : item.status, source: byId.get(item.sourceId)!, canManage: createdByUserId === actor.userId || member.role === "admin",
    consecutiveFailures: Math.max(item.consecutiveFailures, 0),
    pausedFor: item.status === "paused" && item.consecutiveFailures === RECONNECT_PAUSE ? "reconnected" as const : null,
    // Only the creator can inspect script output in the console.
    lastRunReceivedAt,
    lastRun: status && { status, output: item.handlerType === "script" && createdByUserId === actor.userId && byId.get(item.sourceId)?.kind !== "app" ? output : null },
  }));
  return { sources, items };
}

/** Channel policy controls the destination. A connected source must also allow that audience. */
export async function eventSourceAllowsExternal(organizationId: string, sourceId: string, tx: Database = db) {
  const item = await tx.query.eventSource.findFirst({
    where: { organizationId, id: sourceId, ownerMemberId: { isNull: true } },
    columns: { kind: true, connectionId: true, appTriggerId: true },
  });
  if (!item) return false;
  if (item.kind === "webhook") return true;
  if (item.kind !== "app") return false;
  if (!item.connectionId) return isBuiltInSource(item);
  const account = await tx.query.connection.findFirst({
    where: { organizationId, id: item.connectionId, ownerMemberId: { isNull: true }, allowExternalChannels: true },
  });
  return !!account && connectionAccountStatus(account, new Date()) === "active";
}

async function checkEventSource(tx: Database, organizationId: string, sourceId: string, { destination }: EventDelivery) {
  if (destination && "external" in destination && destination.external && !await eventSourceAllowsExternal(organizationId, sourceId, tx)) {
    throw new EventHandlerConfigError("Choose an internal Slack channel or a private chat for this source.");
  }
}

async function checkDelivery(tx: Database, { organizationId, userId }: Actor, { deliveryChannel: channel, destination }: EventDelivery) {
  if (channel === "chat") {
    if (destination && "platform" in destination) {
      const { memberId, platform, channelId } = destination;
      const chatType = platform === "teams" ? destination.chatType : "p2p";
      if (!await tx.query.member.findFirst({ where: { id: memberId, userId, organizationId }, columns: { id: true } })) {
        throw new EventHandlerConfigError("Choose your own linked chat.");
      }
      return (await ensureChat({ organizationId, platform, chatType, channelId, threadRootId: memberId }, tx)).id;
    }
    if (!destination || !/^[CG][A-Z0-9]+$/.test(destination.channelId) || !await tx.query.slackConnection.findFirst({
      where: { organizationId, id: destination.connectionId }, columns: { id: true },
    })) throw new EventHandlerConfigError("Select a channel in the connected Slack workspace.");
    const chat = await ensureChat({ organizationId, platform: "slack", chatType: "group",
      channelId: destination.channelId, threadRootId: destination.connectionId }, tx);
    return chat.id;
  }
  if (destination) throw new EventHandlerConfigError("Choose chat delivery first.");
  if (channel === "slack_dm" && !await tx.query.slackConnection.findFirst({ where: { organizationId }, columns: { id: true } })) {
    throw new EventHandlerConfigError("Slack is not connected. Connect Slack to the team first, or deliver to web chat.");
  }
  return channel ? null : undefined;
}

/** Lock the source before changing the number of active handlers, including adding a sibling. */
async function lockApp(tx: Database, id: string) {
  const [app] = await tx.select({ id: source.id, subscription: source.appSubscriptionId, status: source.status, appTriggerId: source.appTriggerId,
    connectionId: source.connectionId, creator: source.createdByUserId, owner: source.ownerMemberId, error: source.lastError })
    .from(source).where(and(eq(source.id, id), eq(source.kind, "app"))).for("update");
  return app;
}

async function syncApp(tx: Database, app: Awaited<ReturnType<typeof lockApp>>, sync?: SubscriptionAction) {
  const where = eq(handler.sourceId, app.id);
  const active = await tx.$count(handler, and(where, eq(handler.status, "active")));
  const action = active ? "active" : await tx.$count(handler, where) ? "paused" : "delete";
  if (isBuiltInSource(app)) {
    if (action === "delete") {
      await tx.delete(chatStateCache).where(and(inArray(chatStateCache.keyPrefix, [PAGE_CHANGED, "event-source"]), eq(chatStateCache.cacheKey, app.id)));
      await tx.delete(source).where(eq(source.id, app.id));
    } else if (action !== app.status) {
      await tx.update(source).set({ status: action, ...(action === "active" && { lastError: null }) }).where(eq(source.id, app.id));
    }
    return;
  }
  if (!app.subscription && action === "active") throw new EventHandlerConfigError("Account disconnected. Set up a new app trigger in chat.");
  if (action === app.status && app.error !== pauseFailed) return;
  if (app.subscription) {
    if (!sync) throw new Error("Subscription management unavailable.");
    if (action !== app.status) await sync.change(tx, app.subscription, action);
  }
  if (action === "delete") await tx.delete(source).where(eq(source.id, app.id));
  else if (app.subscription) await tx.update(source).set({ status: action, ...(app.error === pauseFailed && { lastError: null }) }).where(eq(source.id, app.id));
}

export async function createEventTrigger(actor: Actor, input: SourceInput, instruction: Instruction, sync?: SubscriptionAction, client?: Database) {
  const handlerType = instruction.handlerType ?? "agent";
  const scriptSource = validScript(handlerType, instruction.scriptSource);
  const write = async (tx: Database) => {
    if ("kind" in input && input.kind === "app") {
      // Coordinate with org deletion (shared) and membership removal (exclusive) while creating subscriptions.
      await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(hashtextextended(${"waka:delete-org:" + actor.organizationId}, 0))`);
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"waka:org-members:" + actor.organizationId}, 0))`);
    }
    const member = await membership(actor, tx);
    const common = { organizationId: actor.organizationId, createdByUserId: actor.userId };
    const goal = instruction.goal;
    if (goal) {
      const [active] = await tx.select({ id: reminder.id }).from(reminder).where(and(
        eq(reminder.organizationId, actor.organizationId), eq(reminder.id, goal.id), eq(reminder.createdByUserId, actor.userId),
        goal.followUp ? and(isNull(reminder.capMicros), eq(reminder.kind, "once"), eq(reminder.visibility, "personal"),
          eq(reminder.executionMode, "turn"), eq(reminder.instruction, instruction.instruction)) : isNotNull(reminder.capMicros),
        eq(reminder.status, "active"),
      )).for("update");
      if (!active || handlerType !== "agent" || !Object.keys(goal.match).length) throw new Error("An active goal and exact conditions are required.");
    }
    const targetChatId = await checkDelivery(tx, actor, instruction);
    let parent;
    let token;
    let app;
    if ("sourceId" in input) {
      const existing = (await eventTriggers(actor, tx)).sources.find(item => item.id === input.sourceId && item.canManage);
      if (!existing) throw new Error("Event source unavailable.");
      if (existing.kind === "app") {
        app = await lockApp(tx, existing.id);
        if (isBuiltInSource(existing)) throw new EventHandlerConfigError("Create a separate page watch for each instruction.");
        if (!app?.subscription) throw new Error("Account disconnected.");
      }
      parent = existing;
    } else if (input.kind === "app" && "baseline" in input) {
      if (goal) throw new EventHandlerConfigError("A goal cannot watch a web page.");
      const [created] = await tx.insert(source).values({
        ...common, kind: "app", name: input.name, appTriggerId: input.appTriggerId, appTriggerConfig: input.appTriggerConfig,
      }).returning({ id: source.id, kind: source.kind });
      await tx.insert(chatStateCache).values({ keyPrefix: PAGE_CHANGED, cacheKey: created.id, ...input.baseline });
      parent = { ...created, personal: false };
    } else if (input.kind === "app") {
      if (isBuiltInSource(input)) throw new EventHandlerConfigError("Page watches have no connected account.");
      const [account] = await tx.select().from(connection).where(eq(connection.id, input.connectionId)).for("update");
      if (!account || account.connectedAccountId !== input.connectedAccountId || account.remoteUserId !== input.remoteUserId ||
          Boolean(account.ownerMemberId) !== input.personal || !await canReceive(tx, actor, account.id, input.personal)) {
        throw new Error("The connected account changed. Request approval again.");
      }
      const existing = await tx.query.eventSource.findFirst({ where: {
        organizationId: actor.organizationId, connectionId: account.id, appTriggerId: input.appTriggerId,
        ownerMemberId: input.personal ? member.id : { isNull: true }, appTriggerConfig: { eq: input.appTriggerConfig },
      }, columns: { id: true } });
      if (existing) throw new Error("This trigger already exists. Add a handler to source " + existing.id + ".");
      const [created] = await tx.insert(source).values({
        ...common, kind: "app", name: input.name, ownerMemberId: input.personal ? member.id : null,
        connectionId: account.id, appTriggerId: input.appTriggerId, appTriggerConfig: input.appTriggerConfig,
        appSubscriptionId: input.appSubscriptionId,
      }).returning({ id: source.id, kind: source.kind });
      parent = { ...created, personal: input.personal, appTriggerId: input.appTriggerId };
    } else {
      const setup = input.kind === "webhook" && !input.id ? setupToken() : null;
      token = setup?.token;
      const [created] = await tx.insert(source).values({
        ...common, name: input.name, kind: input.kind,
        ...(input.kind === "slack_channel" ? {
          ownerMemberId: member.id, slackTeamId: input.slackTeamId, slackChannelId: input.slackChannelId, slackEventTypes: ["message"],
        } : input.kind === "teams_channel" ? { ownerMemberId: member.id, teamsChannelId: input.teamsChannelId } : {
          id: input.id, webhookAuthMode: input.authMode, webhookSecretSealed: sealChannelSecret(input.webhookSecret ?? randomBytes(32).toString("hex")), ...setup?.changes,
        }),
      }).returning({ id: source.id, kind: source.kind });
      parent = { ...created, personal: input.kind !== "webhook" };
    }
    await checkEventSource(tx, actor.organizationId, parent.id, instruction);
    if (goal?.followUp && (!("appTriggerId" in parent) || parent.appTriggerId !== "gmail.on_message_received" ||
        Object.keys(goal.match).length !== 1 || goal.match.threadId?.length !== 1)) {
      throw new EventHandlerConfigError("A follow-up requires a Gmail thread.");
    }
    // The reminder row lock serializes changes to its conditions on a source.
    if (goal) {
      const [updated] = await tx.update(handler).set({ match: goal.match, status: "active", consecutiveFailures: 0 })
        .where(and(eq(handler.reminderId, goal.id), eq(handler.sourceId, parent.id))).returning({ id: handler.id });
      if (updated) {
        if (app) await syncApp(tx, app, sync);
        return { sourceId: parent.id, kind: parent.kind, handlerId: updated.id, token };
      }
    }
    const [created] = await tx.insert(handler).values({
      reminderId: goal?.id, match: goal?.match,
      ...common, sourceId: parent.id, visibility: parent.personal || goal?.followUp ? "personal" : "org",
      title: instruction.title, instruction: instruction.instruction, filterDescription: instruction.filterDescription,
      handlerType, scriptSource, targetChatId, deliveryChannel: instruction.deliveryChannel,
    }).returning({ id: handler.id });
    if (app) await syncApp(tx, app, sync);
    return { sourceId: parent.id, kind: parent.kind, handlerId: created.id, token };
  };
  return client ? write(client) : transaction(write);
}

/** A successful reopen already has a scheduled check. Restore each watch together with its source.
 * Lock in the same order as watch creation and recheck the goal in case its owner has since stopped it.
 * A disconnected or repeatedly failing watch needs fresh setup. */
export async function restoreGoalWatch(id: string, sourceId: string, sync?: SubscriptionAction) {
  try {
    await transaction(async tx => {
      const [goal] = await tx.select({ id: reminder.id }).from(reminder)
        .where(and(eq(reminder.id, id), isNotNull(reminder.capMicros), eq(reminder.status, "active"))).for("update");
      if (!goal) return;
      const app = await lockApp(tx, sourceId);
      if (app && !app.subscription) return;
      const [changed] = await tx.update(handler).set({ status: "active" }).where(and(eq(handler.reminderId, id),
        eq(handler.sourceId, sourceId), eq(handler.status, "paused"), lt(handler.consecutiveFailures, 3))).returning({ id: handler.id });
      if (changed && app) await syncApp(tx, app, sync);
    });
  } catch {
    // A failed provider request rolls back the handler too. The scheduled check can set it up again.
    console.warn("Could not resume a goal watch. The scheduled check remains in place.");
  }
}

export async function removeGoalWatch(actor: Actor, reminderId: string, sourceId: string, sync: SubscriptionAction) {
  return transaction(async tx => {
    const app = await lockApp(tx, sourceId);
    const [removed] = await tx.delete(handler).where(and(eq(handler.organizationId, actor.organizationId),
      eq(handler.createdByUserId, actor.userId), eq(handler.reminderId, reminderId), eq(handler.sourceId, sourceId)))
      .returning({ id: handler.id });
    if (removed && app) await syncApp(tx, app, sync);
    return !!removed;
  });
}

type Change = "delete" | { status: Handler["status"] } | (EventDelivery & { instruction?: string; scriptSource?: string | null });
export async function changeEventHandler(actor: Actor, id: string, change: Change, sync?: SubscriptionAction,
  removeMemory?: (keys: string[]) => Promise<void>) {
  let keys: string[] = [];
  let replacement: SubscriptionCreation | undefined;
  const result = await transaction(async tx => {
    await tx.select({ id: handler.id }).from(handler).where(and(eq(handler.id, id), eq(handler.organizationId, actor.organizationId))).for("update");
    const current = (await eventTriggers(actor, tx)).items.find(item => item.id === id && item.canManage);
    if (!current) return null;
    const resume = change !== "delete" && "status" in change && change.status === "active";
    if (resume && current.source.kind === "app" && current.source.connectionId) {
      // Reconnect and disconnect take the connection lock before touching sources.
      await tx.select({ id: connection.id }).from(connection).where(eq(connection.id, current.source.connectionId)).for("update");
    }
    const app = current.source.kind === "app" && await lockApp(tx, current.sourceId);
    const where = and(eq(handler.id, id), eq(handler.organizationId, actor.organizationId));
    const previousKeys = async () => current.source.kind === "webhook" && removeMemory
      ? webhookMemoryKeys(actor.organizationId, await webhookTargets(actor.organizationId, tx, where)) : [];
    if (change === "delete") {
      keys = await previousKeys();
      const [deleted] = await tx.delete(handler).where(where).returning({ id: handler.id });
      if (deleted && app) await syncApp(tx, app, sync);
      return deleted ? current : null;
    }
    if ("deliveryChannel" in change && change.deliveryChannel === "chat" && !current.isCreator) {
      throw new EventHandlerConfigError("Only the creator can select a chat.");
    }
    if ("deliveryChannel" in change) await checkEventSource(tx, actor.organizationId, current.sourceId, change);
    const patch = "status" in change ? change : {
      instruction: change.instruction, scriptSource: change.scriptSource, deliveryChannel: change.deliveryChannel,
      targetChatId: await checkDelivery(tx, actor, change),
    };
    if ("deliveryChannel" in patch && patch.deliveryChannel && (patch.deliveryChannel !== current.deliveryChannel ||
        patch.targetChatId !== current.targetChatId)) keys = await previousKeys();
    const [next] = await tx.update(handler).set({
      ...patch,
      ...("scriptSource" in change && change.scriptSource !== undefined && { scriptSource: validScript(current.handlerType, change.scriptSource) }),
      ...("status" in change && change.status === "paused" && current.status === "paused" && { consecutiveFailures: 0 }),
      ...("status" in change && change.status === "active" && current.status === "paused" && { consecutiveFailures: 0, lastError: null }),
    }).where(where).returning();
    if (next && app && isBuiltInSource(app)) {
      // A person who paused the watch resumes from the current page. After failed runs, the change they lost is still to be reported.
      if (resume && app.status === "paused" && current.consecutiveFailures < 3) {
        if (!sync?.readPage) throw new EventHandlerConfigError("Could not read this page.");
        const baseline = await sync.readPage(String(current.source.appTriggerConfig!.url));
        await tx.update(chatStateCache).set(baseline).where(and(eq(chatStateCache.keyPrefix, PAGE_CHANGED), eq(chatStateCache.cacheKey, app.id)));
      }
      await syncApp(tx, app, sync);
    } else if (next && app && resume && !app.subscription) {
      if (!app.connectionId || !app.creator) throw new EventHandlerConfigError("Account disconnected. Set up a new app trigger in chat.");
      const creator = { organizationId: actor.organizationId, userId: app.creator };
      const account = await canReceive(tx, creator, app.connectionId, !!app.owner);
      if (!account?.connectedAccountId || !account.accountLabel || !!account.ownerMemberId !== !!app.owner ||
          !await tx.query.member.findFirst({ where: { ...creator, ...(app.owner && { id: app.owner }) }, columns: { id: true } })) {
        throw new EventHandlerConfigError("Reconnect the account and check its sharing before resuming.");
      }
      if (!sync) throw new EventHandlerConfigError("Subscription management unavailable.");
      const { appTriggerId, appTriggerConfig } = current.source;
      replacement = sync.create({ userId: account.remoteUserId, connectedAccountId: account.connectedAccountId,
        triggerId: appTriggerId!, config: appTriggerConfig! });
      const created = await replacement.result;
      await tx.update(source).set({ appSubscriptionId: created.id, status: "active", lastError: null }).where(eq(source.id, app.id));
    } else if (next && app && "status" in change) {
      await syncApp(tx, app, sync);
    }
    return next ? (await eventTriggers(actor, tx)).items.find(item => item.id === id) ?? null : null;
  }, change !== "delete" && "status" in change && change.status === "active" ? { timeout: 12_000 } : {}).catch(async error => {
    // A transaction deadline may fire while the provider is still returning the ID.
    if (replacement) await sync!.undo(replacement);
    throw error;
  });
  // A live writer must see the removed binding before storage cleanup.
  if (result && keys.length) {
    try { await removeMemory?.(keys); }
    catch { console.warn("Webhook task memory cleanup failed after handler change.", { count: keys.length }); }
  }
  return result;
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
    if (!consume && item.setupTokenConsumedAt) return { state: "used" } as const;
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

const TEAMS_EVENT_PREFIX = "event-teams-message";
/** Teams can deliver one message again when its first request is slow. Returns false for a repeat. */
export async function claimTeamsEvent(organizationId: string, channelId: string, messageId: string) {
  const [claimed] = await db.insert(chatStateCache).values({
    keyPrefix: TEAMS_EVENT_PREFIX, cacheKey: hash(JSON.stringify([organizationId, channelId, messageId])),
    value: "1", expiresAt: new Date(Date.now() + 60 * 60_000),
  }).onConflictDoNothing().returning({ key: chatStateCache.cacheKey });
  return !!claimed;
}

const pending = inArray(run.status, ["queued", "running"]);
const LIMIT = 240;
export const SCRIPT_CONCURRENT_LIMIT = 10;
export const SCRIPT_MINUTE_LIMIT = 30;

type AppDelivery = { payload?: unknown; id: string; subscriptionId: string; connectedAccountId: string; externalUserId: string; service: string; triggerId: string };

async function canReceive(tx: Database, actor: Actor, id: string, personal: boolean) {
  const account = await tx.query.connection.findFirst({ where: {
    ...visibleConnectionWhere(actor.organizationId, actor.userId, personal ? undefined : "team"), id,
  } });
  return account && connectionAccountStatus(account, new Date()) === "active" ? account : null;
}

function field(payload: unknown, path: string) {
  let value = payload;
  for (const key of path.split(".")) {
    if (!value || typeof value !== "object" || !Object.hasOwn(value, key)) return;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

function matchedFields(match: Handler["match"], payload: unknown) {
  if (!match || !Object.keys(match).length) return;
  const fields: Record<string, string | number | boolean> = Object.create(null);
  for (const [key, choices] of Object.entries(match)) {
    const value = field(payload, key);
    const found = choices.find(choice => choice === value);
    if (found === undefined) return;
    fields[key] = found;
  }
  return fields;
}

// Only these fixed paths can appear in the omission notice. All values remain untrusted.
export function goalEventIds(payload: unknown, gmail: boolean, webhookMatch?: Record<string, unknown>) {
  const keys = gmail ? ["threadId", "messageId"] : ["id", "issueId", "threadId", "messageId", "channel", "ts", "issue.id", "data.id"];
  const ids: Record<string, string | number> = {};
  const omitted: string[] = [];
  for (const key of keys) {
    const value = field(payload, key);
    if (typeof value === "number") ids[key] = value;
    if (typeof value !== "string") continue;
    // Limit free text exposure. Even a compact ID can contain instructions.
    const allowed = !webhookMatch || /^[A-Za-z0-9_.:/#@+=-]{1,128}$/.test(value) || webhookMatch[key] === value;
    if (allowed && value.length <= 512) ids[key] = value;
    // Longer approved values are already visible on the matched fields line.
    else if (webhookMatch && !allowed) omitted.push(key);
  }
  return { ids, omitted };
}

/** A signed delivery and the single read after subscription can see the same message under different envelope IDs. */
export async function claimGoalReply(goalId: string, connectionId: string, messageId: string, tx: Database = db) {
  return claimGoalEvent(tx, "goal-reply", [goalId, connectionId, messageId], 86_400_000);
}

async function claimGoalEvent(tx: Database, keyPrefix: string, identity: string[], ttlMs: number) {
  const now = new Date(Date.now()), expiresAt = new Date(now.getTime() + ttlMs);
  const key = { keyPrefix, cacheKey: hash(JSON.stringify(identity)) };
  const [saved] = await tx.insert(chatStateCache).values({ ...key, value: "1", expiresAt }).onConflictDoUpdate({
    target: [chatStateCache.keyPrefix, chatStateCache.cacheKey], set: { expiresAt }, setWhere: lt(chatStateCache.expiresAt, now),
  }).returning({ id: chatStateCache.cacheKey });
  return !!saved;
}

export function incomingGmailId(payload: unknown, accountLabel: string | null) {
  const labels = field(payload, "labelIds"), sender = field(payload, "sender");
  const address = typeof sender === "string" ? sender.match(/<([^>]+)>/)?.[1] ?? sender : field(sender, "email");
  if ((Array.isArray(labels) && (labels.includes("SENT") || labels.includes("DRAFT"))) ||
      (typeof address === "string" && address.trim().toLowerCase() === accountLabel?.trim().toLowerCase())) return;
  const id = field(payload, "messageId") ?? field(payload, "id");
  if (typeof id === "string" && id.length > 0 && id.length <= 512) return id;
}

const WEB_GOAL_RECEIPT = "web-goal";

function channelReceiptKey(sourceId: string, eventKey: string) {
  return hash(JSON.stringify([sourceId, eventKey]));
}

/** Slack retries never enqueue. A receipt for a standalone handler alone does not cover a thread reply. */
export async function receivedSlackWebGoal(sourceIds: string[], eventKey: string) {
  if (!sourceIds.length) return false;
  return !!await db.query.chatStateCache.findFirst({
    where: { keyPrefix: "channel-event", cacheKey: { in: sourceIds.map(id => channelReceiptKey(id, eventKey)) },
      value: WEB_GOAL_RECEIPT, expiresAt: { gt: new Date() } },
    columns: { cacheKey: true },
  });
}

// Serialize admission across sources in the same workspace. Count events once even when several handlers match.
type EventArgs = [organizationId: string, sourceId: string, bytes: number, handlerId?: string, eventKey?: string, payload?: unknown, webhookDigest?: string] | [delivery: AppDelivery, bytes: number];
export async function enqueueEvent(...input: EventArgs | [watch: { organizationId: string; sourceId: string; bytes: number; tx: Database }]) {
  const args: EventArgs = input.length === 1 ? [input[0].organizationId, input[0].sourceId, input[0].bytes] : input;
  const admit = async (tx: Database) => {
    // Include routing in the transaction deadline so the provider can retry on database congestion.
    const delivery = args.length === 2 ? args[0] : undefined;
    const route = args.length === 2 ? await tx.query.eventSource.findFirst({
      where: { kind: "app", appSubscriptionId: args[0].subscriptionId }, columns: { id: true, organizationId: true },
    }) : { organizationId: args[0], id: args[1] };
    if (!route) return { status: 204, runs: [] } as const;
    const { organizationId, id: sourceId } = route;
    const bytes = args.length === 2 ? args[1] : args[2];
    const handlerId = args[3];
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"event:" + organizationId}, 0))`);
    const parent = await tx.query.eventSource.findFirst({ where: { organizationId, id: sourceId, status: "active" }, columns: {
      kind: true, slackChannelId: true, appSubscriptionId: true, connectionId: true, createdByUserId: true, ownerMemberId: true, appTriggerId: true,
    } });
    if (!parent) return { status: 409, runs: [] } as const;
    const receipt = delivery ? { keyPrefix: "app-event", cacheKey: delivery.id }
      : args[4] && { keyPrefix: "channel-event", cacheKey: channelReceiptKey(sourceId, args[4]) };
    let gmailId: string | undefined;
    const payload = delivery?.payload ?? args[5];
    if (delivery && receipt) {
      const skip = { status: 204, runs: [] } as const;
      if (parent.appSubscriptionId !== delivery.subscriptionId || parent.appTriggerId !== delivery.triggerId) return skip;
      if (await tx.query.chatStateCache.findFirst({ where: { ...receipt, expiresAt: { gt: new Date() } }, columns: { cacheKey: true } })) return skip;
      const userId = parent.createdByUserId;
      const member = userId && await tx.query.member.findFirst({ where: { organizationId, userId }, columns: { id: true } });
      const account = member && userId && parent.connectionId && await canReceive(tx, { organizationId, userId }, parent.connectionId, !!parent.ownerMemberId);
      if (!account || !member || (parent.ownerMemberId && member.id !== parent.ownerMemberId)) {
        await tx.update(source).set({ lastError: "The account is disconnected or access has changed." }).where(eq(source.id, sourceId));
        return skip;
      }
      if (account.connectedAccountId !== delivery.connectedAccountId || account.remoteUserId !== delivery.externalUserId ||
          account.provider !== delivery.service) return skip;
      if (delivery.triggerId === "gmail.on_message_received") {
        gmailId = incomingGmailId(payload, account.accountLabel);
      }
    }
    let targets = await tx.select({ handlerId: handler.id, handlerType: handler.handlerType, delivery: handler.deliveryChannel,
      goal: handler.reminderId, match: handler.match, status: reminder.status,
      webGoal: parent.kind === "slack_channel" && parent.slackChannelId ? sql<boolean>`EXISTS (
        SELECT 1 FROM ${chats} WHERE ${chats.id} = ${reminder.chatId} AND ${chats.platform} = 'web'
          AND ${chats.threadRootId} = ${parent.ownerMemberId}
      )` : sql<boolean>`false` }).from(handler)
      .leftJoin(reminder, eq(reminder.id, handler.reminderId)).where(and(
      eq(handler.organizationId, organizationId), eq(handler.sourceId, sourceId), eq(handler.status, "active"),
      handlerId ? eq(handler.id, handlerId) : undefined,
    ));
    const hadTargets = targets.length > 0;
    targets = targets.filter(t => !t.goal || (t.status === "active" && (delivery?.triggerId !== "gmail.on_message_received" || !!gmailId) && matchedFields(t.match, payload)));
    if (delivery && !targets.length) return { status: 204, runs: [] } as const;
    if (hadTargets && !targets.length) return { status: 202, runs: [] } as const;
    // A Site retries the same submission for both the goal and its original chat notification.
    const once = (t: typeof targets[number]) => t.goal || t.delivery === "chat" ||
      (parent.kind === "webhook" && sourceId.startsWith("site_") && t.handlerType === "script");
    // A 202 with no runs can also mean no matching goal. Only an admitted web goal owns a Slack reply.
    const channelReceipt = !delivery && receipt && targets.some(once);
    const previous = channelReceipt && await tx.query.chatStateCache.findFirst({
      where: { ...receipt, expiresAt: { gt: new Date() } }, columns: { value: true },
    });
    const webGoalReceived = previous ? previous.value === WEB_GOAL_RECEIPT : targets.some(t => t.webGoal);
    const received = webGoalReceived ? { webGoalReceived: true } : {};
    if (previous) {
      targets = targets.filter(t => !once(t));
      if (!targets.length) return { status: 202, runs: [], ...received } as const;
    }
    const now = Date.now();
    const key = { keyPrefix: "event-source", cacheKey: sourceId };
    const row = await tx.query.chatStateCache.findFirst({ where: key, columns: { value: true } });
    const recent = row ? (JSON.parse(row.value) as number[]).filter(time => time > now - 60_000) : [];
    if (recent.length >= LIMIT || (await tx.$count(run, and(eq(run.organizationId, organizationId), pending))) + targets.length > LIMIT) {
      return { status: 429, runs: [], ...(previous && received) } as const;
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
        return { status: 429, runs: [], ...(previous && received) } as const;
      }
    }
    // Reserve only after both capacity checks. A retry of a 429 must still be admitted.
    if (receipt && (delivery || targets.some(once))) {
      const expiresAt = new Date(now + 86_400_000);
      const value = webGoalReceived ? WEB_GOAL_RECEIPT : "1";
      const saved = await tx.insert(chatStateCache).values({ ...receipt, value, expiresAt }).onConflictDoUpdate({
        target: [chatStateCache.keyPrefix, chatStateCache.cacheKey], set: { expiresAt, value }, setWhere: lt(chatStateCache.expiresAt, new Date(now)),
      }).returning({ id: chatStateCache.cacheKey });
      if (!saved.length) return { status: 204, runs: [] } as const;
    }
    // Without a delivery ID, identical bytes are only a short-lived hint for each matching goal.
    // Ordinary handlers still get every delivery, even on a source shared with a goal.
    const digest = parent.kind === "webhook" && !receipt ? args[6] : undefined;
    if (digest || (gmailId && parent.connectionId)) {
      const admitted = [];
      for (const target of targets) {
        if (target.goal && digest && !await claimGoalEvent(tx, "goal-webhook", [target.goal, sourceId, digest], 10 * 60_000)) continue;
        if (target.goal && gmailId && parent.connectionId && !await claimGoalReply(target.goal, parent.connectionId, gmailId, tx)) continue;
        admitted.push(target);
      }
      targets = admitted;
      if (!targets.length) return { status: digest ? 202 : 204, runs: [] } as const;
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
    // The timeout sweep reads createdAt as UTC. The database default uses the session's local time.
    const runs = targets.length ? await tx.insert(run).values(targets.map(({ handlerId: id }) => ({
      handlerId: id, organizationId, sourceId, createdAt: new Date(now), status: "queued" as const, eventSummary: parent.kind + " · " + bytes + " bytes",
    }))).returning({ id: run.id }) : [];
    return { status: 202, runs, ...received } as const;
  };
  return input.length === 1 ? admit(input[0].tx) : transaction(admit);
}

type Outcome = "failed" | "completed" | "skipped";
type SettleOptions = { countFailure?: boolean; sync?: SubscriptionAction };
/** Settle a run that did its work. "skipped" means a script ran and had nothing to report, so it clears earlier failures too. */
export function finishEventRun(id: string, status: Outcome, error?: string | null, outputSummary?: string, options?: SettleOptions) {
  return transaction(tx => settleRun(tx, id, status, error, outputSummary, options));
}

async function settleRun(tx: Database, id: string, status: Outcome, error?: string | null, outputSummary?: string, options?: SettleOptions) {
  const now = new Date();
  const [done] = await tx.update(run).set({
    status, errorMessage: error ?? null, finishedAt: now, outputSummary: outputSummary ?? (status === "completed" ? "Completed" : null),
  }).where(and(eq(run.id, id), pending)).returning({ handlerId: run.handlerId, organizationId: run.organizationId, sourceId: run.sourceId });
  if (!done) return;
  const failed = status === "failed";
  const countFailure = failed && options?.countFailure !== false;
  const app = countFailure && options?.sync && await lockApp(tx, done.sourceId);
  const [before] = countFailure ? await tx.select({ status: handler.status }).from(handler).where(eq(handler.id, done.handlerId)).for("update") : [];
  // Late runs must not change why a standalone handler paused. Goal watches still count failures for reopening.
  const paused = and(eq(handler.status, "paused"), isNull(handler.reminderId));
  const [{ handlerType, failures, state }] = await tx.update(handler).set({
    lastRunAt: now, lastError: error ?? null,
    ...(failed
      ? countFailure
        ? {
          consecutiveFailures: sql`${handler.consecutiveFailures} + case when ${paused} then 0 else 1 end`,
          status: sql`CASE WHEN ${handler.consecutiveFailures} >= 2 THEN 'paused' ELSE ${handler.status} END`,
        }
        : {}
      : { consecutiveFailures: sql`case when ${paused} then ${handler.consecutiveFailures} else 0 end` }),
  }).where(eq(handler.id, done.handlerId)).returning({ handlerType: handler.handlerType, failures: handler.consecutiveFailures, state: handler.status });
  if (app && failures >= 3) {
    try {
      await syncApp(tx, app, options?.sync);
    } catch {
      await tx.update(source).set({ lastError: pauseFailed }).where(eq(source.id, app.id));
    }
  }
  // Runs that were already waiting can still fail after the pause, or after a person paused the handler.
  return { ...done, handlerType, failures, paused: before?.status === "active" && state === "paused" };
}

// Interrupted admissions cannot be replayed. Reap abandoned slots even if no new event arrives.
// Returns the runs whose failure paused their handler.
export async function expireEventRuns(sync?: SubscriptionAction) {
  await db.delete(chatStateCache).where(and(inArray(chatStateCache.keyPrefix, ["event-run-live", "event-source", "event-script-org", "app-event", "channel-event", "goal-reply", "goal-webhook", TEAMS_EVENT_PREFIX, ...GOOGLE_COMMENT_PREFIXES]), lt(chatStateCache.expiresAt, new Date())));
  if (sync) {
    // As with finished goals, the last handler going away lets the sweep retire the subscription.
    const staleWatches = db.select({ id: handler.id }).from(handler).innerJoin(reminder, eq(handler.reminderId, reminder.id))
      .where(and(isNull(reminder.capMicros), or(inArray(reminder.status, ["completed", "cancelled"]), ne(reminder.kind, "once"),
        ne(reminder.visibility, "personal"), ne(reminder.instruction, handler.instruction)))).limit(240);
    await db.delete(handler).where(inArray(handler.id, staleWatches));
    // A delivery or an access change can replace lastError. Retry from actual handler state.
    const retries = await db.select({ id: source.id }).from(source).where(and(
      eq(source.kind, "app"), eq(source.status, "active"), isNotNull(source.appSubscriptionId),
      notExists(db.select({ id: handler.id }).from(handler).where(and(eq(handler.sourceId, source.id), eq(handler.status, "active")))),
    )).orderBy(source.updatedAt).limit(5);
    await Promise.all(retries.map(row => transaction(async tx => {
      const app = await lockApp(tx, row.id);
      if (!app?.subscription || app.status !== "active") return;
      try {
        await syncApp(tx, app, sync);
      } catch {
        await tx.update(source).set({ lastError: pauseFailed }).where(eq(source.id, row.id));
      }
    })));
  }
  const live = db.select({ id: chatStateCache.cacheKey }).from(chatStateCache).where(and(
    eq(chatStateCache.keyPrefix, "event-run-live"), eq(chatStateCache.cacheKey, run.id), gt(chatStateCache.expiresAt, new Date()),
  ));
  const stale = await db.select({ id: run.id, trigger: source.appTriggerId }).from(run).innerJoin(source, eq(source.id, run.sourceId)).where(and(
    pending, lt(run.createdAt, new Date(Date.now() - 30 * 60_000)), notExists(live),
  )).limit(240);
  const paused: { id: string; handlerId: string; organizationId: string }[] = [];
  for (const { id, trigger } of stale) {
    // The person asks for each of these runs in a comment and sees there that it failed, so failures never turn the switch off.
    const result = await finishEventRun(id, "failed", "Event run timed out.", undefined, { sync, countFailure: trigger !== GOOGLE_COMMENTS });
    if (result?.paused) paused.push({ id, handlerId: result.handlerId, organizationId: result.organizationId });
  }
  return paused;
}

export async function startEventRun(id: string, sync?: SubscriptionAction, payload?: unknown) {
  return transaction(async tx => {
    // Lock webhook goals before claiming the run. Stop and handover lock the reminder
    // first, then delete the handler and its runs by cascade.
    await tx.select({ id: reminder.id }).from(run)
      .innerJoin(source, eq(source.id, run.sourceId))
      .innerJoin(handler, eq(handler.id, run.handlerId))
      .innerJoin(reminder, eq(reminder.id, handler.reminderId))
      .where(and(eq(run.id, id), eq(run.status, "queued"), eq(source.kind, "webhook")))
      .for("update", { of: reminder });
    const [job] = await tx.update(run).set({ status: "running", startedAt: new Date() }).where(and(
      eq(run.id, id), eq(run.status, "queued"),
    )).returning();
    if (!job) return;
    const { organizationId } = job;
    // Read the watch in a fresh statement after any concurrent replacement commits.
    const item = await tx.query.eventHandler.findFirst({ where: { organizationId, id: job.handlerId } });
    const parent = await tx.query.eventSource.findFirst({ where: { organizationId, id: job.sourceId }, columns: { kind: true, status: true, ownerMemberId: true, connectionId: true, appTriggerId: true } });
    const webhookGoal = item?.reminderId && parent?.kind === "webhook";
    const matched = webhookGoal ? matchedFields(item.match, payload) : undefined;
    if (!item || item.status !== "active" || parent?.status !== "active" || (webhookGoal && !matched)) {
      // Nothing ran, so keep the handler's failure count and last run.
      await tx.update(run).set({ status: "skipped", finishedAt: new Date() }).where(eq(run.id, id));
      return;
    }
    const userId = item.createdByUserId;
    const recipient = userId && await tx.query.member.findFirst({ where: { organizationId, userId }, columns: { id: true } });
    if (!recipient || !userId || (parent.ownerMemberId && parent.ownerMemberId !== recipient.id)) {
      if (item.reminderId) {
        const paused = await pauseGoal(organizationId, item.reminderId, { reason: "access" }, tx);
        await settleRun(tx, id, "skipped");
        return paused ? { pausedGoalId: item.reminderId } : undefined;
      }
      await settleRun(tx, id, "failed", "The creator is no longer a team member.", undefined, { sync });
      return;
    }
    let appAccount, accountOwner;
    if (parent.kind === "app" && !isBuiltInSource(parent) && item.handlerType === "agent") {
      const account = parent.connectionId && await canReceive(tx, { organizationId, userId }, parent.connectionId, !!parent.ownerMemberId);
      if (!account || !account.accountLabel) {
        await settleRun(tx, id, "failed", "The connected account is unavailable.", undefined, { sync, countFailure: false });
        return;
      }
      accountOwner = account.ownerMemberId;
      appAccount = { service: account.provider, account: account.accountLabel, scope: account.ownerMemberId ? "personal" : "team" };
    }
    const started = { item, appAccount, pageWatch: isBuiltInSource(parent), sourceKind: parent.kind, memberId: recipient.id, userId, turnId: randomUUID(), segmentId: randomUUID() };
    if (item.reminderId) {
      // Claim a manual occurrence here, atomically with its billing anchor, so the cron
      // dispatcher cannot pick up the wake without its transient event identifiers.
      const [linked] = await tx.select({ row: reminder, platform: chats.platform, threadId: chats.channelId, chatId: chats.id }).from(reminder)
        .innerJoin(chats, eq(chats.id, reminder.chatId)).where(and(eq(reminder.id, item.reminderId),
          eq(reminder.organizationId, organizationId), eq(reminder.status, "active"),
          eq(reminder.createdByUserId, userId), eq(chats.organizationId, organizationId), eq(chats.threadRootId, recipient.id)))
        .for("update", { of: reminder });
      let target: ScheduledRunJob["target"] | undefined;
      let gmailReply: ScheduledRunJob["gmailReply"];
      if (linked?.row.capMicros === null) {
        const { row } = linked;
        const threadId = item.match?.threadId?.[0];
        if (row.kind === "once" && row.visibility === "personal" && row.executionMode === "turn" && row.nextRunAt &&
            row.instruction === item.instruction && parent.connectionId && parent.appTriggerId === "gmail.on_message_received" &&
            appAccount?.service === "gmail" && (!accountOwner || accountOwner === recipient.id) && typeof threadId === "string") {
          const resolved = await resolveScheduledTarget(row, tx);
          if (resolved.ok && resolved.target.memberId === recipient.id) target = resolved.target;
          gmailReply = { sourceId: item.sourceId, threadId, connectionId: parent.connectionId, account: appAccount.account, version: row.scheduleVersion };
        }
      } else if (linked && (linked.platform === "slack" ||
          (linked.platform === "web" && parseWebThreadId(linked.threadId)?.memberId === recipient.id))) {
        target = { platform: linked.platform, organizationId, memberId: recipient.id, userId, chatRowId: linked.chatId, threadId: linked.threadId };
      }
      if (!linked || !target) {
        await settleRun(tx, id, "skipped");
        return;
      }
      const { row, threadId, chatId } = linked;
      await recordTurn(tx, id, started, chatId);
      const saved = await manualGoalOccurrence(tx, row.id, started.turnId);
      const scheduled: ScheduledRunJob = {
        occurrenceId: saved.id, trigger: "manual", scheduleKind: row.kind, reminderId: row.id, title: row.title,
        instruction: row.instruction, visibility: row.visibility === "personal" ? "personal" : "org",
        contextMode: gmailReply && row.contextMode === "task" ? "task" : "conversation",
        aisaBudgetMicros: gmailReply ? row.aisaBudgetMicros : null, timeZone: row.timeZone, scheduledAt: saved.scheduledAt, createdByUserId: userId,
        target, ...(gmailReply ? { gmailReply } : { goal: { capMicros: row.capMicros, board: row.board } }),
      };
      await tx.update(message).set({ parts: scheduledTriggerParts(scheduled) }).where(eq(message.id, started.turnId));
      return { ...started, chat: { id: chatId, threadId }, scheduled, matched };
    }
    // Keep a receipt for private app and Teams deliveries, including scripts that may wait for a WhatsApp reply.
    if (item.deliveryChannel === "chat" && item.targetChatId) {
      const chat = await tx.query.chat.findFirst({
        where: { organizationId, id: item.targetChatId, threadRootId: recipient.id,
          OR: [{ platform: "teams" }, { chatType: "p2p", platform: { in: ["telegram", "imessage", "whatsapp"] } }] },
        columns: { id: true, channelId: true },
      });
      if (chat) {
        await recordTurn(tx, id, started, chat.id);
        return { ...started, chat: { id: chat.id, threadId: chat.channelId } };
      }
    }
    // Slack verifies the live destination outside this transaction.
    if (item.deliveryChannel !== "web") return { ...started, chat: null };
    const threadId = webThreadId(recipient.id);
    const chat = item.targetChatId
      ? await tx.query.chat.findFirst({ where: { id: item.targetChatId, organizationId } })
      : await ensureChat({ organizationId, platform: "web", chatType: "p2p", channelId: threadId, threadRootId: recipient.id }, tx);
    if (!chat || chat.platform !== "web" || chat.threadRootId !== recipient.id || chat.channelId !== threadId) {
      await settleRun(tx, id, "failed", "Delivery chat unavailable.", undefined, { sync });
      return;
    }
    if (item.handlerType === "agent") await recordTurn(tx, id, started, chat.id);
    return { ...started, chat: { id: chat.id, threadId } };
  });
}

type StartedRun = { item: Handler; memberId: string; userId: string; turnId: string; segmentId: string };

/** The delivery receipt and, for agent runs, billing anchor. */
async function recordTurn(tx: Database, runId: string, { item: { organizationId }, userId, turnId, segmentId }: StartedRun, chatId: string) {
  await tx.insert(message).values([
    { id: turnId, organizationId, chatId, role: "user", parts: [], turnId, createdByUserId: userId },
    { id: segmentId, organizationId, chatId, role: "assistant", parts: [], turnId, status: "unknown" },
  ]);
  await tx.update(run).set({ turnMessageId: turnId }).where(eq(run.id, runId));
}

/** Bind channel runs to the saved chat. Only a DM can create a chat at dispatch. */
export function startSlackEventTurn(runId: string, started: StartedRun, channelId: string) {
  return transaction(async tx => {
    const chat = started.item.deliveryChannel === "chat"
      ? await tx.query.chat.findFirst({ where: { organizationId: started.item.organizationId, id: started.item.targetChatId!,
        channelId, platform: "slack", chatType: "group" } })
      : await ensureChat({
      organizationId: started.item.organizationId, platform: "slack", chatType: "p2p", channelId, threadRootId: started.memberId,
    }, tx);
    if (!chat) throw new Error("slack_channel_unavailable");
    await recordTurn(tx, runId, started, chat.id);
    return { id: chat.id, threadId: channelId };
  });
}
