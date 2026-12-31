import { billingEnabled, claimDueSocialPosts, db, markedUpMicros, readAvailableCredits, rescheduleSocialPost, type ClaimedSocialPost } from "@waka/db";

import { AisaApiError, aisaApiConfigFromEnv, type AisaApiAnswer, type AisaApiConfig } from "./aisa-api";
import { logUnreconciledAisaJob, registerAisaAsyncJob, settleAisaAsyncJob } from "./aisa-async-charges";
import { waitForReceipt } from "./aisa-receipt";
import { creditBlocked } from "./product-events";
import { parseStoredPost, pinnedMedia, type PreparedSocialCall, type StoredPost } from "./social-catalog";
import { socialRequest } from "./social-client";
import { record, type MemberAuth } from "./tool-support";
import { aisaCreditHoldId, creditHoldRefusal, creditsShortMessage, recordAisaCallCharge, releaseAisaCredits, reserveAisaCredits } from "./turn-credits";

/**
 * Charges a team for AIsa Social. A call with a fixed price is charged once, for what the response says it cost. A post
 * is held at its quote when it is submitted and charged once, when AIsa has settled every platform it billed.
 */

/** All teams share one key and its rate limit, so a run reads this many posts at most, once each and side by side. */
const READS_PER_RUN = 20;
const READ_TIMEOUT_MS = 20_000;

const isPublished = (target: StoredPost["targets"][number]) => target.status === "published" || target.status === "partial";

/** When the last platform of a post is due. Anything not scheduled is due now. */
function postDueAt(post: StoredPost) {
  const times = post.status === "scheduled" ? [post, ...post.targets].flatMap((item) => (item.scheduledFor ? [Date.parse(item.scheduledFor)] : [])) : [];
  return new Date(Math.max(Date.now(), ...times.filter(Number.isFinite)));
}

/** The final cost of a post, or null while it is not known. */
function postCost(post: StoredPost): number | null {
  // A scheduled post that was cancelled or went back to a draft costs nothing, whether or not AIsa has released its charge, so its own state decides.
  if (post.status === "draft") return 0;
  if (post.status === "cancelled" && post.targets.every((target) => target.status === "cancelled" || target.status === "failed")) return 0;
  const charges = post.targets.flatMap((target) => (target.charge && !(target.status === "cancelled" && target.charge.status === "pending") ? [target.charge] : []));
  // A post that failed before AIsa billed it has no charge at all.
  if (!charges.length) return post.status === "failed" ? 0 : null;
  if (charges.some((charge) => charge.status === "pending")) return null;
  return charges.reduce((sum, charge) => sum + charge.micros, 0);
}

/** The request that asks what a draft costs once submitted. AIsa quotes only new posts, so it is sent as one. */
function submissionQuote(call: PreparedSocialCall, stored: StoredPost | null, profileId: string) {
  if (!stored) return call.body;
  const changes = Object.fromEntries(Object.entries(call.body ?? {}).filter(([key, value]) => value !== null && !["scheduledFor", "isDraft"].includes(key)));
  return {
    content: stored.content, title: stored.title, mediaItems: stored.media.map(pinnedMedia), timezone: stored.timezone,
    platforms: stored.targets.map(({ accountId, platform, customContent, customMedia, platformSpecificData }) => ({
      accountId, platform, customContent, platformSpecificData, ...(customMedia.length && { customMedia: customMedia.map(pinnedMedia) }),
    })),
    ...changes, profileId, publishNow: true,
  };
}

/**
 * Reserve before sending. Only the sender can distinguish cancellation before dispatch from a missing receipt.
 */
