import { MAX_SCRIPT_SOURCE } from "@waka/db";
import { z } from "zod";

import { runEventScript } from "../../agent/lib/event-script";
import { captureProductEvent } from "../analytics/product-server";
import { requireOrgMember } from "./org-context";

const PREVIEW_TIMEOUT_MS = 30_000;
const input = z.object({
  scriptSource: z.string().max(MAX_SCRIPT_SOURCE).trim().min(1).refine(source => !source.includes("\0")),
  samplePayload: z.string().max(16_000).refine(sample => {
    try {
      JSON.parse(sample);
      return true;
    } catch {
      return false;
    }
  }),
}).strict();
const response = (data: unknown, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

/** Try a script on a sample event before its handler exists. Nothing is saved, sent or billed. */
export async function previewScriptRequest(request: Request, { params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const session = await requireOrgMember(request, orgId);
  if (!session.ok) return response({ error: session.error }, session.status);
  const parsed = input.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return response({ error: "invalid_request" }, 400);
  const { ok, timedOut, unavailable, exitCode, output, error } = await runEventScript({
    scriptSource: parsed.data.scriptSource, payload: parsed.data.samplePayload, allowNetwork: false, timeoutMs: PREVIEW_TIMEOUT_MS,
  });
  captureProductEvent("waka_event_script_previewed", { orgId, userId: session.actor.userId }, {
    outcome: output ? "output" : ok ? "silent" : timedOut ? "timeout" : unavailable ? "unavailable" : "error",
  });
  return response({ ok, timedOut, exitCode, output, error: error ?? null, wouldNotify: Boolean(output) });
}
