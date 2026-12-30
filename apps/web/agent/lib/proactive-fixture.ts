import { db, sealChannelSecret, tables } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "@waka/db/testing";
import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";

import { SlackApi, type Actor } from "../../evals/slack/slack-api";
import { invalidateSlackConnections, slackConnectionForTeam } from "../../lib/slack-connection";

/** A step's calls. `result` stands for a tool the gateway runs itself, such as the web search. */
type Step = { tool: string; input: Record<string, unknown>; result?: unknown }[] | Error;

export const modelEnv = { WAKA_BILLING: "0", WAKA_MODEL: "anthropic/claude-sonnet-5.5", WAKA_MODEL_BASE_URL: "", AI_GATEWAY_API_KEY: "test-only" };

/** The gateway's model endpoint, which plays back the steps and records what it was asked. */
export function scriptedModel() {
  const steps: Step[] = [];
  const prompts: { instructions: string; prompt: string; tools: string[]; gateway?: { caching?: string; sessionId?: string } }[] = [];
  async function reply(input: string | URL | Request, init?: RequestInit) {
    const body = await new Request(input, init).json() as {
      prompt: { role: string; content: unknown }[]; tools?: { name: string }[]; providerOptions?: { gateway?: { caching?: string; sessionId?: string } };
    };
    prompts.push({ instructions: JSON.stringify(body.prompt.filter(item => item.role === "system")), prompt: JSON.stringify(body.prompt), tools: (body.tools ?? []).map(item => item.name), gateway: body.providerOptions?.gateway });
    const step = steps.shift();
    if (!step || step instanceof Error) return Response.json({ error: { message: "scripted failure", type: "invalid_request_error" } }, { status: 400 });
    return Response.json({
      content: step.flatMap(({ tool, input, result }) => {
        const call = { toolCallId: randomUUID(), toolName: tool };
        return [{ type: "tool-call", ...call, input: JSON.stringify(input), ...(result !== undefined && { providerExecuted: true }) },
          ...(result !== undefined ? [{ type: "tool-result", ...call, result }] : [])];
      }),
      finishReason: { unified: "tool-calls", raw: "tool_calls" }, warnings: [],
      usage: { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } },
      providerMetadata: { gateway: { cost: "0.001" } },
    });
  }
  return { steps, prompts, reply };
}

/** Takes Waka out of every channel the routines may read. It stays in the private and external ones. */
export function leaveOpenChannels(slack: SlackApi) {
  for (const [id, room] of slack.channels) if (!room.is_private && !room.is_ext_shared) slack.channels.set(id, { ...room, is_member: false });
}

/** A team with Slack behind a local fake, and a model that plays back scripted steps. */
export async function proactiveTeam(t: TestContext) {
  const orgId = await makeTestOrg(), adminId = await makeTestUser();
  await makeTestMember(orgId, adminId);
  const blobs = await mkdtemp(join(tmpdir(), "waka-proactive-"));
  t.mock.property(process, "env", { ...process.env, WAKA_LOCAL_BLOB_DIR: blobs, VERCEL: "", WAKA_S3_BUCKET_NAME: "", S3_BUCKET_NAME: "",
    ...modelEnv, CHANNEL_SECRET_KEY: "proactive-tests-only" });
  const server = createServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const origin = "http://127.0.0.1:" + (typeof address === "object" && address ? address.port : 0);
  const slack = new SlackApi(origin);
  server.on("request", async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    await slack.handle(req, res, new URL(req.url!, origin), Buffer.concat(chunks));
  });
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.organizationId, orgId));
  await db.update(tables.user).set({ email: slack.email("bob"), emailVerified: true }).where(eq(tables.user.id, adminId));
  await db.insert(tables.slackConnection).values({
    organizationId: orgId, slackTeamId: slack.team, slackTeamName: "Paper Kite", appId: slack.app, botUserId: slack.users.bot,
    botTokenSealed: sealChannelSecret(slack.token), createdById: adminId, createdAt: new Date(Date.now() - 10 * 86_400_000),
  });
  invalidateSlackConnections();
  const model = scriptedModel(), { steps, prompts } = model;
  const decisions: { state: string; probability: number | Error }[] = [];
  const forWaka: (number | Error)[] = [];
  const gateway: { cost?: string; generationId: string } = { cost: "0.000041", generationId: "gen_filter" };
  const nativeFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname === "slack.com") return nativeFetch(origin + url.pathname + url.search, init);
    if (url.hostname !== "ai-gateway.vercel.sh") return nativeFetch(input, init);
    if (url.pathname.endsWith("/decision-model")) {
      const probability = forWaka.shift() ?? 1;
      decisions.push({ state: JSON.stringify(await new Request(input, init).json()), probability });
      if (probability instanceof Error) return Response.json({ error: { message: "scripted failure" } }, { status: 500 });
      return Response.json({
        answers: { forWaka: { type: "boolean", probability } }, usage: { inputTokens: 965, outputTokens: 56 }, providerMetadata: { gateway },
      });
    }
    return model.reply(input, init);
  });
  t.after(async () => {
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    await dropTestOrgs([orgId]);
    await dropTestUsers([adminId]);
    invalidateSlackConnections();
    await rm(blobs, { recursive: true, force: true });
  });
  const connection = (await slackConnectionForTeam(slack.team))!;
  return {
    orgId, adminId, slack, connection, steps, prompts, blobs,
    /** Scripted answers for the Slack channel filter, the calls it made and what the gateway reports for each. */
    forWaka, decisions, gateway,
    /** A message a person wrote earlier. It returns the webhook event for it too. */
    say(actor: Actor, text: string, { channel = slack.rooms.room, ageMs = 0, thread }: { channel?: string; ageMs?: number; thread?: string } = {}) {
      const message = { type: "message", channel, user: slack.users[actor], text, ts: slack.ts(ageMs), ...(thread && { thread_ts: thread }) };
      slack.messages.push(message);
      return message;
    },
    away(actor: Actor, status: Record<string, unknown> = { status_text: "On vacation", status_emoji: ":palm_tree:", status_expiration: 0 }) {
      const user = slack.profiles.get(slack.users[actor])!;
      user.profile = { ...user.profile as object, ...status };
    },
    posts: () => slack.calls.filter(call => call.op === "chat.postMessage"),
  };
}
