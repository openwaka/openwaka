import { defineDynamic, defineTool } from "eve/tools";
import { aisaApiConfigFromEnv } from "../lib/aisa-api";
import { externalOutput, SEARCH_INLINE_RESULT_CHARS, type OutputSession } from "../lib/external-output";
import { discovery } from "../integrations/discovery";
import { dispatcher } from "../integrations/dispatch";
import { scheduledTurn, unifiedTurn } from "../integrations/flag";
import { servicePermissions } from "../integrations/manage";
import { connection, connectInput, describeInput, execution, executeInput, management, manageInput, searchInput } from "../integrations/routing";
import { adsForTurn, adsTools } from "./ads";
import { connectorsForTurn, connectorTools } from "./connectors";
import { socialForTurn, socialTools } from "./social";

// Only handlers capture a session. Descriptions and schemas never include an account or the current speaker.
const definitions = {
  search: {
    description: "Find actions and connected accounts for apps (oomol), social accounts (social) and ad accounts (ads). " +
      "Omit query to list accounts. Use short English keywords for actions. Filter by source, platform or service slug and read/change. " +
      "Prefer the person's own connected accounts (scope personal for my mail or files, team for shared work). A sharedBy account belongs to that teammate. " +
      "For public data use aisa_search. For Slack or Teams chat, Waka Docs, local files or a direct URL (web_fetch) use their dedicated tools. " +
      "Use social for posting and engagement, ads for ad campaigns and spend. Reddit posts and TikTok Shop use oomol. " +
      "Use integration_describe on the returned actionIds before execution. Existing app accounts remain usable even if new sign-ins use a different provider. A disconnected or expired account cannot supply live information. Do not invent IDs or treat a catalog result as evidence of a connection.",
    inputSchema: searchInput,
  },
  describe: {
    description: "Look up 1–20 exact actionIds from integration_search. Returns input schemas, effects, account permissions and provider rules. " +
      "Optionally narrow to an app account label and scope, or a social or ads targetId. Check the rules for admin-only actions, prices, delivery and scheduling. " +
      "Off blocks the action, Ask requires approval and Auto can still ask if the request is unclear. Never change permissions to bypass a refusal.",
    inputSchema: describeInput,
  },
  execute: {
    description: "Run one actionId or an app batch. For app actions (e.g. gmail.send_email), pass input and optional scope and account (exact label, not a verified address). " +
      "Use personal for my account and team for shared work. Never reuse another speaker's account. Set askFirst when the person requests review. " +
      "A missing app account may wait for private sign-in. Finish independent work first. For 2–20 outgoing items on one app account use service, scope, optional account and items instead of actionId. Report skipped items without retrying. " +
      "For ads:<operationId> pass the ad connection's targetId. Use whole currency units and the ad account time zone. For social:<operationId> put accountId(s) from search in the described fields. " +
      "Use pathParams, query and body as described. Never pass profileId. Ads start paused unless explicitly asked for startDelivery:true. Use isDraft:true to draft, scheduledFor with timezone to schedule, and publishNow:true only when explicitly asked. Use maxPriceUsd only after a price rejection and explicit consent to the higher price. " +
      "Pass language for cards. Never retry unknown outcomes, check with a read. Do not repeat denied actions. Scheduled tasks cannot change ads or social accounts. " +
      "Older instructions naming connector_execute_action, ads_execute or social_execute mean this tool.",
    inputSchema: executeInput,
  },
  connect: {
    description: "Connect, reconnect or disconnect an account when requested. Use service for apps and platform for social or ads. " +
      "For ads specify source ads (meta, instagram, google, tiktok, linkedin, microsoft, pinterest, reddit), force for a new sign-in. " +
      "Use twitter for X and googlebusiness for Google Business Profile. Team app accounts, social and ads require a team admin (when the speaker is not an admin, tell them to ask an admin instead of calling this tool). Pass source and targetId for disconnect, or reconnectAccountId for social reconnect. " +
      "For apps use exact account label and scope for existing accounts, another for an additional account. Leave unspecified scope open for sign-in. " +
      "Pass language. Never request secrets or paste sign-in URLs. A private sign-in card is pending until the tool confirms success.",
    inputSchema: connectInput,
  },
  manage: {
    description: "List or update tool permissions for one account. For apps pass service, account and scope. For team social or ad accounts pass source and targetId. " +
      "Only on explicit request, submit changes with actionId and mode (default removes the override), or resetAll. Changes need a manager's approval, social and ads need an admin. " +
      "For apps use rename_account with renames, or share_account with sharing, account and teammates as needed. Sharing with the whole team or external channels requires explicit permission. " +
      "For a team social or ad account the provider controls the name and the whole team already has access. Use a direct chat for personal accounts. Never make a private account available to teammates without a request. Do not infer the email address of an account from its label. Pass language for the card.",
    inputSchema: manageInput,
  },
};

