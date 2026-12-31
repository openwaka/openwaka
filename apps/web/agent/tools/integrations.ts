import { defineDynamic, defineTool } from "eve/tools";
import { aisaApiConfigFromEnv } from "../lib/aisa-api";
import { customApiTools } from "../integrations/custom-api";
import { mcpServersForTurn, mcpTools } from "../integrations/mcp";
import { externalOutput, SEARCH_INLINE_RESULT_CHARS, type OutputSession } from "../lib/external-output";
import { discovery } from "../integrations/discovery";
import { dispatcher } from "../integrations/dispatch";
import { scheduledTurn } from "../integrations/turn";
import { servicePermissions } from "../integrations/manage";
import { connection, connectInput, describeInput, execution, executeInput, management, manageInput, searchInput } from "../integrations/routing";
import { adsForTurn, adsTools } from "../integrations/ads";
import { asaasForTurn } from "../integrations/asaas";
import { connectorsForTurn, connectorTools } from "../integrations/connectors";
import { customApisForTurn } from "../integrations/api-requests";
import { socialForTurn, socialTools } from "../integrations/social";

// Only handlers capture a session. Descriptions and schemas never include an account or the current speaker.
const definitions = {
  search: {
    description: "Find actions and connected accounts for apps (oomol), social accounts (social), ad accounts (ads), MCP servers (mcp) and custom REST APIs (custom_api), including the speaker's personal ones in direct chats. " +
      "Omit query to list accounts. For an MCP server or REST API pass its name as service; source mcp without query lists tools up to limit (default 50, max 50) and reports remaining when more exist. An API returns one action per permitted method, not its endpoints. Use short English keywords for actions. Filter by source, platform or service slug. " +
      "Prefer the person's own connected accounts (scope personal for my mail or files, team for shared work). A sharedBy account belongs to that teammate. " +
      "For public data use aisa_search. For Slack or Teams chat, Setall Docs, local files or a direct URL (web_fetch) use their dedicated tools. " +
      "Use social for posting and engagement, ads for ad campaigns and spend. Reddit posts and TikTok Shop use oomol. " +
      "Use integration_describe on the returned actionIds before execution. Existing app accounts remain usable even if new sign-ins use a different provider. A disconnected or expired account cannot supply live information. Do not invent IDs or treat a catalog result as evidence of a connection.",
    inputSchema: searchInput,
  },
  describe: {
    description: "Look up 1–20 exact actionIds from integration_search. Returns input schemas, effects, account permissions and provider rules. " +
      "Optionally narrow to an app account label and scope, or a social or ads targetId. For custom_api use docsUrl and the person's words to find the endpoint, never guess one. Check the rules for admin-only actions, prices, delivery and scheduling. " +
      "Off blocks the action, Ask requires approval and Auto can still ask if the request is unclear. Never change permissions to bypass a refusal.",
    inputSchema: describeInput,
  },
  execute: {
    description: "Run one actionId or an app batch. For app actions (e.g. gmail.send_email), pass input and optional scope and account (exact label, not a verified address). " +
      "Gmail silently falls back to the mailbox address for an unverified fromEmail. If a requested sender isn't known to be the mailbox address (gmail.get_profile) or a verified alias, name the fallback and let the person choose before calling. Gmail aliases can't be listed here. " +
      "Use personal for my account and team for shared work. Never reuse another speaker's account. Set askFirst when the person requests review. " +
      "A missing app account may wait for private sign-in. Finish independent work first. For 2–20 outgoing items on one app account use service, scope, optional account and items instead of actionId. Report skipped items without retrying. " +
      "For ads:<operationId> pass the ad connection's targetId. Use whole currency units and the ad account time zone. For social:<operationId> put accountId(s) from search in the described fields. " +
      "Use pathParams, query and body as described. Never pass profileId. Ads start paused unless explicitly asked for startDelivery:true. Use isDraft:true to draft, scheduledFor with timezone to schedule, and publishNow:true only when explicitly asked. Use maxPriceUsd only after a price rejection and explicit consent to the higher price. " +
      "For mcp:<serverId>:<tool> put the tool's arguments in input. For api:<apiId>:<METHOD> put a relative path, query and JSON body in input, never credentials. " +
      "Pass language for cards. Never retry unknown outcomes, check with a read. Do not repeat denied actions. Scheduled tasks cannot change ads or social accounts. " +
      "Older instructions naming connector_execute_action, ads_execute, social_execute, team-mcp-<serverId>__<tool>, eve__tool for an MCP tool or api_<slug>_<method> mean this tool. Find such actions with integration_search, not eve__search.",
    inputSchema: executeInput,
  },
  connect: {
    description: "Connect, reconnect or disconnect an account when requested. Use service for apps and platform for social or ads. " +
      "For ads specify source ads (meta, instagram, google, tiktok, linkedin, microsoft, pinterest, reddit), force for a new sign-in. " +
      "Use twitter for X and googlebusiness for Google Business Profile. Any member can add an app account, personal or team. Any full member of the company can also connect a social or ad account for the team, not guests or people from other organizations. Reconnecting or disconnecting a social or ad account requires a team admin (when the speaker is not an admin, tell them to ask an admin instead of calling this tool). Pass source and targetId for disconnect, or reconnectAccountId for social reconnect. " +
      "For apps use exact account label and scope for existing accounts, another for an additional account. Leave unspecified scope open for sign-in. " +
      "To add a REST API (formerly create_custom_api), use source custom_api with optional scope (team for admins, or personal in direct chat when allowed) and draft: name, public HTTPS baseUrl, allowedMethods, authType, and authMeta headerName for api_key_header, queryParam for api_key_query or hmacHeader and hmacAlgorithm for hmac. Give them the returned 24-hour setup link, where the key is entered. MCP servers are added and signed in to on the Integrations page only (team servers by admins; personal servers by any member when allowed). " +
      "Pass language. Never request secrets or paste sign-in URLs. A private sign-in card is pending until the tool confirms success.",
    inputSchema: connectInput,
  },
  manage: {
    description: "List or update tool permissions for one account. For apps pass service, account and scope. For team social or ad accounts, and team or personal MCP servers and REST APIs pass source and targetId. " +
      "Only on explicit request, submit changes with actionId and mode (default removes the override), or resetAll. Changes need a manager's approval: social, ads, and team mcp/custom_api need an admin; personal mcp/custom_api need their owner in a direct chat. " +
      "For apps use rename_account with renames, or share_account with sharing, account and teammates as needed. Sharing with the whole team or external channels requires explicit permission. " +
      "For a team social or ad account the provider controls the name and the whole team already has access. Use a direct chat for personal accounts. Never make a private account available to teammates without a request. Do not infer the email address of an account from its label. Pass language for the card.",
    inputSchema: manageInput,
  },
};

