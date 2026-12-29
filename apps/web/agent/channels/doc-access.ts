import { db } from "@waka/db";
import { defineChannel, GET, POST } from "eve/channels";
import { z } from "zod";

import { docRequestUserId } from "../../lib/api/doc-access";
import { readDocRequest, recordSentDocRequest } from "../../lib/api/doc-access-requests";
import type { DocRequest, DocRequestReply, Sent } from "@waka/protocol/api";
import { announceDocRequest, answerDocRequest, docRequestSchema } from "../lib/doc-access";

const headers = { "cache-control": "no-store" };
const reply = (body: object, status = 200) => Response.json(body, { status, headers });
const decisionSchema = docRequestSchema.extend({ decision: z.enum(["allow", "decline"]) });

/** The signed-in person and the JSON they sent, or the refusal. It is decided before anything about a Doc is read. */
async function signedIn<T>(request: Request, schema: z.ZodType<T>): Promise<Response | { userId: string; input: T }> {
  const userId = await docRequestUserId(request);
  if (!userId) return reply({ error: "unauthorized" }, 401);
  if (!request.headers.get("content-type")?.startsWith("application/json")) return reply({ error: "invalid_input" }, 415);
  const input = schema.safeParse(await request.json().catch(() => null)).data;
  return input === undefined ? reply({ error: "invalid_input" }, 400) : { userId, input };
}

/** The person in the Doc's own team, which need not be the one they have open. */
async function actorFor(docId: string, userId: string) {
  const doc = await db.query.doc.findFirst({ where: { id: docId }, columns: { organizationId: true } });
  return doc && { organizationId: doc.organizationId, userId };
}

/**
 * Asking to open a Doc, and the web card's answer. They run here and not in Next routes because both write to other people's
 * chats, which only the agent can do.
 */
export default defineChannel({
  routes: [
    // Everyone gets this same answer before the Doc is looked up. A different one would tell strangers which Docs exist.
    POST("/eve/v1/doc-access/request", async (request: Request, { waitUntil }) => {
      const found = await signedIn(request, docRequestSchema.pick({ docId: true }));
      if (found instanceof Response) return found;
      // Recorded before any Doc lookup so the requester's Sent list never reveals whether the Doc exists.
      await recordSentDocRequest(found.userId, found.input.docId).catch(() => undefined);
      waitUntil(announceDocRequest(found.userId, found.input.docId));
      return reply({}, 202);
    }),
    GET("/eve/v1/doc-access/decision", async (request: Request) => {
      const userId = await docRequestUserId(request);
      if (!userId) return reply({ error: "unauthorized" }, 401);
      const { searchParams } = new URL(request.url);
      const input = docRequestSchema.safeParse({ docId: searchParams.get("doc"), memberId: searchParams.get("member") }).data;
      const actor = input && await actorFor(input.docId, userId);
      const found = actor && await readDocRequest(actor, input);
      return found ? reply(found satisfies Sent<DocRequest>) : reply({ error: "not_found" }, 404);
    }),
    POST("/eve/v1/doc-access/decision", async (request: Request, { waitUntil }) => {
      const found = await signedIn(request, decisionSchema);
      if (found instanceof Response) return found;
      const { userId, input: { decision, ...input } } = found;
      const actor = await actorFor(input.docId, userId);
      const answer = actor && await answerDocRequest(actor, input, decision, "web", waitUntil);
      return reply({ state: answer?.state ?? "ended" } satisfies DocRequestReply);
    }),
  ],
});
