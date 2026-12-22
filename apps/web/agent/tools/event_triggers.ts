import { randomUUID } from "node:crypto";
import { generateText } from "ai";
import {
  changeEventHandler, createEventTrigger, db, enqueueEvent, eventTriggers, issueWebhookSetup, tables,
} from "@waka/db";
import { defineDynamic, defineTool } from "eve/tools";
import { z } from "zod";
import { captureProductEvent } from "../../lib/analytics/product-server";
import { inboundUrl, setupUrl, trackHandler } from "../../lib/event-links";
import { chatAudience, teamAudience, turnChatAudience } from "../lib/chat-audience";
import { memberLocale } from "../lib/connector-sign-in";
import { dispatchEvents } from "../lib/event-dispatch";
import { eventPrompt } from "../lib/event-payload";
import { modelSelection } from "../lib/model-selection";
import { readableSlackSource } from "../lib/slack-event-access";
import { memberScope, requireMember, type MemberAuth } from "../lib/tool-support";
import { sameMemberConnectorResponder } from "./connectors";

const copy = {
  en: { create: "Create an event handler?", delete: "Delete this handler and its history?", update: "Change this event handler?", live: "Run this handler with real actions?", link: "Set up webhook (once within 30 minutes)", all: "All readable Slack channels" },
  zh: { create: "创建事件处理器？", delete: "删除该处理器和运行记录？", update: "修改事件处理器？", live: "实际执行此处理器的操作？", link: "设置 Webhook（30 分钟内可用一次）", all: "所有可读的 Slack 频道" },
  "pt-BR": { create: "Criar uma resposta a eventos?", delete: "Excluir esta resposta e o histórico?", update: "Alterar esta resposta a eventos?", live: "Executar ações reais?", link: "Configurar webhook (uma vez em 30 minutos)", all: "Todos os canais acessíveis do Slack" },
  de: { create: "Ereignisaktion erstellen?", delete: "Aktion und Verlauf löschen?", update: "Ereignisaktion ändern?", live: "Diese Aktion wirklich ausführen?", link: "Webhook einrichten (einmal in 30 Minuten)", all: "Alle lesbaren Slack-Kanäle" },
};

async function actorFor(auth: MemberAuth, audience = () => chatAudience(auth)) {
  const attrs = auth.current?.attributes;
  const scope = memberScope(auth);
  if (!scope?.memberId || !scope.userId || attrs?.scheduledOccurrenceId || attrs?.scheduledSegmentId || attrs?.eventRunId) return null;
  if (!await requireMember(auth).catch(() => null)) return null;
  const room = await audience();
  if (!room.teamAllowed || !teamAudience(room.audience)) return null;
  return { organizationId: scope.orgId, userId: scope.userId, memberId: scope.memberId, privateChat: room.audience === "direct" };
}

async function requireActor(auth: MemberAuth) {
  const actor = await actorFor(auth);
  if (!actor) throw new Error("A verified internal chat is required.");
  return actor;
}

type Actor = Awaited<ReturnType<typeof requireActor>>;

async function visible(actor: Actor) {
  const { items, sources } = await eventTriggers(actor);
  if (actor.privateChat) return { items, sources };
  return {
    items: items.filter(item => item.source.kind === "webhook" && item.visibility === "org"),
    sources: sources.filter(source => source.kind === "webhook"),
  };
}

async function manageable(actor: Actor, id: string) {
  const item = (await visible(actor)).items.find(item => item.id === id && item.canManage);
  if (!item) throw new Error("Event handler unavailable.");
  return item;
}

async function sendSetup(actor: Actor, sourceId: string, token: string) {
  const url = setupUrl(token);
  const inbound = inboundUrl(sourceId);
  try {
    const { deliverSetupLink } = await import("../channels/web");
    await deliverSetupLink(actor.memberId, randomUUID(), copy[await memberLocale(actor.userId)].link, url);
    return { inboundUrl: inbound, setupUrl: url };
  } catch {
    // Creation has already committed. A delivery failure must not prompt a duplicate creation.
    return { inboundUrl: inbound, setupUrl: null, recovery: "Choose New setup link in Scheduled tasks > Event handlers." };
  }
}

