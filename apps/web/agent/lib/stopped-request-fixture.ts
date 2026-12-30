import { randomInt, randomUUID } from "node:crypto";
import type { TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { db, grantManualCredits, sealChannelSecret, tables, webThreadId } from "@waka/db";
import { makeTestMember } from "@waka/db/testing";
import { eq } from "drizzle-orm";
import type { SessionAuthContext } from "eve/context";
import { emptySessionView, foldEvents, type ReceivedEvent, type UserPart } from "eve/events";
import type { HookContext } from "eve/hooks";
import { sessions } from "eve/server";

import { clearStoppedRequests, listStoppedRequests, readStoppedRequest, stoppedRequestKey } from "../../lib/stopped-requests";
import credits from "../hooks/credits";
import { continueStoppedRequests } from "./continue-stopped-requests";
import { creditNotice } from "./credit-notice";
import { teamsWorkspace } from "./teams-room-fixture";
import { memberScope } from "./tool-support";
import { memberAuth, whatsappAuth } from "./whatsapp-auth";

type Turn = { turnId: string; cancelled: boolean };
type Said = { auth?: SessionAuthContext; reply?: true; hook?: string; from?: string };
type Fact = [type: string, data: Record<string, unknown>, scope?: { turnId: string }];

/** Conversations as Eve runs them, against the real credits hook and database. Slack, Teams and Eve itself are fakes. */
export async function stoppedRequestFixture(t: TestContext) {
  const f = await teamsWorkspace(t);
  Object.assign(process.env, { WAKA_BILLING: "1", CHANNEL_SECRET_KEY: "stopped-request-tests-only",
    WAKA_STARTER_USD: "0", WAKA_STARTER_SLACK_USD: "0", WAKA_STARTER_CHAT_APP_USD: "0", WAKA_STARTER_TEAM_USD: "0",
    WHATSAPP_PHONE_NUMBER_ID: "10000009", WHATSAPP_DISPLAY_NUMBER: "15550001111", WHATSAPP_ACCESS_TOKEN: "test", WHATSAPP_APP_SECRET: "secret",
    WHATSAPP_VERIFY_TOKEN: "test", WHATSAPP_AI_REGION_RESTRICTION: "false" });
  const phone = "5511" + randomInt(100_000_000, 1_000_000_000);
  await db.insert(tables.whatsappBinding).values({ memberId: f.memberId, waUserId: phone, boundAt: new Date(), teamNumber: "15550001111" });
  // The room fixture sealed its token before the key was set.
  await db.update(tables.slackConnection).set({ botTokenSealed: sealChannelSecret("xoxb-test") }).where(eq(tables.slackConnection.organizationId, f.orgId));
  t.after(() => clearStoppedRequests({ orgId: f.orgId }));

  const open = new Map<string, ReceivedEvent[]>();
  /** What Waka posted by itself. `answer` can stand in for Eve, for example to lose a confirmation. */
  const lines: { sessionId: string; text: string; auth: SessionAuthContext }[] = [];
  const eve = { answer: async () => {} };
  t.mock.method(sessions, "reply", async (sessionId: string, text: string, { auth }: { auth: SessionAuthContext }) => {
    lines.push({ sessionId, text, auth });
    await eve.answer();
  });
  t.mock.method(sessions, "attach", (sessionId: string) => ({ async *stream({ startIndex = 0 } = {}) {
    for (const event of open.get(sessionId) ?? []) if (event.meta.position.line >= startIndex) yield event;
  } }));

  /** Sets what the team can spend, in millionths of a US dollar. */
  async function fund(micros: number, orgId = f.orgId) {
    await db.delete(tables.creditGrant).where(eq(tables.creditGrant.organizationId, orgId));
    if (micros) await grantManualCredits(orgId, BigInt(micros));
  }

  async function colleague() {
    const userId = randomUUID();
    await db.insert(tables.user).values({ id: userId, name: "Colleague", email: userId + "@example.test", emailVerified: true });
    t.after(() => db.delete(tables.user).where(eq(tables.user.id, userId)));
    await makeTestMember(f.orgId, userId);
    return { orgId: f.orgId, userId, memberId: `m-${f.orgId}-${userId}` };
  }

  const auth = {
    web: (person = f, extra: Record<string, string> = {}) => memberAuth("waka-web", person, { webThreadId: webThreadId(person.memberId), webMessageId: "message", ...extra }),
    phone: () => whatsappAuth(f, { waUserId: phone }),
    slack: (channel = "CPUBLIC", extra: Record<string, string> = {}): SessionAuthContext => {
      const { current } = f.makeContext(channel).session.auth;
      return { ...current, attributes: { ...current.attributes, ...extra } };
    },
    teams: (scope: "personal" | "groupChat" | "channel", extra = {}): SessionAuthContext => f.context(scope, extra).session.auth.current!,
  };

  function chat(first: SessionAuthContext, parent?: object) {
    const id = "session-" + randomUUID(), facts: ReceivedEvent[] = [], cancelled: string[] = [], continued: { prompt: string; auth: SessionAuthContext; context?: string[] }[] = [];
    let line = 0, turns = 0, current = first;
    open.set(id, facts);
    const view = () => foldEvents(emptySessionView(), facts);
    const record = (...added: Fact[]) => {
      const events = added.map(([type, data, scope], index) =>
        ({ type, data, ...(scope && { scope }), meta: { position: { line, index }, at: new Date().toISOString(), endOfLine: index === added.length - 1 } }));
      line++;
      facts.push(...events);
      return events;
    };
    const put = async (...added: Fact[]) => {
      const events = record(...added);
      const ctx = {
        session: { id, auth: { current, initiator: first }, ...(parent && { parent }) }, view: view(), cancel: (reason: string) => cancelled.push(reason),
        continue: (prompt: string, options: { auth: SessionAuthContext; context?: string[] }) => (continued.push({ prompt, ...options }), { queued: true }),
      } as unknown as HookContext;
      for (const event of events) await (Reflect.get(credits.events, event.type) as ((event: object, ctx: object) => Promise<void>) | undefined)?.(event, ctx);
    };
    const delivered = (message: string | UserPart[], turnId: string, said: Said): Fact[] => {
      const deliveryId = randomUUID();
      current = said.auth ?? first;
      return [
        ["delivery.admitted", { deliveryId, source: { channel: "app", ...(said.hook && { hook: said.hook }) }, ...(said.reply && { reply: true }),
          principal: { type: "user", id: said.from ?? current.principalId } }],
        ["turn.started", { turnId, follows: null, cause: { deliveryId } }],
        ["delivery.consumed", { deliveryId, turnId, parts: typeof message === "string" ? [{ kind: "text", text: message }] : message }],
      ];
    };
    const settle = async ({ turnId }: Pick<Turn, "turnId">, outcome = "completed") => {
      await put(["turn.settled", { turnId, outcome }]);
    };
    /** Starts a turn. One that the hook cancels settles right away, as it does in Eve. */
    const start = async (message: string | UserPart[], said: Said = {}): Promise<Turn> => {
      const turnId = "turn-" + turns++, before = cancelled.length;
      const [admitted, ...rest] = delivered(message, turnId, said);
      await put(admitted!);
      await put(...rest);
      const turn = { turnId, cancelled: cancelled.length > before };
      if (turn.cancelled) await settle(turn, "cancelled");
      return turn;
    };
    return {
      id, put, start, settle, cancelled, continued, view,
      /** History from before this test, without running the hooks again. */
      earlier(count: number) {
        for (let i = 0; i < count; i++) {
          const turnId = "turn-" + turns++;
          record(...delivered("Earlier message", turnId, {}));
          record(["turn.settled", { turnId, outcome: "completed" }]);
        }
      },
      /** A whole turn. */
      async say(message: string | UserPart[], said?: Said) {
        const turn = await start(message, said);
        if (!turn.cancelled) await settle(turn);
        return turn;
      },
      /** A message that joins the turn that runs. */
      async join({ turnId }: Turn, message: string, said: Said = {}) {
        const [admitted, , consumed] = delivered(message, turnId, said);
        await put(admitted!, consumed!);
      },
      /** The turn calls the model and then finds the team without credits. */
      async runDry(turn: Turn, during: Fact[] = []) {
        const owner = { turnId: turn.turnId }, runId = randomUUID();
        await put(["model.requested", { runId, owner }], ["model.started", { runId, modelId: "model", attempt: 0 }], ...during);
        await fund(0);
        await put(["model.requested", { runId: randomUUID(), owner }]);
        turn.cancelled = true;
      },
      row: (person: { userId: string } = f) => readStoppedRequest(stoppedRequestKey(id, person.userId)),
      notice: ({ turnId }: Turn) => creditNotice({ turnId, outcome: "cancelled" }, memberScope({ current }), { view: view(), sessionId: id }),
      /** Eve runs the line that Waka posted here last. */
      async line() {
        const posted = lines.findLast(({ sessionId }) => sessionId === id)!;
        return this.say([], { auth: posted.auth, reply: true });
      },
      /** Eve starts what the hook asked for last. */
      work() {
        const { prompt, auth } = continued.pop()!;
        return start(prompt, { auth, hook: "credits" });
      },
    };
  }

  // Other test files use the same database, so both leave their teams alone.
  const count = async () => {
    const { own, others } = await listStoppedRequests(f);
    return own.length + others;
  };
  const sweep = async () => {
    // A sweep leaves requests from its own millisecond for the next one.
    await sleep(2);
    await continueStoppedRequests([f.orgId]);
  };
  return { ...f, auth, chat, colleague, fund, lines, eve, count, sweep };
}
