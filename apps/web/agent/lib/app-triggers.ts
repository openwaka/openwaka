import { isDeepStrictEqual } from "node:util";
import { createEventTrigger, db, EventHandlerConfigError, eventTriggers, isBuiltInSource, listConnectionAccounts } from "@waka/db";
import { z } from "zod";
import { chatConnectSummary } from "../../lib/api/catalog-connection";
import { appProject, createSubscription, syncSubscription } from "../../lib/app-subscriptions";
import { connectorFingerprint } from "./connector-batch";
import { connectorToolName } from "./connector-approval";

type Actor = { organizationId: string; userId: string; memberId: string; privateChat: boolean };
type AppInput = { sourceId?: string; connectionId?: string; triggerId?: string; config?: Record<string, unknown> };
const manualSetup = new Set(["slackbot", "microsoft_teams_bot", "feishu_app_bot", "intercom"]);

async function serviceName(actor: Actor, service: string) {
  if (manualSetup.has(service)) return null;
  const summary = await chatConnectSummary({ ...actor, orgId: actor.organizationId, service, scope: "team" });
  return summary && summary.mode !== "unsupported" ? summary.serviceName : null;
}

export async function listAppTriggers(actor: Actor, service: string) {
  if (!await serviceName(actor, service)) return { accounts: [], triggers: [] };
  const accounts = await listConnectionAccounts(actor.organizationId, service, actor.privateChat ? actor.userId : null);
  const types = await appProject().listTriggerTypes(service);
  return {
    accounts: accounts.filter(a => a.status === "active").map(a => ({ connectionId: a.id, label: a.label, scope: a.accessScope })),
    triggers: types.filter(t => t.id.startsWith(service + ".")),
  };
}

export async function planAppTrigger(actor: Actor, input: AppInput, reuse = false) {
  const { sources } = await eventTriggers(actor);
  const existing = input.sourceId && sources.find(s => s.id === input.sourceId && s.canManage && s.kind === "app" && (!s.personal || actor.privateChat));
  if (isBuiltInSource(existing || { appTriggerId: input.triggerId })) throw new Error("Create a separate page watch in chat without a source ID or goal.");
  if (!process.env.OOMOL_WEBHOOK_SECRET?.trim()) throw new Error("Set up the project webhook before creating app triggers.");
  if (input.sourceId && !existing) throw new Error("App source unavailable.");
  const connectionId = existing ? existing.connectionId : input.connectionId;
  const triggerId = existing ? existing.appTriggerId : input.triggerId;
  const raw = existing ? existing.appTriggerConfig : input.config ?? {};
  if (!connectionId || !triggerId || !raw) throw new Error("Choose connectionId and triggerId from list_app_triggers.");
  const service = triggerId.split(".")[0];
  const app = await serviceName(actor, service);
  if (!app) throw new Error("This app does not support automatic setup.");
  const accounts = await listConnectionAccounts(actor.organizationId, service, actor.userId);
  const account = accounts.find(a => a.id === connectionId && a.status === "active");
  if (!account?.connectedAccountId) throw new Error("Select an active account you can use.");
  const personal = account.accessScope !== "team";
  if (personal && !actor.privateChat) throw new Error("Use a private chat for a personal or limited account.");
  if (existing && existing.personal !== personal) throw new Error("Account sharing has changed.");
  const type = await appProject().getTriggerType(triggerId);
  const checked = z.fromJSONSchema(type.configSchema).safeParse(raw);
  if (!checked.success) throw new Error("Check trigger settings. " + z.prettifyError(checked.error));
  const config = z.record(z.string(), z.unknown()).parse(checked.data);
  const duplicate = sources.find(s => s.connectionId === connectionId && s.appTriggerId === triggerId &&
    s.personal === personal && isDeepStrictEqual(s.appTriggerConfig, config));
  if (!existing && duplicate && !(reuse && duplicate.canManage)) throw new Error(duplicate.canManage
    ? "Already watching this account. Offer to add a handler with sourceId " + duplicate.id + "."
    : "Already watching this account. Ask its manager to add a handler.");
  const name = app + " · " + account.label;
  const target = {
    kind: "app" as const, name, connectionId, personal, connectedAccountId: account.connectedAccountId,
    remoteUserId: account.subjectId, appTriggerId: triggerId, appTriggerConfig: config,
  };
  return { target, allowExternal: !personal && account.allowExternalChannels, sourceId: existing ? existing.id : duplicate?.id, trigger: connectorToolName(undefined, triggerId), pin: connectorFingerprint({ input, target }, account) };
}

export async function saveAppTrigger(actor: Actor, input: AppInput & Parameters<typeof createEventTrigger>[2], verify: (pin: string, target: Awaited<ReturnType<typeof planAppTrigger>>["target"]) => void,
  destination?: Parameters<typeof createEventTrigger>[2]["destination"]) {
  const { target, pin, sourceId, allowExternal } = await planAppTrigger(actor, input, !!input.goal);
  verify(pin, target);
  if (destination && "external" in destination && destination.external && !allowExternal) {
    throw new EventHandlerConfigError("Choose an internal Slack channel or a private chat for this source.");
  }
  if (sourceId) return createEventTrigger(actor, { sourceId }, { ...input, destination }, syncSubscription);
  const creation = createSubscription({
    userId: target.remoteUserId, connectedAccountId: target.connectedAccountId,
    triggerId: target.appTriggerId, config: target.appTriggerConfig,
  });
  try {
    const { id } = await creation.result;
    return await createEventTrigger(actor, { ...target, appSubscriptionId: id }, { ...input, destination });
  } catch (error) {
    await syncSubscription.undo(creation);
    throw error;
  }
}

export async function subscriptionHealth(sources: Awaited<ReturnType<typeof eventTriggers>>["sources"]) {
  const ids = sources.filter(s => s.kind === "app" && s.connectionId).slice(0, 10).map(s => s.id);
  if (!ids.length) return new Map<string, null>();
  const rows = await db.query.eventSource.findMany({ where: { id: { in: ids } }, columns: { id: true, appSubscriptionId: true } });
  return new Map(await Promise.all(rows.map(async row => {
    try {
      const status = row.appSubscriptionId && await appProject().getTriggerSubscription(row.appSubscriptionId, { timeoutMs: 2000 });
      return [row.id, status || null] as const;
    } catch {
      return [row.id, null] as const;
    }
  })));
}
