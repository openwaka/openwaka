import { db, grantManualCredits, hasDatabaseError, readCreditUsd, revokePlatformCredits } from "@waka/db";
import { creditsToMicros } from "../billing-model";
import { parseStrictJsonBody } from "../contracts/http";
import {
  PutPlatformGrantBodySchema, RevokePlatformGrantBodySchema,
  type GetPlatformGrantResponse, type PlatformCreditGrant, type PutPlatformGrantBody, type PutPlatformGrantResponse,
  type RevokePlatformGrantBody, type RevokePlatformGrantResponse,
} from "../contracts/platform";
import { issueTeamTrial, TRIAL_PREFIX } from "../billing/team-trial";
import { captureProductEvent } from "../analytics/product-server";
import { wholeCredits } from "../credits";
import { platformJson, platformRequest } from "./platform-auth";

const GRANT_ID = /^[a-z0-9_-]{20,64}$/;
const MAX_GRANT_MICROS = BigInt("9223372036854775807");

export function serializeGrant(grant: Awaited<ReturnType<typeof grantManualCredits>>, creditUsd: string, now = Date.now()): PlatformCreditGrant {
  const expiresAt = grant.expiresAt;
  let status: PlatformCreditGrant["status"] = "active";
  if (grant.remainingMicros === BigInt(0)) status = "spent";
  else if (expiresAt && expiresAt.getTime() <= now) status = "expired";
  return {
    id: grant.id,
    organizationId: grant.organizationId,
    source: grant.source,
    credits: wholeCredits(grant.amountMicros, creditUsd),
    amountMicros: grant.amountMicros.toString(),
    remainingMicros: grant.remainingMicros.toString(),
    remainingCredits: wholeCredits(grant.remainingMicros, creditUsd),
    expiresAt: expiresAt?.toISOString() ?? null,
    createdAt: grant.createdAt.toISOString(),
    status,
  };
}

export async function getPlatformGrant(grantId: string): Promise<Response> {
  const grant = await db.query.creditGrant.findFirst({ where: { id: grantId, source: { in: ["manual", "early_access"] } } }).then((row) => row ?? null);
  if (!grant) return platformJson({ error: "grant_not_found" }, 404);
  return platformJson<GetPlatformGrantResponse>({ grant: serializeGrant(grant, readCreditUsd()) });
}

export async function putPlatformGrant(request: Request, grantId: string): Promise<Response> {
  let organizationId: string | null = null;
  const response = await platformRequest(request, async () => {
    if (!GRANT_ID.test(grantId)) return platformJson({ error: "invalid_grant_id" }, 400);
    const body = await parseStrictJsonBody<PutPlatformGrantBody>(request, PutPlatformGrantBodySchema);
    if (!body.success) return platformJson({ error: "invalid_request" }, 400);
    organizationId = body.data.organizationId;
    const { credits } = body.data;
    const expiresAt = body.data.expiresAt === null ? null : new Date(body.data.expiresAt);
    const creditUsd = readCreditUsd();
    const amountMicros = BigInt(creditsToMicros(credits, creditUsd));
    if (amountMicros <= BigInt(0) || amountMicros > MAX_GRANT_MICROS) {
      return platformJson({ error: "invalid_request", message: "The credit amount is outside the supported micro-USD range." }, 400);
    }

    let grant;
    try {
      if (grantId.startsWith(TRIAL_PREFIX)) {
        const result = await issueTeamTrial(organizationId, grantId, amountMicros, credits, expiresAt, creditUsd);
        if (result.error) return platformJson({ error: result.error }, result.error === "invalid_request" ? 400 : 409);
        if (result.created) captureProductEvent("waka_trial_state_changed", {
          orgId: organizationId, source: "system", key: grantId + ":active", at: result.grant.createdAt,
        }, { to_state: "active" });
        return platformJson<PutPlatformGrantResponse>({
          grant: serializeGrant(result.grant, creditUsd), created: result.created,
        }, result.created ? 201 : 200);
      }
      grant = await grantManualCredits(organizationId, amountMicros, expiresAt, grantId);
    } catch (error) {
      if (hasDatabaseError(error, "23503")) return platformJson({ error: "organization_not_found" }, 404);
      if (!hasDatabaseError(error, "23505", "credit_grant_pkey")) throw error;

      // The primary key arbitrates concurrent writes. Read the winning row after the insert fails.
      const existing = await db.query.creditGrant.findFirst({ where: { id: grantId } }).then((row) => row ?? null);
      if (existing?.organizationId !== organizationId
        && !await db.query.organization.findFirst({ where: { id: organizationId }, columns: { id: true } }).then((row) => row ?? null)) {
        return platformJson({ error: "organization_not_found" }, 404);
      }
      if (existing?.source === "manual" && existing.organizationId === organizationId
        && existing.amountMicros === amountMicros && existing.expiresAt?.getTime() === expiresAt?.getTime()) {
        return platformJson<PutPlatformGrantResponse>({ grant: serializeGrant(existing, creditUsd), created: false }, 200);
      }
      return platformJson({ error: "grant_conflict" }, 409);
    }
    return platformJson<PutPlatformGrantResponse>({ grant: serializeGrant(grant, creditUsd), created: true }, 201);
  });
  const { status } = response;
  console.info(JSON.stringify({
    event: "platform.credit_grant.put", grantId, organizationId, status,
    created: status === 201, conflict: status === 409, actor: request.headers.get("x-waka-admin-actor"),
  }));
  return response;
}

export async function revokePlatformGrant(request: Request, grantId: string): Promise<Response> {
  let organizationId: string | null = null;
  let revoked = false;
  const response = await platformRequest(request, async () => {
    const body = await parseStrictJsonBody<RevokePlatformGrantBody>(request, RevokePlatformGrantBodySchema);
    if (!body.success) return platformJson({ error: "invalid_request" }, 400);

    const creditUsd = readCreditUsd();
    const updated = await revokePlatformCredits(grantId);
    const grant = updated ?? await db.query.creditGrant.findFirst({ where: { id: grantId } }).then((row) => row ?? null);
    if (!grant) return platformJson({ error: "grant_not_found" }, 404);
    organizationId = grant.organizationId;
    if (grant.source !== "manual" && grant.source !== "top_up" && grant.source !== "auto_top_up" && grant.source !== "early_access") {
      return platformJson({ error: "grant_not_revocable" }, 409);
    }

    revoked = updated !== undefined;
    if (updated?.source === "manual" && grantId.startsWith(TRIAL_PREFIX)) {
      captureProductEvent("waka_trial_state_changed", {
        orgId: organizationId, source: "system", key: grantId + ":revoked", at: updated.expiresAt ?? undefined,
      }, { to_state: "revoked" });
    }
    const revokedMicros = updated?.revokedMicros ?? BigInt(0);
    return platformJson<RevokePlatformGrantResponse>({
      grant: serializeGrant(grant, creditUsd, updated?.expiresAt?.getTime()),
      revoked,
      revokedMicros: revokedMicros.toString(),
      revokedCredits: wholeCredits(revokedMicros, creditUsd),
    });
  });
  console.info(JSON.stringify({
    event: "platform.credit_grant.revoke", grantId, organizationId, status: response.status,
    revoked, actor: request.headers.get("x-waka-admin-actor"),
  }));
  return response;
}
