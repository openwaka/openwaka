import { defaultNamespace, defineMemory, type MemoryNamespaceContext, type MemoryRecallMessage, type MemoryToolSet, type MemoryTurnStartedContext } from "eve/memory";
import { fileMemory } from "eve/memory/file";
import { toolOutput } from "eve/tools";

import { memoryGrant, type MemorySlot } from "./memory-scope";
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

/**
 * One memory slot: a pinned document recalled every turn. With `topics`, the slot also keeps topic documents that
 * recall lists by name only, with search and read tools wherever the slot can be read (team-memory.ts).
 */
export function conversationMemory(slot: MemorySlot, description: string, options: { extraRecall?: ExtraRecall; topics?: boolean } = {}) {
  const provider = fileMemory({ backend: memoryBackend(undefined, undefined, slot) });
  const extras = [...options.topics ? [topicRecall] : [], ...options.extraRecall ? [options.extraRecall] : []];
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
    scope: async ({ session, abortSignal }) => (await memoryGrant(slot, session.auth, abortSignal))?.scope ?? null,
    provider: {
      recall,
      async tools(ctx): Promise<MemoryToolSet | null> {
        const expected = JSON.stringify(ctx.memory.scope.value);
        const allowed = async (fresh: boolean) => {
          const grant = await memoryGrant(slot, ctx.session.auth, ctx.abortSignal, fresh);
          return grant?.writable && JSON.stringify(grant.scope) === expected;
        };
        const read = options.topics ? teamReadTools(ctx) : null;
        if (!await allowed(false)) return read;
        const authorize = async () => {
          if (!await allowed(true)) throw new Error("Your permission to change this memory has expired.");
        };
        const orgId = memberScope(ctx.session.auth)?.orgId;
        const run: RunFileTool = async (name, input, toolOptions, topic) => {
          let written = false;
          const guarded = memoryBackend(() => workspaceBlobStore(process.env, orgId).objects(), authorize, slot, topic);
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
            if (!written) await authorize();
          }
        };
        if (options.topics) return { ...read, ...teamWriteTools(ctx, run) };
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
