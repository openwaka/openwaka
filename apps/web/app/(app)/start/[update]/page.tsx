import { db, isJobId } from "@waka/db";
import { randomUUID } from "node:crypto";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { listSignInServices } from "@/lib/api/catalog-connection";
import { currentMember } from "@/lib/api/org-context";
import { CONSOLE_HOME, loginHref, START_PATH } from "@/lib/auth/post-auth-destination";
import { readJob } from "@/lib/jobs";
import { INVITE_HREF, START_UPDATES, updateHref } from "@/lib/start-updates";

import { canInvite, hasSlack, PickPage } from "../pick-page";
import { ReportView } from "./report-view";

export const dynamic = "force-dynamic";

type Query = Partial<Record<"failed" | "job" | "task", string | string[]>>;

/**
 * The first report of one update. `?job=` is the conversation that Waka writes it in, so opening the page again asks for
 * nothing new. It knows the automation that sends the next ones to Slack, and `?task=` is one that sends them to web chat.
 * `?failed=<service>` is where a sign-in ends that did not connect what the update needs.
 */
export default async function UpdatePage({ params, searchParams }: { params: Promise<{ update: string }>; searchParams: Promise<Query> }) {
  const { update: id } = await params;
  const { failed, job, task } = await searchParams;
  const update = START_UPDATES.find((known) => known.id === id);
  if (!update) redirect(START_PATH);
  if (typeof failed === "string") return <PickPage update={update.id} failed={failed} />;
  const member = await currentMember(new Request("http://start.local", { headers: await headers() }));
  if (!member) redirect(loginHref(updateHref(update.id)));
  const { organizationId, userId, memberId, name } = member;
  const service = update.services.length
    ? (await listSignInServices(organizationId, member))?.find((offered) => offered.connected && update.services.includes(offered.service))
    : undefined;
  if (update.services.length && !service) redirect(START_PATH);
  if (!isJobId(job)) redirect(`${updateHref(update.id)}?job=${randomUUID().replaceAll("-", "").slice(0, 24)}`);
  const taskId = typeof task === "string" ? task : (await readJob(memberId, job))?.taskId;
  const [repeats, slack, invites] = await Promise.all([
    taskId ? db.query.reminder.findFirst({
      where: { id: taskId, organizationId, createdByUserId: userId, status: { in: ["active", "paused"] } },
      columns: { id: true, minuteOfDay: true, status: true }, with: { chat: { columns: { platform: true } } },
    }) : undefined,
    hasSlack(organizationId),
    canInvite(member),
  ]);
  return (
    <ReportView
      key={job}
      orgId={organizationId}
      update={update.id}
      service={service ?? null}
      job={job}
      slack={slack}
      personName={name}
      repeats={repeats ? { id: repeats.id, minute: repeats.minuteOfDay ?? 0, paused: repeats.status === "paused", inSlack: repeats.chat?.platform === "slack" } : null}
      ended={Boolean(taskId) && !repeats}
      onward={invites ? INVITE_HREF : CONSOLE_HOME}
    />
  );
}