export function integrationTools(env = process.env, session?: OutputSession, options: { scheduled?: boolean; entries?: Record<string, unknown> } = {}) {
  const scheduled = !!options.scheduled;
  const entries = options.entries ?? {
    ...connectorTools(env, session, { scheduled, unified: true }), ...adsTools(env, session, { scheduled, unified: true }),
    ...socialTools(env, session, { scheduled, unified: true }),
  };
  if (!Object.keys(entries).length) return null;
  const manageServices = !!(entries.ads_connect || entries.social_connect) && !session?.auth.current?.attributes.webAudience;
  const d = dispatcher({ ...entries, ...(manageServices && { service_permissions: servicePermissions(env) }) });
  const aisaConfigured = Boolean(aisaApiConfigFromEnv(env));
  const { search, describe } = discovery(d, scheduled, aisaConfigured);
  const connectRoute = (raw: unknown) => connection(raw, {
    aisaConfigured, social: d.has("social_connect"), ads: d.has("ads_connect"), oomol: d.has("connector_connect"),
  });
  const output = externalOutput({ session, folder: "connectors" });
  return {
    integration_search: defineTool({ ...definitions.search, execute: search,
      toModelOutput: externalOutput({ session, folder: "connectors", inlineLimit: SEARCH_INLINE_RESULT_CHARS }) }),
    integration_describe: defineTool({ ...definitions.describe, execute: describe, toModelOutput: output }),
    integration_execute: defineTool({
      ...definitions.execute, execute: d.execute(execution), approval: d.approval(execution),
      // Keep native offload paths, metadata and per-item outcomes after a durable resume.
      toModelOutput(result, ctx) {
        const name = "operationId" in result ? ("connectionId" in result ? "ads_execute" : "social_execute")
          : "results" in result ? "connector_execute_batch" : "connector_execute_action";
        return d.project(name, result, ctx) ?? output(result, ctx);
      },
    }),
    ...(!scheduled && (manageServices || !!entries.connector_connect) && {
      integration_connect: defineTool({ ...definitions.connect, execute: d.execute(connectRoute), approval: d.approval(connectRoute), availableInSubagents: false, toModelOutput: output }),
    }),
    ...(!scheduled && (manageServices || !!entries.connector_manage_account) && {
      integration_manage: defineTool({ ...definitions.manage, execute: d.execute(management), approval: d.approval(management), availableInSubagents: false, toModelOutput: output }),
    }),
  };
}

export default defineDynamic(async ctx => {
  if (!await unifiedTurn(ctx)) return null;
  const [oomol, ads, social] = await Promise.all([connectorsForTurn(ctx, true), adsForTurn(ctx, true), socialForTurn(ctx, true)]);
  const scheduled = scheduledTurn(ctx);
  return integrationTools(process.env, ctx.session, { scheduled, entries: { ...oomol, ...ads, ...social } });
});
