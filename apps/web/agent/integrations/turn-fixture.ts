import { createRequire } from "node:module";
import { defineDynamic, type DynamicContext, type ToolContext } from "eve/tools";

import { adsForTurn } from "./ads";
import { connectorsForTurn } from "./connectors";
import { mcpServersForTurn, mcpTools } from "./mcp";
import { socialForTurn } from "./social";

const { dynamicEvaluate } = createRequire(createRequire(import.meta.url).resolve("eve/tools"))("#dynamic/definition.js");

/** What one source gives the integration tools of a turn, evaluated as Eve does it. */
export const turnAds = dynamicEvaluate(defineDynamic(adsForTurn));
export const turnConnectors = dynamicEvaluate(defineDynamic(connectorsForTurn));
export const turnSocial = dynamicEvaluate(defineDynamic(socialForTurn));

/** The servers a turn found, and which of them a call from `ctx` would still reach. Connects to none. */
export async function mcpForTurn(turn: unknown) {
  const servers = await mcpServersForTurn(turn as DynamicContext) ?? [];
  const { mcp_search } = mcpTools(servers);
  return {
    ids: servers.map(server => server.id),
    async reachable(ctx: unknown = turn) {
      const context = Object.assign({ abortSignal: new AbortController().signal }, ctx as ToolContext);
      const { accounts } = await mcp_search.execute({ limit: 50, only: false }, context) as { accounts: { targetId: string; status: string }[] };
      return accounts.flatMap(({ targetId, status }) => status === "active" ? [targetId] : []);
    },
  };
}
