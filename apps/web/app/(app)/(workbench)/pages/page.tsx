import { siteDomainConfigured } from "@/lib/api/doc-domains";
import { docDomainSettings } from "@/lib/api/doc-vercel";
import { DocsView } from "@/components/docs-view";
import { docsPublicOrigin } from "@/lib/docs-origin";

export default function Page() {
  return <DocsView customDomains={!!docDomainSettings()} siteCustomDomains={siteDomainConfigured()} publicOrigin={docsPublicOrigin()} />;
}