/** Added only for teams with Asaas, so every other team keeps the same descriptions. */
const asaas = {
  search: " For Pix charges and payers in the team's Asaas account pass service asaas.",
  execute: " For asaas:<action> put its fields in input. Say that a Pix charge is paid only when asaas:get_charge returns paid true, never because of a screenshot or message.",
  connect: " Service asaas returns the page where a team admin enters the key. Never take a key in chat.",
};

export function integrationTools(env = process.env, session?: OutputSession, options: { scheduled?: boolean; entries?: Record<string, unknown> } = {}) {
  const scheduled = !!options.scheduled;
  const entries = options.entries ?? {
    ...connectorTools(env, session, { scheduled }), ...adsTools(env, session, { scheduled }),
    ...socialTools(env, session, { scheduled }),
  };
  if (!Object.keys(entries).length) return null;
  const caller = session?.auth.current;
  const manageServices = !!(entries.ads_connect || entries.social_connect) && !caller?.attributes.webAudience;
  // The setup of a REST API is offered in the same chats as a team's other settings, except these two.
  const managePermissions = manageServices || (!!entries.create_custom_api && !caller?.attributes.webAudience && caller?.authenticator !== "waka-teams");
  const d = dispatcher({ ...entries, ...(managePermissions && { service_permissions: servicePermissions(env) }) });
  const aisaConfigured = Boolean(aisaApiConfigFromEnv(env));
  const { search, describe } = discovery(d, scheduled, aisaConfigured);
  const connectRoute = (raw: unknown) => connection(raw, {
    aisaConfigured, social: manageServices && d.has("social_connect"), ads: manageServices && d.has("ads_connect"), oomol: d.has("connector_connect"), asaas: d.has("asaas_connect"),
  });
  const output = externalOutput({ session, folder: "connectors" });
  const described = (name: "search" | "execute" | "connect") => d.has("asaas_search")
    ? { ...definitions[name], description: definitions[name].description + asaas[name] } : definitions[name];
  return {
    integration_search: defineTool({ ...described("search") as typeof definitions.search, execute: search,
      toModelOutput: externalOutput<Awaited<ReturnType<typeof search>>>({
        session, folder: "connectors", inlineLimit: SEARCH_INLINE_RESULT_CHARS,
        metadata: ({ remaining }) => (remaining ? { remaining } : {}),
      }) }),
    integration_describe: defineTool({ ...definitions.describe, execute: describe,
      toModelOutput: externalOutput<Awaited<ReturnType<typeof describe>>>({
        session, folder: "connectors",
        // A large schema is saved to a file. The tips and the unknown IDs stay in view.
        metadata: ({ actions, unknownActionIds, hint }) => {
          const tips = actions.flatMap(({ actionId, tip }) => tip ? [[String(actionId), tip]] : []);
          return { ...(tips.length && { tips: Object.fromEntries(tips) }), ...(unknownActionIds && { unknownActionIds, hint }) };
        },
      }) }),
    integration_execute: defineTool({
      ...described("execute") as typeof definitions.execute, execute: d.execute(execution), approval: d.approval(execution),
      // Keep native offload paths, metadata and per-item outcomes after a durable resume.
      toModelOutput(result, ctx) {
        const name = result.source === "asaas" ? "asaas_execute" : "operationId" in result ? ("connectionId" in result ? "ads_execute" : "social_execute")
          : "results" in result ? "connector_execute_batch" : result.source === "mcp" ? "mcp_execute"
          : "status" in result && "body" in result ? "custom_api_execute" : "connector_execute_action";
        return d.project(name, result, ctx) ?? output(result, ctx);
      },
    }),
    ...(!scheduled && (manageServices || !!entries.connector_connect || !!entries.create_custom_api || !!entries.asaas_connect) && {
      integration_connect: defineTool({ ...described("connect") as typeof definitions.connect, execute: d.execute(connectRoute), approval: d.approval(connectRoute), availableInSubagents: false, toModelOutput: output }),
    }),
    ...(!scheduled && (managePermissions || !!entries.connector_manage_account) && {
      integration_manage: defineTool({ ...definitions.manage, execute: d.execute(management), approval: d.approval(management), availableInSubagents: false, toModelOutput: output }),
    }),
  };
}

export default defineDynamic(async ctx => {
  const [oomol, ads, social, servers, apis, pix] = await Promise.all([
    connectorsForTurn(ctx), adsForTurn(ctx), socialForTurn(ctx), mcpServersForTurn(ctx), customApisForTurn(ctx), asaasForTurn(ctx),
  ]);
  const scheduled = scheduledTurn(ctx);
  // A team's chats keep the same tools before its first server or API. An external room gets them once something is open to it.
  return integrationTools(process.env, ctx.session, { scheduled, entries: {
    ...oomol, ...ads, ...social, ...pix,
    ...(servers && (apis?.internal || servers.length > 0) && mcpTools(servers, ctx.session)),
    ...(apis && (apis.internal || apis.targets.length > 0) && customApiTools(apis.targets, ctx.session)),
    ...(apis?.setup && { create_custom_api: apis.setup }),
  } });
});
