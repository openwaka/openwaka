import type { DynamicContext } from "eve/tools";
import { isUnifiedIntegrationsEnabled } from "../../lib/feature-flags";
import { memberScope } from "../lib/tool-support";

const unifiedByMemo = new WeakMap<DynamicContext["memo"], Map<string, Promise<boolean>>>();

// Every registration and instruction in the turn must see the same choice, including on resume.
export function unifiedTurn(ctx: DynamicContext) {
  const org = memberScope(ctx.session.auth)?.orgId;
  if (!org || (!process.env.FLAGS && !process.env.WAKA_FLAG_UNIFIED_INTEGRATIONS)) return false;
  const enabled = () => isUnifiedIntegrationsEnabled(org);
  if (!ctx.turn?.id || !ctx.memo) return enabled();
  const dedupeKey = `${org}\0${ctx.turn.id}`;
  let byKey = unifiedByMemo.get(ctx.memo);
  const existing = byKey?.get(dedupeKey);
  if (existing) return existing;
  if (!byKey) {
    byKey = new Map();
    unifiedByMemo.set(ctx.memo, byKey);
  }
  const pending = ctx.memo(["unified-integrations", org, ctx.turn.id], enabled);
  byKey.set(dedupeKey, pending);
  return pending;
}

export function scheduledTurn({ session }: DynamicContext) {
  const attrs = session.auth.current?.attributes;
  return !!(session.schedule || attrs?.scheduledOccurrenceId || attrs?.scheduledSegmentId || attrs?.eventRunId);
}
