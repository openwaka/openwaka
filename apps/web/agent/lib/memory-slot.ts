import { defaultNamespace, defineMemory, type MemoryNamespaceContext, type MemoryRecallMessage, type MemoryToolSet, type MemoryTurnStartedContext } from "eve/memory";
import { fileMemory } from "eve/memory/file";
import { toolOutput } from "eve/tools";

import { memoryGrant, memoryToolsWritable, orgTopicsReadable, recordOrgMemoryAccess, topicsGranted, type MemorySlot } from "./memory-scope";
import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import { memberScope } from "./tool-support";
import { memoryBackend } from "./memory-store";
import { teamReadTools, teamWriteTools, topicRecall, TOPIC_CHARACTERS, type RunFileTool } from "./team-memory";

// Eve dev runs rebuilt code under different snapshot paths. The logical app stays the same.
export function conversationNamespace(context: MemoryNamespaceContext) {
  return defaultNamespace({ ...context, appRoot: "openwaka" });
}

/** More recall messages after the slot's own entries, for the same authorized scope. */
type ExtraRecall = (ctx: MemoryTurnStartedContext) => Promise<MemoryRecallMessage[]>;

const TOPICS_UNAVAILABLE = "Team memory topics are not available in this chat right now.";

/** The names of the topics, for a turn that may read them. */
const authorizedTopicRecall: ExtraRecall = async ctx =>
  await orgTopicsReadable(ctx.session.id, ctx.session.auth, ctx.memory.scope.value, ctx.abortSignal) ? topicRecall(ctx) : [];

/**
 * One memory slot: a pinned document recalled every turn. With `topics` (the organization slot), it also keeps topic
 * documents that recall lists by name only, with search and read tools in every internal chat that reads the slot
 * (team-memory.ts).
 */
export function conversationMemory(slot: MemorySlot, description: string, options: { extraRecall?: ExtraRecall; topics?: boolean } = {}) {
  const provider = fileMemory({ backend: memoryBackend(undefined, undefined, slot) });
  const extras = [...options.topics ? [authorizedTopicRecall] : [], ...options.extraRecall ? [options.extraRecall] : []];
  const recall = !extras.length ? provider.recall : {
    async "turn.started"(ctx: MemoryTurnStartedContext) {
      const own = await provider.recall["turn.started"](ctx);
      const messages = [...(own?.messages ?? [])];
      for (const extra of extras) messages.push(...await extra(ctx));
      return messages.length ? { messages } : null;
    },
  };
  return defineMemory({
    description,
    namespace: conversationNamespace,
    scope: async ({ session, abortSignal }) => {
      const grant = await memoryGrant(slot, session.auth, abortSignal);
      if (slot === "organization") {
        await recordOrgMemoryAccess(session.id, session.auth, grant);
      }
      return grant?.scope ?? null;
    },
    provider: {
      recall,
      async tools(ctx): Promise<MemoryToolSet | null> {
        const expected = JSON.stringify(ctx.memory.scope.value);
        // Topics are for internal chats. A room with people outside the team keeps the plain pinned-list tools.
        const topics = options.topics && await orgTopicsReadable(ctx.session.id, ctx.session.auth, ctx.memory.scope.value, ctx.abortSignal);
        const read = topics ? teamReadTools(ctx, async signal => {
          if (!topicsGranted(await memoryGrant(slot, ctx.session.auth, signal, true), ctx.memory.scope.value)) throw new Error(TOPICS_UNAVAILABLE);
        }) : null;
        if (!await memoryToolsWritable(slot, ctx.session.id, ctx.session.auth, ctx.memory.scope.value, ctx.abortSignal)) {
          return read;
        }
        const authorize = async (topic?: string) => {
          const grant = await memoryGrant(slot, ctx.session.auth, ctx.abortSignal, true);
          if (!grant?.writable || JSON.stringify(grant.scope) !== expected) {
            throw new Error("Your permission to change this memory has expired.");
          }
          // The room may have gained people outside the team since the tool was offered.
          if (topic !== undefined && grant.external) throw new Error(TOPICS_UNAVAILABLE);
        };
        const orgId = memberScope(ctx.session.auth)?.orgId;
        const run: RunFileTool = async (name, input, toolOptions, topic) => {
          let written = false;
          const guarded = memoryBackend(() => workspaceBlobStore(process.env, orgId).objects(), () => authorize(topic), slot, topic);
          const native = fileMemory({
            backend: {
              read: guarded.read,
              async write(request) {
                const result = await guarded.write(request);
                written = true;
                return result;
              },
            },
            ...topic !== undefined && { maxCharacters: TOPIC_CHARACTERS },
          });
          const nativeTools = await native.tools!(ctx);
          try {
            return await nativeTools![name]!.execute(input, toolOptions);
          } finally {
            // Duplicate saves and missing indices finish without a write. Check access
            // before returning their receipt (or a document error) to the caller.
            if (!written) await authorize(topic);
          }
        };
        if (read) return { ...read, ...teamWriteTools(ctx, run) };
        const tools = await provider.tools!(ctx);
        for (const [name, tool] of Object.entries(tools ?? {})) {
          tool.execute = (input, toolOptions) => run(name as "save_memory" | "remove_memory", input, toolOptions);
          tool.toModelOutput = () => toolOutput.json({ success: true });
        }
        return tools;
      },
    },
  });
}
