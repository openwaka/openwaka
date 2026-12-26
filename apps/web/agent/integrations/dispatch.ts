import type { ToolContext, ToolDefinition, ToolModelOutputContext } from "eve/tools";
import type { ApprovalConfiguration } from "eve/tools/approval";
import type { z } from "zod";
import { deniedApproval } from "../lib/review-limit";
import { parseToolInput } from "../lib/tool-support";

type Args = Record<string, unknown>;
type Route = (raw: unknown) => { name: string; input: Args };
type Entry = Pick<ToolDefinition, "execute" | "toModelOutput"> & { inputSchema: z.ZodType<Args>; approval?: ApprovalConfiguration };

// The dictionary is the intersection of deployment capabilities and the chat's native tools.
// Re-parse after translating, including for approval responses on a different worker.
export function dispatcher(entries: Record<string, unknown>) {
  function resolve({ name, input }: ReturnType<Route>) {
    if (!Object.hasOwn(entries, name) || !entries[name]) throw new Error("This integration is unavailable in this chat.");
    const tool = entries[name] as Entry;
    return { tool, input: parseToolInput(tool.inputSchema, input), name };
  }
  async function run(name: string, raw: Args, ctx: ToolContext) {
    const { tool, input } = resolve({ name, input: raw });
    return await tool.execute(input, ctx) as Args;
  }
  function approval(route: Route): ApprovalConfiguration {
    return {
      async request(ctx) {
        try {
          const { tool, input, name } = resolve(route(ctx.toolInput));
          return tool.approval ? await tool.approval.request({ ...ctx, toolName: name, toolInput: input }) : "not-applicable";
        } catch (error) {
          return deniedApproval(error, ctx.session.auth);
        }
      },
      prompt(ctx) {
        const { tool, input, name } = resolve(route(ctx.input));
        return tool.approval?.prompt?.({ ...ctx, input, toolName: name }) ?? "Request a fresh review.";
      },
      async response(ctx) {
        const { tool, input, name } = resolve(route(ctx.request.toolInput));
        if (!tool.approval?.response) return { status: "rejected", reason: "Request a fresh review." };
        return tool.approval.response({ ...ctx, request: { ...ctx.request, toolName: name, toolInput: input } });
      },
    };
  }
  function execute(route: Route) {
    return async (raw: Args, ctx: ToolContext) => {
      const { name, input } = route(raw);
      return run(name, input, ctx);
    };
  }
  function project(name: string, result: Args, ctx: ToolModelOutputContext) {
    return (entries[name] as Entry | undefined)?.toModelOutput?.(result, ctx);
  }
  return { run, execute, approval, project, has: (name: string) => !!entries[name] };
}
export type Dispatch = ReturnType<typeof dispatcher>;
