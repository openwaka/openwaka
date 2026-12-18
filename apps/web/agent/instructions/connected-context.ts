import { defineDynamic, defineInstructions, type DynamicContext } from "eve/instructions";

import { turnChatAudience } from "../lib/chat-audience";
import { activeConnectedSummary, formatConnectedSummaryForPrompt } from "../lib/connected-summary";
import { isExternalSlackSender, memberScope } from "../lib/tool-support";

/**
 * Per-turn user-role snapshot of active connected apps and MCP servers visible in this chat.
 * Placed in user role (like local-time.ts) so the system prompt prefix keeps its prompt cache.
 * Respects channel audience isolation: skips external/unverified rooms, never injects personal
 * accounts into shared rooms (even when team accounts in channels are off; those rooms keep
 * only enabled team MCP servers while explicit personal-account tool calls stay handled on demand).
 */
export async function connectedContextInstruction(ctx: DynamicContext) {
  const principal = ctx.session.auth.current;
  if (!principal) return null;
  const scope = memberScope(ctx.session.auth);
  if (!scope?.orgId) return null;
  const room = await turnChatAudience(ctx);
  if (!room.teamAllowed || room.audience === "unknown" || room.audience === "external") return null;

  const isExternalSender = isExternalSlackSender(ctx.session.auth) || principal.attributes.teamsExternalSender === "true";
  const personalOnly = Boolean(room.personalAccountsOnly);
  // Personal accounts and their labels/emails are injected only in 1:1 direct chats, never in shared channels.
  const includePersonal = !isExternalSender && Boolean(scope.userId) && room.audience === "direct";

  const summary = await ctx.memo(
    ["connected-context", ctx.turn?.id ?? null, scope.orgId, includePersonal ? scope.userId : null, personalOnly],
    () => activeConnectedSummary({
      orgId: scope.orgId,
      userId: includePersonal ? scope.userId : null,
      personalOnly,
      includeMcp: true,
    }),
  );
  const content = formatConnectedSummaryForPrompt(summary);
  if (!content) return null;
  return defineInstructions({ role: "user", content });
}

export default defineDynamic(connectedContextInstruction);
