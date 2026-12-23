import { db, enqueueEvent } from "@waka/db";
import type { RouteHandlerArgs } from "eve/channels";
import { z } from "zod";
import { dispatchEvents } from "./event-dispatch";
import { authenticatedPayload } from "./event-payload";

const id = z.string().min(1).max(512).refine(value => !value.includes("\0"));
const envelope = z.object({
  id, createdAt: z.number().int(),
  data: z.object({ subscriptionId: id, triggerId: id, service: id, connectedAccountId: id, externalUserId: id, payload: z.unknown() }),
});

export async function receiveAppEvent(request: Request, { to, waitUntil }: Pick<RouteHandlerArgs, "to" | "waitUntil">) {
  const secret = process.env.OOMOL_WEBHOOK_SECRET?.trim();
  if (!secret) return new Response(null, { status: 404 });
  const body = await authenticatedPayload(request, "oomol", secret);
  if (body instanceof Response) return body;
  let event;
  try {
    event = JSON.parse(body);
  } catch {
    return new Response(null, { status: 400 });
  }
  const ignored = new Response(null, { status: 204 });
  if (event?.type !== "trigger.message") return ignored;
  const parsed = envelope.safeParse(event);
  if (!parsed.success) return new Response(null, { status: 400 });
  const { id, createdAt, data } = parsed.data;
  const { payload, ...identity } = data;
  const source = await db.query.eventSource.findFirst({
    where: { kind: "app", appSubscriptionId: data.subscriptionId }, columns: { id: true, organizationId: true },
  });
  if (!source) return ignored;
  const input = JSON.stringify({ service: data.service, triggerId: data.triggerId, createdAt, payload });
  const { runs, status } = await enqueueEvent(source.organizationId, source.id, Buffer.byteLength(input), undefined, { ...identity, id });
  if (status === 429) return new Response(null, { status, headers: { "Retry-After": "60" } });
  if (!runs.length) return ignored;
  waitUntil(dispatchEvents(to, runs, input).catch(() => console.warn("App event dispatch unavailable")));
  return new Response(null, { status: 202 });
}