export async function prepareSocialCharge(input: {
  config: AisaApiConfig;
  auth: MemberAuth;
  sessionId: string;
  turnId: string;
  callId: string;
  orgId: string;
  profileId: string;
  call: PreparedSocialCall;
  /** The post the call changes, as it was just read back from the team's profile. */
  stored: (StoredPost & { id: string }) | null;
  /** The call deletes a post that is live on X, which costs money. */
  paidRemoval: boolean;
  signal: AbortSignal;
}) {
  if (!billingEnabled()) return null;
  const { config, auth, sessionId, turnId, callId, orgId, call, stored, signal } = input;
  const { post, operation } = call;
  const log = (reason: Parameters<typeof logUnreconciledAisaJob>[0], jobId: string | null, heldMicros?: number) =>
    logUnreconciledAisaJob(reason, { orgId, jobId, callId, operation: operation.operationId, heldMicros });
  const block = (reason: Parameters<typeof creditBlocked>[2], message: string): never => {
    creditBlocked(auth.current ?? null, sessionId + ":" + turnId, reason);
    throw new Error(message);
  };

  // Publishing is priced per post and never through the response of the call.
  const priced = post ? input.paidRemoval : operation.pricing.kind !== "free" && !(operation.pricing.kind === "fixed" && !operation.pricing.micros);
  if (priced) {
    const credits = await readAvailableCredits(orgId);
    if (credits.available <= BigInt(0)) {
      const price = operation.pricing.kind === "fixed" ? operation.pricing.micros : 1;
      block(credits.held > BigInt(0) ? "held_by_pending_jobs" : "exhausted", creditsShortMessage(markedUpMicros(price), credits.available, credits.held));
    }
  }

  // AIsa bills every submission: a new post, a draft, and a failed post that goes out again.
  // Editing a scheduled post is not one: AIsa keeps the charge it reserved when the post was scheduled, and so does the hold.
  const submits = (post?.delivery === "publish" || post?.delivery === "schedule") &&
    (post.kind === "create" || (post.kind === "update" && (stored?.status === "draft" || stored?.status === "failed")));
  const row = stored && await heldPost(orgId, stored.id);
  const holdId = aisaCreditHoldId(sessionId, callId);
  let heldMicros = 0;
  if (submits) {
    const { body } = await socialRequest(config, { method: "POST", path: "/apis/v1/social/posts", body: submissionQuote(call, stored, input.profileId), quote: true, orgId, signal });
    const quoted = record(body)?.estimated_cost_micros_usd;
    if (typeof quoted !== "number" || !Number.isSafeInteger(quoted) || quoted < 0) {
      throw new AisaApiError("invalid_response", "AIsa Social did not return a price for this post.", "failed");
    }
    heldMicros = quoted;
    const needed = markedUpMicros(quoted);
    if (quoted > 0) {
      const hold = await reserveAisaCredits({ orgId, holdId, micros: needed });
      if (!hold.ok) {
        const refusal = creditHoldRefusal(needed, hold);
        block(refusal.reason, refusal.message);
      }
    }
  }

  async function settlePost(answer: AisaApiAnswer | null, unknown: boolean) {
    const answered = answer && parseStoredPost(answer.body);
    if (submits) {
      if (!heldMicros) return;
      if (!answer && !unknown) return releaseAisaCredits({ orgId, holdId });
      // Without its id a new post cannot be found again. A draft can: the background read sees what became of it.
      const postId = stored?.id ?? answered?.id;
      if (!postId || (answered && answered.profileId !== input.profileId)) return log("post_outcome_unknown", postId ?? null, heldMicros);
      const notSubmitted = answered && (answered.status === "draft" || (answered.status === "failed" && !answered.targets.some((target) => target.charge)));
      if (notSubmitted) return releaseAisaCredits({ orgId, holdId });
      await registerAisaAsyncJob({
        auth, sessionId, turnId, jobId: postId, heldMicros, readCall: null, dueAt: answered ? postDueAt(answered) : new Date(),
        transfer: { holdId, remaining: BigInt(0) },
      });
      return;
    }
    if (!row || !stored || (!answer && !unknown)) return;
    const settle = (chargedMicros: number, nextPollAt?: Date | null) => settleAisaAsyncJob({ orgId, jobId: stored.id, chargedMicros, source: "chat", nextPollAt });
    if (post?.kind === "delete") {
      const published = stored.targets.filter(isPublished);
      if (!published.length && unknown) return;
      // A deleted post cannot be read again, so a platform still on its way out, or one without its charge, needs a person.
      const inFlight = stored.status === "publishing" || stored.targets.some((target) => target.status === "processing" || target.status === "uploading");
      if (inFlight || (published.length && !stored.targets.some((target) => target.charge))) log("post_charge_missing", stored.id, Number(row.heldMicros));
      await settle(published.reduce((sum, target) => sum + (target.charge?.micros ?? 0), 0));
    } else if (post?.kind === "update") {
      if (answered?.status === "draft") await settle(0, row.nextPollAt);
      else await rescheduleSocialPost({ postId: stored.id, organizationId: orgId, dueAt: answered ? postDueAt(answered) : new Date() });
    }
  }

  async function finish(answer: AisaApiAnswer | null, error?: unknown) {
    const failure = error instanceof AisaApiError ? error : null;
    // No answer, or one that does not say whether the call ran.
    const unknown = !answer && (!failure || failure.outcome === "unknown" || !failure.httpStatus || failure.httpStatus < 400 || failure.httpStatus >= 500);
    try {
      const cost = answer ? answer.costMicros : failure?.costMicros ?? null;
      if (cost && (!post || post.kind === "delete")) await recordAisaCallCharge({ auth, sessionId, turnId, callId, billedMicros: cost });
      // A delete can fail after it removed the post from X, so a refusal without a cost is not free either.
      if (cost === null && priced && (answer || unknown || post)) log("cost_missing", null);
      await settlePost(answer, unknown);
    } catch {
      log("record_failed", stored?.id ?? null, heldMicros);
    }
  }

  return async function send(request: (signal: AbortSignal) => Promise<AisaApiAnswer>) {
    if (signal.aborted) {
      if (heldMicros) await releaseAisaCredits({ orgId, holdId });
      signal.throwIfAborted();
    }
    const settle = async (requestSignal: AbortSignal) => {
      const answer = await request(requestSignal).catch(async error => {
        await finish(null, error);
        throw error;
      });
      await finish(answer);
      return answer;
    };
    return priced || heldMicros || row
      ? waitForReceipt(settle(new AbortController().signal), signal)
      : settle(signal);
  };
}

