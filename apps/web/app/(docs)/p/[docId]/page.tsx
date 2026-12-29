import { siteDomainConfigured } from "@/lib/api/doc-domains";
import { docDomainSettings } from "@/lib/api/doc-vercel";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { DocReader } from "@/components/doc-reader";
import { shouldRedirectPublicDoc } from "@/lib/api/doc-access";
import { slackLoginEnabled } from "@/lib/auth/slack";
import { docReaderPath } from "@/lib/doc-path";
import { docsPublicOrigin, isDocsPublicHost } from "@/lib/docs-origin";

export default async function Page({ params, searchParams }: {
  params: Promise<{ docId: string }>;
  searchParams: Promise<{ version?: string | string[] }>;
}) {
  const { docId } = await params;
  const publicOrigin = docsPublicOrigin();
  if (publicOrigin && await shouldRedirectPublicDoc(await headers(), docId)) {
    const { version } = await searchParams;
    redirect(publicOrigin + docReaderPath(docId, typeof version === "string" ? version : null));
  }
  return <DocReader docId={docId} customDomains={!!docDomainSettings()} siteCustomDomains={siteDomainConfigured()} publicOrigin={publicOrigin} publicDocs={isDocsPublicHost(await headers())} slackSignIn={slackLoginEnabled(process.env)} />;
}
