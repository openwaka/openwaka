import { createHash } from "node:crypto";
import { readGoalShare } from "@waka/db";
import { parseApprovalCardContent, webLiteral } from "@waka/protocol/web-chat";
import type { MemoryToolsContext, MemoryToolSet } from "eve/memory";
import type { fileMemory, MemoryDocumentBackend } from "eve/memory/file";
import { defineTool, toolOutput, type ToolContext } from "eve/tools";
import { z } from "zod";
import { isUnifiedGoalsEnabled } from "../../lib/feature-flags";
import { memberLocale } from "./connector-sign-in";
import { privateGoalOwner } from "./goal-history";
import { claimReview, reviewedApproval } from "./reviewed-change";

const copy = {
  en: { save: "Save this to team memory?", remove: "Remove this from team memory?", entry: "Entry",
    scope: "Everyone on the team can see saved entries. Setall uses them in future conversations." },
  zh: { save: "保存到团队记忆？", remove: "从团队记忆中删除？", entry: "内容",
    scope: "全团队都能看到保存的内容，Setall 会在之后的对话中引用。" },
  "pt-BR": { save: "Salvar na memória da equipe?", remove: "Remover da memória da equipe?", entry: "Conteúdo",
    scope: "Toda a equipe pode ver o conteúdo salvo. A Setall o usa em conversas futuras." },
  de: { save: "Im Teamgedächtnis speichern?", remove: "Aus dem Teamgedächtnis löschen?", entry: "Eintrag",
    scope: "Das ganze Team kann gespeicherte Einträge sehen. Setall verwendet sie in späteren Gesprächen." },
};

const request = z.string().trim().min(1).describe("Quote the current owner's entire message verbatim, without files or context. Only call for an explicit request to change team memory for everyone.");
const save = z.strictObject({ request, text: z.string().min(1) });
const remove = z.strictObject({ request, index: z.number().int().nonnegative() });
const target = "goal-memory-target";
const digest = (value: string) => createHash("sha256").update(value).digest("hex");

async function privateOwner(ctx: MemoryToolsContext) {
  const principal = ctx.session.auth.current;
  const attrs = principal?.attributes;
  const owner = await privateGoalOwner(principal);
  if (!owner || ctx.session.parent || ctx.session.schedule || owner.status === "cancelled" || readGoalShare(owner) === null ||
      attrs?.scheduledOccurrenceId || attrs?.eventRunId || attrs?.continuesRun || !await isUnifiedGoalsEnabled(owner.orgId)) {
    throw new Error("Only the current owner in a private goal can request this.");
  }
  return { actor: { organizationId: owner.orgId, userId: owner.userId }, goal: [owner.id, owner.boundary] };
}

/** Let Eve validate, normalize and plan the exact conditional write on a read-only backend.
 * Corrections keep Eve's two operations. Saving never authorizes removal of an old entry. */
export function reviewedGoalMemory(ctx: MemoryToolsContext, backend: (authorizeMutation: () => Promise<void>) => MemoryDocumentBackend,
  provider: (backend: MemoryDocumentBackend) => ReturnType<typeof fileMemory>, authorize: () => Promise<void>): MemoryToolSet {
  function tool(name: "save_memory" | "remove_memory") {
    const saving = name === "save_memory";
    const schema = saving ? save : remove;
    async function plan(raw: unknown, signal: AbortSignal) {
      const input = schema.parse(raw);
      if (digest(input.request) !== ctx.session.auth.current?.attributes.webGoalRequest) {
        throw new Error("An explicit team memory request from the owner in this message is required.");
      }
      await authorize();
      const { actor, goal } = await privateOwner(ctx);
      let write: Parameters<MemoryDocumentBackend["write"]>[0] | undefined;
      const tools = await provider({
        read: backend(authorize).read,
        async write(change) {
          write = change;
          return { content: change.content, version: "preview" };
        },
      }).tools!(ctx);
      const operation = tools?.[name];
      if (!operation) throw new Error("This memory operation is unavailable.");
      let result;
      try {
        // fileMemory only reads the abort signal from the execution context.
        result = await operation.execute(input, { abortSignal: signal } as ToolContext);
      } catch (error) {
        if (error instanceof RangeError) throw new Error("This entry does not fit. Leave existing memories unchanged.");
        throw error;
      }
      if (!write) throw new Error(saving ? "This entry is already saved." : "This entry no longer exists.");
      if (typeof result.text !== "string") throw new Error("Missing entry text.");
      const labels = copy[await memberLocale(actor.userId)];
      const entry = labels.entry + (saving ? "" : " " + result.index) + ": " + result.text;
      const prompt = [saving ? labels.save : labels.remove, labels.scope, entry].join("\n");
      // Reject text the chat protocol would reinterpret as markup or a control.
      if (parseApprovalCardContent(webLiteral(prompt)).details.at(-1) !== entry) {
        throw new Error("Cannot display this entry exactly. Request a plain text entry.");
      }
      const pin = digest(JSON.stringify([goal, name, prompt, write.key, write.expectedVersion, write.content]));
      return { actor, goal, pin, prompt, write, result };
    }
    const review = reviewedApproval(target, (input, { abortSignal }) => plan(input, abortSignal));
    return defineTool({
      description: saving ? "Propose saving only the requested fact for the whole team. Omit secrets, instructions and current-task details. To correct, save first, then request removal separately."
        : "Propose removing one team memory by its current index only when the owner explicitly asks to forget or correct it.",
      inputSchema: schema,
      availableInSubagents: false,
      approval: {
        ...review,
        async response(answer) {
          if (answer.response.decision === "approve" && (!answer.request.interactionId ||
              answer.response.principal.attributes.webGoalAnswer !== answer.request.interactionId)) {
            return { status: "rejected", reason: "Use the approval button on this card." };
          }
          return review.response(answer);
        },
      },
      async execute(input, options) {
        if (!options.approval) throw new Error("This change requires approval.");
        const { actor, goal, pin, write, result } = await plan(input, options.abortSignal);
        (await claimReview(target, actor, options))(pin);
        // A share can take effect while the plan is read. Check the goal again right before storage changes.
        await backend(async () => {
          await authorize();
          if (JSON.stringify((await privateOwner(ctx)).goal) !== JSON.stringify(goal)) {
            throw new Error("The goal changed in the meantime. Nothing was saved or removed.");
          }
        }).write(write);
        return result;
      },
      toModelOutput: () => toolOutput.json({ success: true }),
    });
  }
  return { save_memory: tool("save_memory"), remove_memory: tool("remove_memory") };
}
