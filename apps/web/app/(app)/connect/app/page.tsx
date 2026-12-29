import { connectServiceLook } from "@/lib/api/catalog-connection";

import { ConnectDoneView } from "../connect-view";

export const dynamic = "force-dynamic";

/**
 * Where a connector sign-in that the native client opened returns. The connector service adds `status` and `service` to
 * the address. They only choose which text to show: the app asks the server whether the account is connected.
 */
export default async function ConnectAppPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { status, service } = await searchParams;
  const look = typeof service === "string" ? await connectServiceLook(service) : null;
  return (
    <ConnectDoneView
      state={status === "success" && look ? "connected" : "failed"}
      service={look?.name ?? ""}
      iconUrl={look?.iconUrl ?? null}
      delivery=""
      code=""
      fromApp
    />
  );
}
