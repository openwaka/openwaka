import { serviceMode } from "../integrations/policy";
import { scheduledTurn, unifiedTurn } from "../integrations/flag";
import { db, toolPolicyStore } from "@waka/db";
import { defineDynamic, defineTool, type DynamicContext } from "eve/tools";
import { z } from "zod";

import { isOrgAdminRole } from "../../lib/api/org-role";
import type { Locale } from "../../lib/locale";
import { AisaApiError, aisaApiConfigFromEnv, findOrgProfileId, orgProfileId } from "../lib/aisa-api";
import { aisaAuthKey, aisaSignIn, disconnectAisaAccount, finishedAisaSignIn, parseAisaSession, requestAisaSignIn } from "../lib/aisa-sign-in";
import { chatAudience, liveInternalSlackChat, turnChatAudience } from "../lib/chat-audience";
import { claimReview, reviewedApproval, reviewResponse } from "../lib/reviewed-change";
import { memberLocale } from "../lib/connector-sign-in";
import { externalOutput, SEARCH_INLINE_RESULT_CHARS, summarizeResult, type OutputSession } from "../lib/external-output";
import { socialApprovalPrompt, socialDisconnectPrompt, socialPlatformName, type CardAccount, type SocialPrice } from "../lib/social-approval-copy";
import {
  parseStoredPost,
  postPlan,
  prepareSocialCall,
  publicationMicros,
  searchSocialOperations,
  socialCallFingerprint,
  socialOperationDetail,
  type PreparedSocialCall,
  type SocialCatalog,
  type SocialOperation,
} from "../lib/social-catalog";
import { ACCOUNT_ID, listTeamAccounts, loadSocialCatalog, socialRequest, teamPost, type SocialAccount } from "../lib/social-client";
import {
  CALL_FAILED,
  isExternalSlackSender,
  memberScope,
  needsUserApproval,
  parseToolInput,
  record,
  requireMember,
  WRITE_UNKNOWN,
  type MemberAuth,
} from "../lib/tool-support";

const language = z.enum(["zh", "en", "pt-BR", "de"]).optional()
  .describe("The language the person is writing in, for the approval card or private message.");
const accountId = z.string().regex(ACCOUNT_ID).describe("An account (acc_...) from social_list_accounts.");
const executeInput = z.object({
  operationId: z.string().trim().min(1).max(120),
  pathParams: z.record(z.string(), z.union([z.string().max(500), z.number()])).optional(),
  query: z.record(z.string(), z.unknown()).optional(),
  body: z.record(z.string(), z.unknown()).optional(),
  maxPriceUsd: z.number().positive().max(100).optional()
    .describe("Only after AIsa refused a change as above the approved price and the member agreed to the price it asked for."),
  language,
}).strict();
const unifiedExecuteInput = executeInput.extend({
  askFirst: z.boolean().optional(),
}).strict();
// Reddit sign-in is turned off upstream and Snapchat is in a closed beta. Bluesky and Telegram take credentials
// instead of a hosted sign-in, and the other services AIsa Social connects are not social accounts.
const CONNECT_PLATFORMS = ["twitter", "instagram", "facebook", "threads", "linkedin", "tiktok", "youtube", "pinterest", "googlebusiness"] as const;
const connectInput = z.object({
  platform: z.enum(CONNECT_PLATFORMS).describe("twitter is X. googlebusiness is Google Business Profile."),
  reconnectAccountId: accountId.optional().describe("Sign in again to this team account, for example when it needs reconnecting. Keeps its id and history."),
  language,
}).strict();
const disconnectInput = z.object({ accountId, language }).strict();

