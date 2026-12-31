import { customApiOverrides } from "@waka/db";
import { defineTool, type ToolContext } from "eve/tools";
import { z } from "zod";

import { defaultApiMode } from "../../lib/custom-api";
import { connectionRoom } from "../lib/chat-audience";
import { integrationActionId } from "../lib/connector-batch";
import { callSchema } from "../lib/custom-api-request";
import type { OutputSession } from "../lib/external-output";
import { parseToolInput, requireMember, type MemberAuth } from "../lib/tool-support";
import { apiRequests, type ApiTarget } from "./api-requests";
import { namesConnection, rank } from "./match";

const unavailable = "This API action is unavailable. Search again, or check the integration settings.";
const searchInput = z.object({
  query: z.string().optional(), service: z.string().optional(), limit: z.number(), only: z.boolean(),
});
const describeInput = z.object({ actionIds: z.array(integrationActionId) });
const executeInput = callSchema.extend({
  actionId: integrationActionId, askFirst: z.boolean().optional(), language: z.enum(["en", "zh", "de", "pt-BR"]).optional(),
});

const properties = {
  path: { type: "string", description: "Relative endpoint under baseUrl. No host, query or fragment." },
  query: { type: "object", description: "Non-secret query parameters.", additionalProperties: { type: "string" } },
  body: { type: ["object", "array", "string"], description: "JSON request body. Authentication is automatic." },
};

export function customApiTools(targets: ApiTarget[], session?: OutputSession, fetchImpl?: typeof fetch) {
  async function requireRoom(auth: MemberAuth) {
    const scope = await requireMember(auth);
    if (!(await connectionRoom(auth)).teamAllowed || targets.some(target => target.organizationId !== scope.orgId)) throw new Error(unavailable);
  }
  function find(actionId: string) {
    const [, id, method] = /^api:([^:]+):([A-Z]+)$/.exec(actionId) ?? [];
    const target = targets.find(item => item.id === id);
    if (!target || !method || !target.allowedMethods.includes(method)) throw new Error(unavailable);
    return { target, method };
  }
  const describe = ({ id, name, slug, baseUrl, docsUrl, scope, ownerMemberId }: ApiTarget, method: string, chosen: string | undefined) => ({
    actionId: `api:${id}:${method}`, source: "custom_api", scope: scope ?? (ownerMemberId ? "personal" : "team"), apiName: name, slug, baseUrl, docsUrl, method,
    effect: method === "GET" ? "read" : "change", permission: chosen ?? defaultApiMode(method),
  });

  return {
    custom_api_search: defineTool({
      description: "Find visible REST APIs", inputSchema: searchInput,
      async execute({ query, service, limit, only }, ctx: ToolContext) {
        await requireRoom(ctx.session.auth);
        const apis = service ? targets.filter(({ id, name, slug }) => namesConnection(service, name, id, slug)) : targets;
        // An API says nothing about its endpoints, so its name, address and documentation are all there is to match.
        const matched = query && !only && !service ? rank(query, apis, ({ name, slug, baseUrl, docsUrl }) => ({ name: `${name} ${slug}`, text: `${baseUrl} ${docsUrl ?? ""}` })) : apis;
        const matchedActions = query || only || service ? (await Promise.all(matched.map(async target => {
          const overrides = await customApiOverrides(target.id);
          return target.allowedMethods.map(method => describe(target, method, overrides[method]));
        }))).flat().filter(action => action.permission !== "off") : [];
        const actions = matchedActions.slice(0, limit);
        return {
          accounts: apis.map(({ id, name, slug, baseUrl, scope, ownerMemberId }) => ({
            source: "custom_api", targetId: id, label: name, slug, baseUrl, scope: scope ?? (ownerMemberId ? "personal" : "team"), status: "active",
          })),
          actions, remaining: Math.max(0, matchedActions.length - actions.length), unavailable: [],
        };
      },
    }),
    custom_api_describe: defineTool({
      description: "Read how to call the team's REST APIs", inputSchema: describeInput,
      async execute({ actionIds }, ctx: ToolContext) {
        await requireRoom(ctx.session.auth);
        return { actions: await Promise.all(actionIds.map(async actionId => {
          const { target, method } = find(actionId);
          const { body, ...rest } = properties;
          return { ...describe(target, method, (await customApiOverrides(target.id))[method]), defaultMode: defaultApiMode(method),
            inputSchema: { type: "object", required: ["path"], properties: { ...rest, ...(method !== "GET" && { body }) }, additionalProperties: false } };
        })) };
      },
    }),
    custom_api_execute: defineTool({
      description: "Send one request to a team REST API", inputSchema: executeInput,
      ...apiRequests(input => {
        const { actionId, askFirst, language, ...call } = parseToolInput(executeInput, input);
        return { ...find(actionId), call, askFirst, language };
      }, { session, fetchImpl }),
    }),
  };
}
