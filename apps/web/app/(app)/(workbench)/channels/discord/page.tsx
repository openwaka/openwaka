import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { DiscordChannelsView } from "@/components/discord-channels-view";
import { resolveActiveOrganizationId } from "@/lib/auth/session-user";
import { isDiscordChannelEnabled } from "@/lib/feature-flags";

export const dynamic = "force-dynamic";

export default async function DiscordChannelsPage() {
  const orgId = await resolveActiveOrganizationId(new Request("http://localhost", { headers: await headers() }));
  const enabled = await isDiscordChannelEnabled(orgId ? { team: { id: orgId } } : undefined);
  if (!enabled) redirect("/channels");
  return <DiscordChannelsView />;
}