const NOT_CONNECTED = "No social account is connected for this team yet. A team admin can connect one with social_connect.";
const DISCONNECT_DIRECT_ONLY = "A team admin disconnects social accounts in a direct chat with Waka (web chat or a direct message), not in a shared channel.";
const ADMIN_ONLY = {
  identity: "Only a team admin can choose the Page, organization or location a connected account acts as.",
  default: "Only a team admin can set the default board, subreddit or playlist of a connected account.",
};
const ADMIN_DIRECT_ONLY = {
  identity: "A team admin chooses the Page, organization or location a connected account acts as in a direct chat with Waka (web chat or a direct message), not in a shared channel.",
  default: "A team admin sets the default board, subreddit or playlist of a connected account in a direct chat with Waka (web chat or a direct message), not in a shared channel.",
};
const NOT_TEAM_ACCOUNT = "is not one of this team's social accounts. Use an accountId from social_list_accounts.";

type Team = { orgId: string; userId: string | null; memberId: string | null; profileId: string };
type ExecuteResult =
  | { ok: true; operationId: string; effect: string; httpStatus: number; hint?: string; result: unknown }
  | { ok: false; status: string; operationId: string; error: string; code?: string; httpStatus?: number; param?: string };

function accountName(account: SocialAccount) {
  return account.username ? `@${account.username.replace(/^@/, "")}` : account.displayName ?? account.id;
}

function accountView(account: SocialAccount) {
  return {
    accountId: account.id, platform: account.platform, platformName: socialPlatformName(account.platform),
    name: account.displayName ?? accountName(account), ...(account.username && { username: account.username }), status: account.status,
    ...(account.followersCount !== null && { followers: account.followersCount }), ...(account.profileUrl && { profileUrl: account.profileUrl }),
  };
}

function cardAccount(account: SocialAccount): CardAccount {
  return { id: account.id, platform: account.platform, name: accountName(account) };
}

function samePlatform(a: string, b: string) {
  const x = (value: string) => (value === "x" ? "twitter" : value);
  return x(a) === x(b);
}

/** Social accounts have no External switch like connected accounts and custom MCP servers, so Slack Connect channels get none.
 *  Not offered in Teams yet, where the approval cards for these changes are untested. */
function socialAudience(auth: MemberAuth, room: Awaited<ReturnType<typeof chatAudience>>) {
  return auth.current?.authenticator !== "waka-teams" && room.teamAllowed && !room.personalAccountsOnly && room.audience !== "external";
}

function readFailure(error: unknown): never {
  if (error instanceof AisaApiError) throw new Error(`AIsa Social: ${error.message} (${error.code}). ${CALL_FAILED}`);
  throw error;
}

