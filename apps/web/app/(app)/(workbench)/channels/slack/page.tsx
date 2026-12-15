import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { SlackChannelsView } from "@/components/slack-channels-view";
import { resolveActiveOrganizationId } from "@/lib/auth/session-user";
import { isSlackExternalPermissionsEnabled } from "@/lib/feature-flags";

export const dynamic = "force-dynamic";

export default async function SlackChannelsPage() {
  const orgId = await resolveActiveOrganizationId(new Request("http://localhost", { headers: await headers() }));
  const enabled = await isSlackExternalPermissionsEnabled(orgId ? { team: { id: orgId } } : undefined);
  if (!enabled) redirect("/channels");
  return <SlackChannelsView />;
}
