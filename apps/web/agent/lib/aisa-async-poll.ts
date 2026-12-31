import {
  AISA_ASYNC_MIN_POLL_INTERVAL_MS, billingEnabled, claimDueAisaAsyncJobs, expireAisaAsyncJobs, oldestOverdueAisaAsyncJobSeconds,
  pruneAisaAsyncJobs, type ClaimedAisaAsyncJob,
} from "@waka/db";

import { aisaBatchUse, type AisaBatchCall } from "./aisa-router";
import { deliverStoppedVideos } from "./aisa-video-delivery";
import { pollSocialPosts } from "./social-billing";
import { logUnreconciledAisaJob, parseAisaSettlement, reportExpiredAisaJob, settleAisaAsyncJob } from "./aisa-async-charges";

/** One `batch_use` carries at most this many calls. */
const BATCH = 20;
/**
 * All reads of one claimed batch, split reads included, share this deadline. It is shorter than the gap before a
 * claimed job can be claimed again, so two reads of one job never overlap.
 */
const BATCH_DEADLINE_MS = AISA_ASYNC_MIN_POLL_INTERVAL_MS - 15_000;
/** A run stops claiming new batches after this long; the next run picks up the rest. */
const RUN_BUDGET_MS = 40_000;
/** An overdue read older than this means the poller is not keeping up. */
const BACKLOG_ALERT_SECONDS = 15 * 60;

type BatchUse = typeof aisaBatchUse;

async function read(jobs: ClaimedAisaAsyncJob[], batchUse: BatchUse, timeoutMs: number) {
  const calls: AisaBatchCall[] = jobs.map((job, index) => ({ call_id: `j${index + 1}`, tool: job.readCall.tool, arguments: job.readCall.arguments }));
  const result = await batchUse(calls, { timeoutMs });
  return {
    status: result.status,
    answers: jobs.map((job, index) => ({ job, response: result.status === "ok" ? result.results.get(calls[index].call_id) ?? null : null })),
  };
}

/**
 * Read one claimed batch and settle the jobs that have a final cost. A response counts only when it succeeded and
 * names the very job its call read; anything else leaves the job pending for its next read. Returns the ids of the
 * jobs that were read and are still pending.
 */
async function pollBatch(jobs: ClaimedAisaAsyncJob[], batchUse: BatchUse, now: () => number) {
  const deadline = now() + BATCH_DEADLINE_MS;
  const first = await read(jobs, batchUse, BATCH_DEADLINE_MS);
  let answers = first.answers;
  // The upstream rejects a whole batch for one bad call: read each job on its own, all at once and within what is
  // left of the deadline, so one cannot block the rest. An upstream that did not answer is not asked again now.
  if (first.status === "rejected" && jobs.length > 1) {
    const left = deadline - now();
    answers = (await Promise.all(jobs.map(job => read([job], batchUse, left)))).flatMap(single => single.answers);
  }
  const pending: string[] = [];
  let settled = 0;
  for (const { job, response } of answers) {
    if (response?.successful !== true) continue;
    const settlement = parseAisaSettlement(response.settlement);
    if (!settlement || settlement.jobId !== job.jobId) continue;
    // Reading a job is free. A read that reports a cost is not charged to the team; it is reported instead.
    if (typeof response.customer_cost_micros_usd === "number" && response.customer_cost_micros_usd > 0) {
      logUnreconciledAisaJob("poll_charged", { orgId: job.organizationId, jobId: job.jobId, chargedMicros: response.customer_cost_micros_usd });
    }
    if (settlement.status === "settled" && settlement.chargedMicros !== null) {
      const outcome = await settleAisaAsyncJob({ orgId: job.organizationId, jobId: job.jobId, chargedMicros: settlement.chargedMicros, source: "background", data: response.data });
      if (outcome === "settled" || outcome === "already_closed") settled += 1;
    } else pending.push(job.jobId);
  }
  return { pending, settled };
}

/** Read every due router job in batches with the deployment's key and charge the ones that settled. */
async function pollRouterJobs(batchUse: BatchUse, now: () => number) {
  const started = now();
  let read = 0;
  let settled = 0;
  const pending: string[] = [];
  while (now() - started < RUN_BUDGET_MS) {
    const jobs = await claimDueAisaAsyncJobs(BATCH);
    if (!jobs.length) break;
    const result = await pollBatch(jobs, batchUse, now);
    read += jobs.length;
    settled += result.settled;
    pending.push(...result.pending);
    if (jobs.length < BATCH) break;
  }
  return { read, settled, pending };
}

/**
 * Settle the jobs and social posts whose turn never read them to the end, close the ones past the settlement window,
 * and drop long-closed rows.
 */
export async function pollAisaAsyncJobs(batchUse: BatchUse = aisaBatchUse, now = Date.now) {
  if (!billingEnabled()) return { read: 0, settled: 0, expired: 0 };
  // Side by side, each with its own limits, so neither kind can hold up the other.
  const [jobs, posts] = await Promise.all([pollRouterJobs(batchUse, now), pollSocialPosts()]);
  // Only jobs this run has just read can close on time, so the last read always comes before the close.
  const expired = await expireAisaAsyncJobs([...jobs.pending, ...posts.pending]);
  for (const job of expired) reportExpiredAisaJob(job);
  await pruneAisaAsyncJobs();
  await deliverStoppedVideos().catch(() => console.warn("Video delivery sweep failed"));
  const overdue = await oldestOverdueAisaAsyncJobSeconds();
  if (overdue !== null && overdue > BACKLOG_ALERT_SECONDS) {
    console.warn(JSON.stringify({ event: "waka.billing.aisa_async_backlog", oldestOverdueSeconds: overdue }));
  }
  return { read: jobs.read + posts.read, settled: jobs.settled + posts.settled, expired: expired.length };
}
