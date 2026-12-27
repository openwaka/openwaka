import { unifiedTurn } from "../integrations/flag";
import { defineDynamic, defineInstructions, type DynamicContext } from "eve/instructions";

import { oomolTeamConfigFromEnv } from "@waka/connector-client";

import { mcpServerPath } from "../../lib/mcp-oauth-lock";
import { chatLink } from "../../lib/org-link";
import { interactiveSlackRoom, turnChatAudience } from "../lib/chat-audience";
import { activeConnectedSummary, formatConnectedSummaryForPrompt } from "../lib/connected-summary";
import { isExternalSlackSender, memberScope } from "../lib/tool-support";

/** Says what the list leaves out, without telling the room whose accounts exist. */
const OWN_ACCOUNTS = "This list leaves out the current speaker's own accounts, which may also be connected and work here. For “my” inbox, calendar or files, use connector_execute_action with scope personal; for “our” or shared ones, scope team. Do not ask which account when they said so.";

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

  const isExternalSender = isExternalSlackSender(ctx.session.auth);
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
  const signIn = summary.mcpSignIn?.map(({ id, name }) => `${name}: ${chatLink(mcpServerPath(id), scope.orgId, principal.authenticator)}`);
  const content = [
    formatConnectedSummaryForPrompt(summary),
    signIn && `These team MCP servers have no working sign-in, so their tools are missing here: ${signIn.join("; ")}. When a request needs one, say that a team admin has to sign in on that page.`,
  ].filter(Boolean).join(" ");
  const unified = await unifiedTurn(ctx);
  if (!content && !unified) return null;
  const ownAccounts = !personalOnly && interactiveSlackRoom(ctx.session.auth, room) && Boolean(oomolTeamConfigFromEnv(process.env));
  const context = ownAccounts ? `${content} ${OWN_ACCOUNTS}` : content;
  if (!unified) return defineInstructions({ role: "user", content: context });
  return defineInstructions({ role: "user", content: [
    context.replaceAll("connector_search_actions", "integration_search").replaceAll("connector_execute_action", "integration_execute"),
    "Use integration_search and integration_describe for connected apps, social accounts, ads, the team's MCP servers (source mcp) and its REST APIs (source custom_api). MCP tools are not in eve__search here, and a REST API has no method tool of its own. Use integration_execute for single actions and batches (items), integration_connect for sign-in or disconnect, and integration_manage for account settings and permissions when available.",
  ].filter(Boolean).join(" ") });
}

export default defineDynamic(connectedContextInstruction);
