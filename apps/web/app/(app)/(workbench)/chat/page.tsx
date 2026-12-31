import { headers } from "next/headers";

import { DocsPublicOriginProvider } from "@/components/ai-elements/message";
import { ChatHost } from "@/components/chat-host";
import { resolveActiveOrganizationId } from "@/lib/auth/session-user";
import { connectedChatApps } from "@/lib/chat-apps";
import { docsPublicOrigin } from "@/lib/docs-origin";

export const dynamic = "force-dynamic";

/** The member's own web chat, or with `?job=` one of their other conversations and with `?new` one still to begin. The page reads the address in the browser. */
export default async function ChatPage() {
  const orgId = await resolveActiveOrganizationId(new Request("http://localhost", { headers: await headers() }));
  return (
    <DocsPublicOriginProvider origin={docsPublicOrigin()} sitesDomain={process.env.WAKA_SITES_DOMAIN}>
      <ChatHost chatApps={await connectedChatApps(orgId)} />
    </DocsPublicOriginProvider>
  );
}