export function socialTools(env: NodeJS.ProcessEnv = process.env, session?: OutputSession, options?: { scheduled?: boolean; unified?: boolean }) {
  const config = aisaApiConfigFromEnv(env);
  if (!config) return null;
  const output = externalOutput({ session, folder: "social" });
  async function member(auth: MemberAuth) {
    const scope = await requireMember(auth);
    if (!socialAudience(auth, await chatAudience(auth))) throw new Error("The team's social accounts are unavailable in this chat.");
    return scope;
  }

  /** The team with its AIsa profile, or null before an admin connects the first account. */
  async function findTeam(auth: MemberAuth, signal: AbortSignal): Promise<Team | null> {
    const scope = await member(auth);
    let profileId: string | null;
    try {
      profileId = await findOrgProfileId(config!, scope.orgId, signal);
    } catch (error) {
      readFailure(error);
    }
    return profileId ? { ...scope, profileId } : null;
  }

  async function team(auth: MemberAuth, signal: AbortSignal): Promise<Team> {
    const found = await findTeam(auth, signal);
    if (!found) throw new Error(NOT_CONNECTED);
    return found;
  }

  async function connectingTeam(auth: MemberAuth, signal: AbortSignal): Promise<Team> {
    const scope = await member(auth);
    try {
      return { ...scope, profileId: await orgProfileId(config!, scope.orgId, signal) };
    } catch (error) {
      readFailure(error);
    }
  }

  async function isTeamAdmin(scope: Pick<Team, "orgId" | "userId" | "memberId">) {
    if (!scope.userId || !scope.memberId) return false;
    const member = await db.query.member.findFirst({
      where: { id: scope.memberId, organizationId: scope.orgId, userId: scope.userId },
      columns: { role: true },
    }).then((row) => row ?? null);
    return Boolean(member && isOrgAdminRole(member.role));
  }

  /** Checked when the card opens and again before the change runs. */
  async function requireAdmin(op: SocialOperation, owner: Team, auth: MemberAuth) {
    if (!op.adminOnly) return;
    if (!await isTeamAdmin(owner)) throw new Error(ADMIN_ONLY[op.adminOnly]);
    if ((await chatAudience(auth)).audience !== "direct") throw new Error(ADMIN_DIRECT_ONLY[op.adminOnly]);
  }

  async function approvalLocale(input: Locale | undefined, auth: MemberAuth) {
    const userId = auth.current?.attributes.userId;
    return input ?? (typeof userId === "string" ? await memberLocale(userId) : "en");
  }

  async function teamAccounts(owner: Team, signal: AbortSignal) {
    try {
      return await listTeamAccounts(config!, owner.orgId, owner.profileId, signal);
    } catch (error) {
      readFailure(error);
    }
  }

  /** Never the model's word: the account is read back and must sit on this team's profile. */
  async function teamAccount(owner: Team, id: string, signal: AbortSignal) {
    const account = (await teamAccounts(owner, signal)).find((item) => item.id === id);
    if (!account) throw new Error(`The account ${id} ${NOT_TEAM_ACCOUNT}`);
    return account;
  }

  async function catalog(signal: AbortSignal) {
    try {
      return await loadSocialCatalog(config!, signal);
    } catch (error) {
      readFailure(error);
    }
  }

  function operation(found: SocialCatalog, id: string) {
    const op = found.byId.get(id);
    if (!op) throw new Error(`Unknown AIsa Social operation "${id}". Find one with social_search_operations.`);
    return op;
  }

  /** Changes come only from a member's own interactive chat; scheduled runs and Slack guests stop here. */
  function changeBlocked(auth: MemberAuth) {
    if (options?.unified && options.scheduled) return "Scheduled tasks cannot make changes.";
    const decision = needsUserApproval(auth);
    if (typeof decision === "object") return decision.reason;
    if (isExternalSlackSender(auth)) return "Social media changes can be requested only by a team member.";
    if (auth.current?.principalType !== "user") return "Social media changes need a team member's own chat.";
    return null;
  }

  const execSchema = options?.unified ? unifiedExecuteInput : executeInput;
  /**
   * Every account and post the call names is read back from the team's profile, and the call must stay on that
   * profile. Returns what the card shows and what the approval pins.
   */
  async function check(owner: Team, call: PreparedSocialCall, found: SocialCatalog, maxPriceUsd: number | undefined, signal: AbortSignal, askFirst?: boolean) {
    const all = call.accountIds.length || call.postIds.length || call.post ? await teamAccounts(owner, signal) : [];
    const byId = new Map(all.map((account) => [account.id, account]));
    const accounts = call.accountIds.map((id) => {
      const account = byId.get(id);
      if (!account) throw new Error(`The account ${id} ${NOT_TEAM_ACCOUNT}`);
      return account;
    });
    const posts = [];
    for (const id of call.postIds) {
      let post;
      try {
        post = await teamPost(config!, owner.orgId, owner.profileId, id, signal);
      } catch (error) {
        readFailure(error);
      }
      if (!post) throw new Error(`The post ${id} is not one of this team's. Find the team's posts with a read operation first.`);
      posts.push(post);
    }
    if (call.nativePostId && !accounts.length) throw new Error("A platform's own post id also needs the accountId of the team account it belongs to.");
    if (!call.profile && !accounts.length && !posts.length) {
      throw new Error("Name one of the team's accounts (accountId from social_list_accounts) or posts (pst_...).");
    }
    for (const value of Array.isArray(call.body?.platforms) ? call.body.platforms : []) {
      const target = record(value);
      const account = typeof target?.accountId === "string" ? byId.get(target.accountId) : undefined;
      if (account && typeof target?.platform === "string" && !samePlatform(target.platform, account.platform)) {
        throw new Error(`The platforms entry for ${account.id} says ${target.platform}, but that account is on ${socialPlatformName(account.platform)}.`);
      }
    }

    const stored = call.post && call.post.kind !== "create" ? posts.find((post) => post.id === call.pathParams.postId) ?? null : null;
    if (call.post && call.post.kind !== "create" && !stored) throw new Error("Pass the post's pst_ id as postId.");
    const planned = postPlan(call, stored);
    const plan = planned && {
      ...planned,
      targets: planned.targets.map((target) => ({ ...target, platform: (target.accountId && byId.get(target.accountId)?.platform) || target.platform })),
    };
    const shown = new Map(accounts.map((account) => [account.id, account]));
    for (const target of plan?.targets ?? (call.post ? [] : posts.flatMap((post) => post.targets))) {
      const account = target.accountId ? byId.get(target.accountId) : undefined;
      if (account) shown.set(account.id, account);
    }

    const removed = (plan?.removed ?? []).map((target): CardAccount => {
      const account = target.accountId ? byId.get(target.accountId) : undefined;
      return account ? cardAccount(account) : { id: target.accountId ?? "", platform: target.platform ?? "", name: target.accountId ?? "" };
    });

    const delivery = call.post?.delivery ?? (stored?.status === "scheduled" ? "schedule" : null);
    const pricing = call.operation.pricing;
    let price: SocialPrice | null = null;
    if (call.post?.kind === "delete") {
      const live = (plan?.targets ?? []).filter((target) => target.platform === "twitter" || target.platform === "x").length;
      if (live) price = { kind: "removal", micros: found.xRemovalMicros === null ? null : live * found.xRemovalMicros };
    } else if (pricing.kind === "per_post" && plan && (delivery === "publish" || delivery === "schedule")) {
      price = { kind: "per_post", micros: publicationMicros(pricing, plan.targets) };
    } else if (pricing.kind === "fixed" && pricing.micros > 0) {
      price = { kind: "fixed", micros: pricing.micros };
    }
    if (price && maxPriceUsd !== undefined) price = { ...price, micros: Math.max(price.micros ?? 0, Math.round(maxPriceUsd * 1_000_000)) };
    const maxPriceMicros = price?.micros ?? null;
    const fingerprint = socialCallFingerprint(call, {
      profileId: owner.profileId,
      accounts: [...shown.values()].map(({ id, platform, profileId, username }) => ({ id, platform, profileId, username })),
      posts, maxPriceMicros,
    });
    const rawTargets = [
      ...shown.keys(),
      ...(plan?.targets ?? []).map(t => t.accountId),
      ...removed.map(a => a.id),
      ...posts.flatMap(post => post.targets.map(t => t.accountId)),
    ];
    const incomplete = rawTargets.some(id => !id);
    const targets = rawTargets.filter((id): id is string => !!id);
    const rawMode = options?.unified ? await serviceMode(owner.orgId, "social", call.operation.operationId, targets, {
      incomplete,
      activeIds: async () => (all.length ? all : await teamAccounts(owner, signal)).map(account => account.id),
    }) : null;
    const mode = askFirst ? "ask" : rawMode;
    return { accounts: [...shown.values()], removed, plan, stored, posts, price, maxPriceMicros, mode,
      fingerprint: mode ? JSON.stringify([mode, fingerprint]) : fingerprint };
  }

  return {
    social_list_accounts: defineTool({
      description: "List this team's connected social media accounts (X, Instagram, Facebook, LinkedIn, TikTok, YouTube and more) and their accountId.",
      inputSchema: z.object({ platform: z.string().regex(/^[a-z]{1,20}$/).optional() }).strict(),
      toModelOutput: output,
      async execute(input, ctx) {
        const owner = await findTeam(ctx.session.auth, ctx.abortSignal);
        let accounts: SocialAccount[] = [];
        if (owner) {
          accounts = await teamAccounts(owner, ctx.abortSignal);
          if (input.platform) accounts = accounts.filter((account) => samePlatform(account.platform, input.platform!));
        }
        return {
          accounts: accounts.map(accountView),
          ...(!accounts.length && { hint: NOT_CONNECTED }),
        };
      },
    }),
    social_search_operations: defineTool({
      description: "Find AIsa Social operations (posts, scheduling, comments, messages, analytics, followers and more) by keyword. " +
        "Each result says whether it reads or makes a change, and its price.",
      inputSchema: z.object({
        q: z.string().trim().min(1).max(200),
        platform: z.string().regex(/^[a-z]{1,20}$/).optional(),
        effect: z.enum(["read", "change"]).optional(),
        limit: z.number().int().min(1).max(20).optional(),
      }).strict(),
      toModelOutput: externalOutput({ session, folder: "social", inlineLimit: SEARCH_INLINE_RESULT_CHARS }),
      async execute(input, ctx) {
        await member(ctx.session.auth);
        const found = await catalog(ctx.abortSignal);
        const operations = searchSocialOperations(found, input.q, { platform: input.platform, effect: input.effect, limit: input.limit ?? 10 });
        return { operations, hint: "Read an operation's inputs with social_get_operation before running it with social_execute." };
      },
    }),
    social_get_operation: defineTool({
      description: "Read one AIsa Social operation's inputs, effect, price and rules before running it with social_execute.",
      inputSchema: z.object({ operationId: z.string().trim().min(1).max(120) }).strict(),
      toModelOutput: output,
      async execute(input, ctx) {
        await member(ctx.session.auth);
        return { operation: socialOperationDetail(operation(await catalog(ctx.abortSignal), input.operationId)) };
      },
    }),
    social_execute: defineTool({
      description: "Run one AIsa Social operation for this team's social accounts. Find it with social_search_operations and read its inputs with social_get_operation first. " +
        "Name accounts by accountId from social_list_accounts and posts by their pst_ id; never pass profileId. " +
        "Reads run directly. Publishing, scheduling, drafts, edits, deletes, replies and every other change show the requesting member an approval card by themselves when needed, and scheduled tasks cannot make them. " +
        "Publish now only when the member asked to; otherwise schedule (scheduledFor with timezone) or keep a draft. " +
        "If a result says outcome_unknown, never run it again; check with a read first. If an approval was withdrawn or denied, do not ask again unless the member does. " +
        "Pass language (the language the person is writing in).",
      inputSchema: execSchema,
      toModelOutput: externalOutput<ExecuteResult>({
        session, folder: "social",
        metadata: (result) => result.ok
          ? { ok: true, operationId: result.operationId, effect: result.effect, httpStatus: result.httpStatus, ...(result.hint && { hint: result.hint }) }
          : result,
        summarize: (result) => result.ok ? summarizeResult(result.result, ".result") : {},
      }),
      // The card pins the exact request and the accounts and posts it names; only the requester's own answer marks it approved.
      approval: { ...reviewedApproval("social-execute-target", async (toolInput, { session: current, abortSignal }) => {
        const parsed = parseToolInput(execSchema, toolInput);
        const { askFirst, ...input } = parsed as z.infer<typeof unifiedExecuteInput>;
        const found = await catalog(abortSignal);
        const op = operation(found, input.operationId);
        const read = op.scope === "social:read";
        if (read && !options?.unified) return null;
        const blocked = !read && changeBlocked(current.auth);
        if (blocked) throw new Error(blocked);
        const owner = await team(current.auth, abortSignal);
        await requireAdmin(op, owner, current.auth);
        const call = prepareSocialCall(op, input, owner.profileId);
        const checked = await check(owner, call, found, input.maxPriceUsd, abortSignal, askFirst);
        if (read && checked.mode !== "ask") return null;
        if (!owner.userId || (read && options?.scheduled)) throw new Error("Social media approval needs a team member's own chat.");
        const locale = await approvalLocale(input.language, current.auth);
        // A draft that stays a draft. Deleting one, or anything that goes out or can cost money, asks.
        const saves = call.post?.kind === "create" || (call.post?.kind === "update" && checked.stored?.status === "draft");
        const draft = saves && !checked.price && call.post!.delivery !== "publish" && call.post!.delivery !== "schedule";
        return {
          ...(draft && checked.mode !== "ask" && { check: {
            action: checked.stored ? "update_social_draft" : "save_social_draft", locale, reaches: "nobody: a draft is seen only in the team",
            description: checked.stored ? "Changes a social media draft. It stays a draft: nothing is published or scheduled." : "Saves a social media post as a draft. Nothing is published or scheduled.",
            input: { accounts: checked.accounts.map((account) => `${cardAccount(account).name} (${socialPlatformName(account.platform)})`),
              ...(checked.stored && { draftNow: checked.stored.content }), ...Object.fromEntries(Object.entries(call.body ?? {}).filter(([key]) => key !== "profileId")) },
          } }),
          actor: { organizationId: owner.orgId, userId: owner.userId },
          ...(checked.mode === "auto" && !draft && !op.adminOnly && { check: {
            requireExplicitRequest: true, action: input.operationId, locale, description: op.summary,
            reaches: "Social network. This action can publish publicly or incur charges.",
            input: { ...input, accounts: checked.accounts.map(cardAccount), stored: checked.stored, price: checked.price },
          } }),
          pin: checked.fingerprint,
          prompt: socialApprovalPrompt({
            call, accounts: checked.accounts.map(cardAccount), removed: checked.removed, plan: checked.plan, postStatus: checked.stored?.status ?? null,
            posts: checked.posts.map((post) => ({ id: post.id, text: post.content })), price: checked.price, language: locale,
          }, current.auth.current?.authenticator),
        };
      }), response: reviewResponse("social-execute-target") },
      async execute(raw, ctx): Promise<ExecuteResult> {
        const parsed = parseToolInput(execSchema, raw);
        const { askFirst, ...input } = parsed as z.infer<typeof unifiedExecuteInput>;
        const found = await catalog(ctx.abortSignal);
        const op = operation(found, input.operationId);
        const change = op.scope !== "social:read";
        if (change) {
          const blocked = changeBlocked(ctx.session.auth);
          if (blocked) throw new Error(blocked);
        }
        const owner = await team(ctx.session.auth, ctx.abortSignal);
        await requireAdmin(op, owner, ctx.session.auth);
        const call = prepareSocialCall(op, input, owner.profileId);
        const checked = await check(owner, call, found, input.maxPriceUsd, ctx.abortSignal, askFirst);
        if (change || checked.mode === "ask") {
          if (!owner.userId) throw new Error("Social media changes need a team member's own chat.");
          const requireSamePlan = await claimReview("social-execute-target", { organizationId: owner.orgId, userId: owner.userId }, ctx)
            .catch(() => { throw new Error("The approval is missing, was used, or no longer matches this change. Nothing was sent. Ask the member to review it again."); });
          try {
            requireSamePlan(checked.fingerprint);
          } catch {
            throw new Error("The approval is missing, was used, or no longer matches this change. Nothing was sent. Ask the member to review it again.");
          }
        }
        const base = { operationId: op.operationId };
        try {
          const { httpStatus, body } = await socialRequest(config, {
            method: op.method, path: call.path, query: call.query, body: call.body,
            maxPriceMicros: change ? checked.maxPriceMicros : null, change, orgId: owner.orgId, signal: ctx.abortSignal,
          });
          const postId = call.post ? parseStoredPost(body)?.id ?? call.pathParams.postId : undefined;
          const read = postId ? ` Read the post (${postId}) to see each platform's outcome.` : "";
          const hint = httpStatus === 202
            ? `AIsa accepted it and finishes in the background.${read}`
            : httpStatus === 207 ? `Some platforms failed.${read} Retry the failed ones only if the member asks.` : undefined;
          return { ok: true, ...base, effect: call.effect, httpStatus, ...(hint && { hint }), result: body };
        } catch (error) {
          if (!(error instanceof AisaApiError)) throw error;
          const detail = { code: error.code, ...(error.httpStatus && { httpStatus: error.httpStatus }), ...(error.param && { param: error.param }) };
          if (error.outcome === "unknown") {
            return { ok: false, status: "outcome_unknown", ...base, ...detail, error: `${error.message} ${WRITE_UNKNOWN} Do not run it again; check the post or account with a read operation first.` };
          }
          if (!change) readFailure(error);
          if (error.code === "estimated_price_exceeds_max_price") {
            return {
              ok: false, status: "price_above_approval", ...base, ...detail,
              error: `${error.message} AIsa expects to charge more than the member approved. Nothing was sent or charged. Tell the member the price AIsa asked for; only if they agree, call again with maxPriceUsd for a new approval.`,
            };
          }
          const failed = error.httpStatus === 404 ? "not_found" : error.httpStatus === 429 || (error.httpStatus ?? 500) >= 500 ? "failed" : "rejected";
          return { ok: false, status: failed, ...base, ...detail, error: `${error.message} Nothing was changed.` };
        }
      },
    }),
    ...(!options?.scheduled ? {
      social_connect: defineTool({
        description: "Connect a social media account (X, Instagram, Facebook, Threads, LinkedIn, TikTok, YouTube, Pinterest or Google Business Profile) for the team. " +
          "Team admins only. Shows the admin a private connect button in this chat and waits until they finished. Pass language (the language the person is writing in).",
        inputSchema: connectInput,
        toModelOutput: output,
        async execute(input, ctx) {
          const auth = ctx.session.auth;
          const scope = await requireMember(auth);
          const { userId, memberId } = scope;
          if (auth.current?.principalType !== "user" || !userId || !memberId) throw new Error("Connecting a social account needs a team admin's own chat.");
          if (!await isTeamAdmin(scope)) {
            return { ok: false, status: "admin_required", error: "Only a team admin can connect the team's social accounts. Ask a team admin to do it, or offer to send one a message when slack_dm is available." };
          }
          const direct = (await chatAudience(auth)).audience === "direct";
          // An internal Slack room shows only the button. Its link opens for the admin who asked.
          if (!direct && !await liveInternalSlackChat(auth).catch(() => null)) {
            return { ok: false, status: "direct_chat_required", error: "The sign-in link is private. Ask the admin to message Waka directly (web chat or a direct message) to connect the account." };
          }
          const owner = await connectingTeam(auth, ctx.abortSignal);
          const target = {
            product: "social" as const, platform: input.platform, orgId: owner.orgId, userId, memberId,
            locale: await approvalLocale(input.language, auth), callId: ctx.callId, session: ctx.session,
          };
          const connected = async (id: string) => {
            const account = (await teamAccounts(owner, ctx.abortSignal)).find((item) => item.id === id);
            if (!account) throw new Error(`The account ${id} ${NOT_TEAM_ACCOUNT}`);
            return {
              ok: true, status: "connected", account: accountView(account),
              hint: "Name the connected account and say everyone on the team can now post with it. If it is not the one they meant, " +
                (direct ? "offer to disconnect it." : "they can ask you to disconnect it in a direct message; it cannot be done here."),
            };
          };
          const finished = await finishedAisaSignIn(ctx.getToken.bind(ctx), target);
          if (finished) return connected(finished);
          try {
            if (input.reconnectAccountId) {
              const account = (await listTeamAccounts(config, owner.orgId, owner.profileId, ctx.abortSignal)).find((item) => item.id === input.reconnectAccountId);
              if (!account) throw new Error(`The account ${input.reconnectAccountId} ${NOT_TEAM_ACCOUNT}`);
              if (!samePlatform(account.platform, input.platform)) throw new Error(`That account is on ${socialPlatformName(account.platform)}. Pass platform ${account.platform} to reconnect it.`);
            }
            const started = parseAisaSession(await requestAisaSignIn(config, { product: "social", ...owner }, input, ctx.abortSignal), owner.profileId);
            if (!started) throw new Error(`AIsa Social did not return a sign-in link. ${CALL_FAILED}`);
            const { token } = await ctx.getToken(aisaSignIn(target, started, env), { authKey: aisaAuthKey(target), displayName: socialPlatformName(input.platform) });
            return connected(token);
          } catch (error) {
            readFailure(error);
          }
        },
      }),
      social_disconnect: defineTool({
        description: "Disconnect one of the team's social accounts when a team admin explicitly asks to. Always asks the admin to confirm first. " +
          "Posts already published stay on the platform. If an earlier disconnect approval was withdrawn or denied, do not ask again unless the admin does. " +
          "Pass language (the language the person is writing in).",
        inputSchema: disconnectInput,
        approval: { ...reviewedApproval("social-disconnect-target", async (toolInput, { session: current, abortSignal }) => {
          const input = parseToolInput(disconnectInput, toolInput);
          const blocked = changeBlocked(current.auth);
          if (blocked) throw new Error(blocked);
          const owner = await team(current.auth, abortSignal);
          if (!owner.userId) throw new Error("Disconnecting a social account needs a team admin's own chat.");
          if (!await isTeamAdmin(owner)) throw new Error("Only a team admin can disconnect the team's social accounts.");
          if ((await chatAudience(current.auth)).audience !== "direct") throw new Error(DISCONNECT_DIRECT_ONLY);
          const account = await teamAccount(owner, input.accountId, abortSignal);
          const locale = await approvalLocale(input.language, current.auth);
          return {
            actor: { organizationId: owner.orgId, userId: owner.userId },
            pin: account.id,
            prompt: socialDisconnectPrompt(account.platform, accountName(account), locale, current.auth.current?.authenticator),
          };
        }), response: reviewResponse("social-disconnect-target") },
        async execute(input, ctx) {
          const blocked = changeBlocked(ctx.session.auth);
          if (blocked) throw new Error(blocked);
          if (!ctx.approval) throw new Error("Disconnecting a social account needs the admin's confirmation.");
          const owner = await team(ctx.session.auth, ctx.abortSignal);
          if (!owner.userId || !await isTeamAdmin(owner)) throw new Error("Only a team admin can disconnect the team's social accounts.");
          if ((await chatAudience(ctx.session.auth)).audience !== "direct") throw new Error(DISCONNECT_DIRECT_ONLY);
          const account = await teamAccount(owner, input.accountId, ctx.abortSignal);
          const requireSamePlan = await claimReview("social-disconnect-target", { organizationId: owner.orgId, userId: owner.userId }, ctx)
            .catch(() => { throw new Error("Disconnecting a social account needs the admin's confirmation."); });
          try {
            requireSamePlan(account.id);
          } catch {
            throw new Error("The approval is missing, was used, or no longer matches this account. Nothing was disconnected.");
          }
          try {
            await disconnectAisaAccount(config, { product: "social", orgId: owner.orgId, id: account.id }, ctx.abortSignal);
          } catch (error) {
            if (error instanceof AisaApiError && error.outcome === "unknown") {
              return { ok: false, status: "outcome_unknown", error: `${error.message} ${WRITE_UNKNOWN}` };
            }
            if (error instanceof AisaApiError) throw new Error(`AIsa Social: ${error.message} (${error.code}). Nothing was disconnected.`);
            throw error;
          }
          await toolPolicyStore({ organizationId: owner.orgId, source: "social", targetId: account.id }).save(owner.userId, "resetAll");
          return {
            ok: true, status: "disconnected", account: accountView(account),
            note: "Posts already published stay on the platform. A team admin can connect the account again with social_connect.",
          };
        },
      }),
    } : {}),
  };
}

export async function socialForTurn(ctx: DynamicContext, unified = false) {
  if (!aisaApiConfigFromEnv(process.env) || !memberScope(ctx.session.auth) || ctx.session.auth.current?.authenticator === "waka-teams") return null;
  if (!socialAudience(ctx.session.auth, await turnChatAudience(ctx))) return null;
  return socialTools(process.env, ctx.session, { unified, scheduled: unified ? scheduledTurn(ctx) : Boolean(ctx.session.auth.current?.attributes.scheduledOccurrenceId) });
}

export default defineDynamic(async ctx => await unifiedTurn(ctx) ? null : socialForTurn(ctx));
