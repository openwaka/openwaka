import { isJobId } from "@waka/db";
import { headers } from "next/headers";

import { DocsPublicOriginProvider } from "@/components/ai-elements/message";
import { ChatView } from "@/components/chat-view";
import { resolveActiveOrganizationId } from "@/lib/auth/session-user";
import { connectedChatApps } from "@/lib/chat-apps";
import { docsPublicOrigin } from "@/lib/docs-origin";

export const dynamic = "force-dynamic";

/** The member's own web chat, or with `?job=` their conversation about that job. */
export default async function ChatPage({ searchParams }: { searchParams: Promise<{ job?: string | string[] }> }) {
  const { job } = await searchParams, jobId = isJobId(job) ? job : undefined;
  const orgId = await resolveActiveOrganizationId(new Request("http://localhost", { headers: await headers() }));
  return (
    <DocsPublicOriginProvider origin={docsPublicOrigin()} sitesDomain={process.env.WAKA_SITES_DOMAIN}>
      <ChatView key={jobId} chatApps={await connectedChatApps(orgId)} jobId={jobId} />
    </DocsPublicOriginProvider>
  );
}
