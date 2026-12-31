import { type tables, toolPolicyStore } from "@waka/db";

import { captureConversion } from "../../lib/analytics/server";
import { serviceAccounts } from "../../lib/api/service-tools";
import type { AisaProduct } from "../../lib/connect-link";
import type { DisconnectStatus } from "../../lib/connected-account-copy";
import { AisaApiError, aisaApiConfigFromEnv, type AisaApiConfig } from "./aisa-api";
import { disconnectAisaAccount } from "./aisa-sign-in";
import { teamAccountAccess, type TeamAccountActor } from "./team-account-access";

/**
 * What happens to an ad or social account once its sign-in is complete. AIsa makes it available to the team at once, so
 * Setall checks the person again, disconnects an account they may not add, and leaves a notice about the others for the
 * team's admins (team-account-notices.ts).
 */

/** A finished sign-in: who did it, the account it made, and the accounts the team had before. */
type Finished = {
  product: AisaProduct;
  orgId: string;
  userId: string;
  slack?: TeamAccountActor["slack"];
  sessionId: string;
  existing?: string[];
  id: string;
};
export type AccountNotice = { product: AisaProduct; orgId: string; userId: string; id: string; again: boolean };

export const ACCOUNT_NOTICE = "aisa-account-notice";
const NOTICE_MS = 24 * 60 * 60_000;
const REQUEST_MS = 20_000;

const signedInAgain = ({ existing, id }: Finished) => existing?.includes(id) ?? false;

/** Whether the account may stay. `last` accepts it when nobody could check the person, so that at least the admins hear about it. */
export async function admitAccount(config: AisaApiConfig, done: Finished, last: boolean, signal: AbortSignal): Promise<"allowed" | "refused" | "unverified"> {
  const { product, orgId, userId, slack, id } = done;
  const access = await teamAccountAccess({ organizationId: orgId, userId, slack }, "connect");
  if (access === "unverified") return last ? "allowed" : "unverified";
  // An account the team already had stays, whoever signed in to it again. The admins are told.
  if (access === "allowed" || signedInAgain(done)) return "allowed";
  try {
    await disconnectAisaAccount(config, { product, orgId, id }, signal);
  } catch (error) {
    // Another check was faster.
    if (!(error instanceof AisaApiError) || error.httpStatus !== 404) throw error;
  }
  return "refused";
}

/** The row that sendAccountNotices (team-account-notices.ts) turns into messages. One sign-in makes one. */
export function noticeRow(done: Finished): typeof tables.chatStateCache.$inferInsert {
  const { product, orgId, userId, sessionId, id } = done;
  const notice: AccountNotice = { product, orgId, userId, id, again: signedInAgain(done) };
  return { keyPrefix: ACCOUNT_NOTICE, cacheKey: [orgId, product, sessionId].join(":"), value: JSON.stringify(notice), expiresAt: new Date(Date.now() + NOTICE_MS) };
}

/** Disconnects one of the team's accounts, for the Integrations page and the notices. The ID never grants access: the role and the account are read here. */
export async function disconnectTeamAccount(actor: TeamAccountActor, product: AisaProduct, id: string, signal = AbortSignal.timeout(REQUEST_MS)): Promise<DisconnectStatus> {
  const { organizationId, userId } = actor;
  const access = await teamAccountAccess(actor, "manage");
  if (access !== "allowed") return access === "unverified" ? "failed" : "admin_required";
  const config = aisaApiConfigFromEnv();
  if (!config) return "failed";
  try {
    if (!(await serviceAccounts(organizationId, product, signal)).some(({ targetId }) => targetId === id)) return "gone";
    await disconnectAisaAccount(config, { product, orgId: organizationId, id }, signal);
  } catch (error) {
    if (!(error instanceof AisaApiError)) throw error;
    return error.httpStatus === 404 ? "gone" : error.outcome === "unknown" ? "unknown" : "failed";
  }
  await toolPolicyStore({ organizationId, source: product, targetId: id }).save(userId, "resetAll");
  captureConversion("waka_connector_disconnected", userId, undefined, { org_id: organizationId, connector: `aisa_${product}` });
  return "disconnected";
}
