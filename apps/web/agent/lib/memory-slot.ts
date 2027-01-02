import { defaultNamespace, defineMemory, type MemoryNamespaceContext, type MemoryRecallMessage, type MemoryToolSet, type MemoryTurnStartedContext } from "eve/memory";
import { fileMemory, type MemoryDocumentBackend } from "eve/memory/file";
import { toolOutput } from "eve/tools";

import { memoryGrant, memoryToolsWritable, recordOrgMemoryWritable, type MemorySlot } from "./memory-scope";
import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import { memberScope } from "./tool-support";
import { reviewedGoalMemory } from "./goal-memory";
import { memoryBackend } from "./memory-store";

// The namespace is part of every memory's address, so nothing Eve may change belongs in it. Dev runs rebuilt code under
// different snapshot paths, and Eve 1.31 renamed the main agent from `__root__` to `inline:web`. Only the main agent has
// memory. My preferences and deletion compute the same address (personal-memory.ts, packages/db/src/deletion.ts).
export function conversationNamespace(context: MemoryNamespaceContext) {
  return defaultNamespace({ ...context, appRoot: "openwaka", node: "__root__" });
}

const maxCharacters = 8_000;
function slotMemory(backend: MemoryDocumentBackend) {
  return fileMemory({ backend, maxCharacters });
}

/** More recall messages after the slot's own entries, for the same authorized scope. */
type ExtraRecall = (ctx: MemoryTurnStartedContext) => Promise<MemoryRecallMessage[]>;

export function conversationMemory(slot: MemorySlot, description: string, extraRecall?: ExtraRecall) {
  const provider = slotMemory(memoryBackend(undefined, undefined, slot));
  const recall = !extraRecall ? provider.recall : {
    async "turn.started"(ctx: MemoryTurnStartedContext) {
      const own = await provider.recall["turn.started"](ctx);
      const messages = [...(own?.messages ?? []), ...await extraRecall(ctx)];
      return messages.length ? { messages } : null;
    },
  };
  return defineMemory({
    description,
    namespace: conversationNamespace,
    scope: async ({ session, abortSignal }) => {
      const grant = await memoryGrant(slot, session.auth, abortSignal);
      if (slot === "organization") {
        await recordOrgMemoryWritable(session.id, session.auth, Boolean(grant?.writable));
      }
      return grant?.scope ?? null;
    },
    provider: {
      recall,
      async tools(ctx): Promise<MemoryToolSet | null> {
        const expected = JSON.stringify(ctx.memory.scope.value);
        const access = await memoryToolsWritable(slot, ctx.session.id, ctx.session.auth, ctx.memory.scope.value, ctx.abortSignal, true);
        if (!access) return null;
        const authorize = async () => {
          const grant = await memoryGrant(slot, ctx.session.auth, ctx.abortSignal, true);
          if (!grant?.writable || JSON.stringify(grant.scope) !== expected) {
            throw new Error("Your permission to change this memory has expired.");
          }
        };
        const orgId = memberScope(ctx.session.auth)?.orgId;
        const backend = (authorizeMutation: () => Promise<void>) =>
          memoryBackend(() => workspaceBlobStore(process.env, orgId).objects(), authorizeMutation, slot);
        if (access === "review") return reviewedGoalMemory(ctx, backend, slotMemory, authorize);
        const guarded = backend(authorize);
        const tools = await provider.tools!(ctx);
        for (const [name, tool] of Object.entries(tools ?? {})) {
          tool.execute = async (input, options) => {
            let written = false;
            const native = slotMemory({
              read: guarded.read,
              async write(request) {
                const result = await guarded.write(request);
                written = true;
                return result;
              },
            });
            const nativeTools = await native.tools!(ctx);
            try {
              return await nativeTools![name]!.execute(input, options);
            } catch (error) {
              // Eve checks the formatted size again on each write conflict. Its default
              // overflow advice would encourage deleting the old entry before a replacement fits.
              if (name === "save_memory" && error instanceof RangeError) {
                const limit = error.message.startsWith("Memory would exceed the configured ")
                  ? `the ${maxCharacters.toLocaleString("en-US")}-character limit for this memory`
                  : error.message.startsWith("Memory text exceeds the ") ? "the 2,048-byte limit for one entry" : null;
                if (limit) {
                  throw new RangeError(`Not saved. This would exceed ${limit}. Existing entries are unchanged. Tell the user and do not remove entries to make room.`);
                }
              }
              throw error;
            } finally {
              // Duplicate saves and missing indices finish without a write. Check access
              // before returning their receipt (or a document error) to the caller.
              if (!written) await authorize();
            }
          };
          tool.toModelOutput = () => toolOutput.json({ success: true });
        }
        return tools;
      },
    },
  });
}
