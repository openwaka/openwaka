import type { DynamicContext } from "eve/tools";
import { isUnifiedIntegrationsEnabled } from "../../lib/feature-flags";
import { memberScope } from "../lib/tool-support";

// Every registration and instruction in the turn must see the same choice, including on resume.
export function unifiedTurn(ctx: DynamicContext) {
  const org = memberScope(ctx.session.auth)?.orgId;
  if (!org || (!process.env.FLAGS && !process.env.WAKA_FLAG_UNIFIED_INTEGRATIONS)) return false;
  const enabled = () => isUnifiedIntegrationsEnabled(org);
  return ctx.turn?.id ? ctx.memo(["unified-integrations", org, ctx.turn.id], enabled) : enabled();
}

export function scheduledTurn({ session }: DynamicContext) {
  const attrs = session.auth.current?.attributes;
  return !!(session.schedule || attrs?.scheduledOccurrenceId || attrs?.scheduledSegmentId || attrs?.eventRunId);
}