function heldPost(orgId: string, postId: string) {
  return db.query.aisaAsyncJob.findFirst({ where: { jobId: postId, organizationId: orgId, status: "pending" }, columns: { heldMicros: true, nextPollAt: true } }).then((row) => row ?? null);
}

/** Read one due post. Returns whether it was charged or released, is still open, or could not be read. */
async function pollPost(config: AisaApiConfig, { postId, organizationId, nextPollAt }: ClaimedSocialPost): Promise<"settled" | "pending" | "unread"> {
  const settle = async (chargedMicros: number, gone: boolean) => {
    const outcome = await settleAisaAsyncJob({ orgId: organizationId, jobId: postId, chargedMicros, source: "background", nextPollAt });
    if (outcome !== "settled") return "unread";
    // Cancelled or deleted outside Waka.
    if (gone) logUnreconciledAisaJob("post_gone", { orgId: organizationId, jobId: postId, chargedMicros });
    return "settled";
  };
  try {
    const { body } = await socialRequest(config, {
      method: "GET", path: `/apis/v1/social/posts/${encodeURIComponent(postId)}`, orgId: organizationId, signal: AbortSignal.timeout(READ_TIMEOUT_MS),
    });
    const post = parseStoredPost(body);
    if (post?.id !== postId) return "unread";
    const cost = postCost(post);
    if (cost !== null) return await settle(cost, post.status === "cancelled");
    const dueAt = postDueAt(post);
    if (post.status !== "scheduled" || dueAt.getTime() <= Date.now()) return "pending";
    // Moved to a later time outside Waka.
    await rescheduleSocialPost({ postId, organizationId, dueAt, nextPollAt });
    return "unread";
  } catch (error) {
    // Only this code says the post is gone; another 404 means that AIsa Social itself is off.
    if (!(error instanceof AisaApiError) || error.httpStatus !== 404 || error.code !== "not_found") return "unread";
    return settle(0, true);
  }
}

/** Read the posts that are due, for the background run. `pending` names the ones still open after this read. */
export async function pollSocialPosts() {
  const config = aisaApiConfigFromEnv();
  const posts = config ? await claimDueSocialPosts(READS_PER_RUN) : [];
  const results = await Promise.all(posts.map((post) => pollPost(config!, post)));
  return {
    read: posts.length, settled: results.filter((result) => result === "settled").length,
    pending: posts.flatMap((post, index) => (results[index] === "pending" ? [post.postId] : [])),
  };
}
