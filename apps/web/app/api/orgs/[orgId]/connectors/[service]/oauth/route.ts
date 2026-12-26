import { parseServiceId, readConnectionTarget, startCatalogOAuth } from "@/lib/api/catalog-connection";
import { connectEntry, json, requireOrgMember } from "@/lib/api/org-context";
import type { ConnectorSignIn } from "@waka/protocol/api";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ orgId: string; service: string }> };

export async function POST(request: Request, { params }: Params) {
  const { orgId, service } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const parsedService = parseServiceId(service);
  if (!parsedService) return json({ error: "invalid_input" }, 400);
  const text = await request.text();
  let parsed: unknown = {};
  if (text) {
    try {
      parsed = JSON.parse(text) as unknown;
    } catch {
      return json({ error: "invalid_json" }, 400);
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return json({ error: "invalid_json" }, 400);
  }
  const target = readConnectionTarget(parsed);
  if (!target.ok) return json({ error: "invalid_input" }, 400);
  // The native client opens the sign-in in a browser, which ends on a page with a button back to the app.
  const result = await startCatalogOAuth(ctx.actor, parsedService, target, { fromApp: connectEntry(request) === "app" });
  if (!result.ok) return json({ error: result.error }, result.status);
  const signIn = {
    authorizationUrl: result.authorizationUrl,
    connectionRequestId: result.connectionRequestId,
    connectionId: result.connectionId,
    externalName: result.externalName,
  };
  return json(signIn satisfies ConnectorSignIn);
}
