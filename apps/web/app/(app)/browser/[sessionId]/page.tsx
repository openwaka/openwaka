import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { LiveBrowserView } from "@/components/live-browser-view";
import { resolveRequestUserId } from "@/lib/auth/session-user";

export const dynamic = "force-dynamic";

/** The cloud browser of one running task, for the person it works for. */
export default async function LiveBrowserPage({ params }: { params: Promise<{ sessionId: string }> }) {
  const { sessionId } = await params;
  const userId = await resolveRequestUserId(new Request("http://browser.local", { headers: await headers() }));
  if (!userId) redirect(`/login?next=${encodeURIComponent(`/browser/${sessionId}`)}`);
  return <LiveBrowserView sessionId={decodeURIComponent(sessionId)} />;
}
