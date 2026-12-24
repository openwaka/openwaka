import { isJobId } from "@waka/db";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { LiveBrowserView } from "@/components/live-browser-view";
import { resolveRequestUserId } from "@/lib/auth/session-user";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ sessionId: string }>; searchParams: Promise<{ job?: string | string[] }> };

/** The cloud browser of one running task, for the person it works for. `job` names the job whose conversation it works in. */
export default async function LiveBrowserPage({ params, searchParams }: Props) {
  const [{ sessionId }, { job }] = await Promise.all([params, searchParams]);
  const query = isJobId(job) ? `?job=${job}` : "";
  const userId = await resolveRequestUserId(new Request("http://browser.local", { headers: await headers() }));
  if (!userId) redirect(`/login?next=${encodeURIComponent(`/browser/${sessionId}${query}`)}`);
  return <LiveBrowserView sessionId={decodeURIComponent(sessionId)} chat={`/chat${query}`} />;
}
