import { connectServiceLook } from "@/lib/api/catalog-connection";
import { isChatAppChannel } from "@/lib/connect-link";

import { ConnectDoneView } from "../connect-view";

export const dynamic = "force-dynamic";

function param(value: string | string[] | undefined, pattern: RegExp): string {
  return typeof value === "string" && pattern.test(value) ? value : "";
}

/**
 * The result page after a chat sign-in. Its parameters only choose which text to show; the logo is looked up from the
 * catalog by service id, never taken from the URL.
 */
export default async function ConnectDonePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = await searchParams;
  const svc = param(query.svc, /^[a-z0-9][a-z0-9_.-]{0,80}$/i);
  const channelIcon = isChatAppChannel(svc) ? svc : null;
  const iconUrl = svc && !channelIcon ? (await connectServiceLook(svc))?.iconUrl ?? null : null;
  return (
    <ConnectDoneView
      state={param(query.state, /^[a-z_]{1,20}$/)}
      service={param(query.service, /^[^<>\u0000-\u001f]{1,80}$/)}
      iconUrl={iconUrl}
      channelIcon={channelIcon}
      delivery={param(query.delivery, /^[a-z]{1,12}$/)}
      code={param(query.code, /^[a-z_]{1,60}$/)}
      fromApp={query.from === "app"}
    />
  );
}
