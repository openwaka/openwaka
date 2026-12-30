import { DocsPublicOriginProvider } from "@/components/ai-elements/message";
import { docsPublicOrigin } from "@/lib/docs-origin";

export const dynamic = "force-dynamic";

/** A goal is a conversation, which shows links to Docs like the main chat does. */
export default function GoalsLayout({ children }: { children: React.ReactNode }) {
  return <DocsPublicOriginProvider origin={docsPublicOrigin()} sitesDomain={process.env.WAKA_SITES_DOMAIN}>{children}</DocsPublicOriginProvider>;
}