const newHandler = z.object({
  kind: z.enum(["webhook", "slack_channel"]),
  sourceId: z.string().min(1).optional().describe("Reuse a manageable source from list_event_triggers."),
  name: z.string().trim().min(1).max(100).optional(),
  title: z.string().trim().min(1).max(100), instruction: z.string().trim().min(1).max(2000),
  filterDescription: z.string().trim().max(500).optional(),
  authMode: z.enum(["hmac_sha256", "shared_token"]).default("hmac_sha256"),
  slackChannel: z.string().trim().min(1).max(120).optional().describe("Channel ID, #name, or * for all readable channels. Required for a new listener."),
}).strict();
const testInput = z.object({
  handlerId: z.string().min(1), samplePayload: z.string().max(16000), dryRun: z.boolean().default(true),
}).strict();
const update = z.object({
  handlerId: z.string().min(1), action: z.enum(["pause", "resume", "update", "setup_link", "delete"]),
  instruction: z.string().trim().min(1).max(2000).optional(),
}).strict();

export default defineDynamic(async ctx => {
  const current = await actorFor(ctx.session.auth, () => turnChatAudience(ctx));
  if (!current) return null;
  const labels = copy[await memberLocale(current.userId)];
  return {
    list_event_triggers: defineTool({
      description: "Check existing sources and handlers before creating one. Personal Slack listeners appear only in a private chat.",
      inputSchema: z.object({}).strict(),
      async execute(_, call) { return visible(await requireActor(call.session.auth)); },
    }),
    create_event_trigger: defineTool({
      availableInSubagents: false, inputSchema: newHandler,
      description: "After checking for duplicates, create an approved team webhook or a personal Slack listener and a handler. Results go to the creator's private web chat. Use a private chat for Slack listeners.",
      approval: {
        request: () => "user-approval", response: sameMemberConnectorResponder,
        prompt: ({ input }) => [
          labels.create, input.title, input.sourceId ?? (input.kind === "webhook" ? (input.name ?? input.title) + " · " + input.authMode :
            input.slackChannel === "*" ? labels.all : input.slackChannel), input.filterDescription, input.instruction,
        ].filter(Boolean).join("\n"),
      },
      async execute(raw, call) {
        const actor = await requireActor(call.session.auth);
        if (!call.approval) throw new Error("Approval required.");
        const input = newHandler.parse(raw);
        if (input.kind === "slack_channel" && !actor.privateChat) throw new Error("Use a private chat for personal listeners.");
        let target;
        if (input.sourceId) {
          if (!(await visible(actor)).sources.some(s => s.id === input.sourceId && s.kind === input.kind && s.canManage)) throw new Error("Source unavailable.");
          target = { sourceId: input.sourceId };
        } else if (input.kind === "webhook") {
          target = { kind: input.kind, name: input.name ?? input.title, authMode: input.authMode };
        } else {
          if (!input.slackChannel) throw new Error("Choose a Slack channel.");
          const channel = await readableSlackSource(actor.organizationId, actor.memberId, input.slackChannel === "*" ? null : input.slackChannel);
          if (!channel) throw new Error("Slack channel unavailable.");
          target = { kind: input.kind, ...channel };
        }
        const { token, ...created } = await createEventTrigger(actor, target, input);
        trackHandler(actor, "agent", created.kind, "create", created.handlerId);
        return { ...created, ...token && await sendSetup(actor, created.sourceId, token) };
      },
      toModelOutput: output => {
        if (!("setupUrl" in output)) return { type: "json", value: output };
        const { setupUrl, ...result } = output;
        return { type: "json", value: { ...result, sentToPrivateWebChat: !!setupUrl } };
      },
    }),
    test_event_trigger: defineTool({
      availableInSubagents: false, inputSchema: testInput,
      description: "Preview the handler with sample data. Default dry run has no tools or delivery. Only use dryRun false on an explicit request for a real run.",
      approval: {
        request: ({ toolInput }) => testInput.parse(toolInput).dryRun ? "not-applicable" : "user-approval",
        response: sameMemberConnectorResponder,
        prompt: ({ input }) => [labels.live, input.handlerId, input.samplePayload].join("\n"),
      },
      async execute(raw, call) {
        const actor = await requireActor(call.session.auth);
        const { handlerId, samplePayload, dryRun } = testInput.parse(raw);
        const item = await manageable(actor, handlerId);
        if (!dryRun) {
          if (!call.approval) throw new Error("Live testing requires approval.");
          const result = await enqueueEvent(actor.organizationId, item.sourceId, Buffer.byteLength(samplePayload), handlerId);
          if (!result.runs.length) throw new Error("Handler paused or event limit reached.");
          await dispatchEvents(call.to, result.runs, samplePayload);
          return { dryRun: false, status: "queued" };
        }
        const model = modelSelection(process.env);
        const startedAt = new Date();
        // Generate only text. No connected tools, files, sandbox, prior conversation or delivery channel.
        const { text } = await generateText({
          model: typeof model === "string" ? model : model.model, maxRetries: 0, abortSignal: call.abortSignal,
          system: "Simulate the event handler. Return only the proposed chat reply or NO_REPLY. Never claim that an external action took place.",
          prompt: eventPrompt(item, samplePayload),
        });
        const [run] = await db.insert(tables.eventHandlerRun).values({
          organizationId: actor.organizationId, handlerId, sourceId: item.sourceId, status: "dry_run", isDryRun: true,
          eventSummary: "Sample event", outputSummary: text.trim() === "NO_REPLY" ? "No reply" : "Reply proposed", startedAt, finishedAt: new Date(),
        }).returning({ id: tables.eventHandlerRun.id });
        captureProductEvent("waka_event_run_finished", { orgId: actor.organizationId, source: "agent", key: run.id }, { status: "dry_run" });
        return { dryRun: true, messages: text.trim() === "NO_REPLY" ? [] : [text] };
      },
    }),
    manage_event_trigger: defineTool({
      availableInSubagents: false, inputSchema: update,
      description: "Pause, resume or edit a handler, issue a fresh one-time setup link in private web chat, or delete just this handler.",
      approval: {
        request: ({ toolInput }) => ["delete", "update", "resume"].includes(update.parse(toolInput).action) ? "user-approval" : "not-applicable",
        response: sameMemberConnectorResponder,
        prompt: ({ input }) => [input.action === "delete" ? labels.delete : labels.update, input.handlerId, input.instruction].filter(Boolean).join("\n"),
      },
      async execute(raw, call) {
        const actor = await requireActor(call.session.auth);
        const { handlerId, action, instruction } = update.parse(raw);
        const item = await manageable(actor, handlerId);
        if (action === "setup_link") {
          const token = await issueWebhookSetup(actor, item.sourceId);
          if (!token) throw new Error("Webhook unavailable.");
          trackHandler(actor, "agent", "webhook", "setup");
          return sendSetup(actor, item.sourceId, token);
        }
        if (action !== "pause" && !call.approval) throw new Error("Approval required.");
        if (action === "update" && !instruction) throw new Error("Instruction required.");
        const result = await changeEventHandler(actor, handlerId, action === "delete" ? "delete" : action === "update" ?
          { instruction: instruction! } : { status: action === "pause" ? "paused" : "active" });
        if (!result) throw new Error("Handler unavailable.");
        trackHandler(actor, "agent", item.source.kind, action);
        return { handlerId, action };
      },
      toModelOutput: output => {
        if (!("setupUrl" in output)) return { type: "json", value: output };
        const { setupUrl, ...result } = output;
        return { type: "json", value: { ...result, sentToPrivateWebChat: !!setupUrl } };
      },
    }),
  };
});
