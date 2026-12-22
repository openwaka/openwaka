import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { db, ensureChat, tables, updateDoc, webThreadId } from "@waka/db";
import { dropTestUsers, makeTestMember, makeTestUser, MemoryBlobStore } from "@waka/db/testing";
import { eq } from "drizzle-orm";
import type { ToolContext } from "eve/tools";
import { placeholderEmail } from "../lib/slack-member";
import { slackWorkspace } from "../lib/slack-room-fixture";
import { memberAuth, whatsappAuth } from "../lib/whatsapp-auth";
import { publishDocTool } from "./docs";

after(() => db.$client.end());

const report = { title: "Weekly report", markdown: "Summary" };

function publisher() {
  const blobs = new MemoryBlobStore();
  const tool = publishDocTool(() => blobs, "https://example.test");
  return async (ctx: unknown, input: Parameters<typeof tool.execute>[0] = report) => {
    const result = await tool.execute(input, ctx as ToolContext);
    assert.ok("docId" in result);
    return result;
  };
}

test("publish_doc flags a Slack-only requester only while the Doc is team-only", async t => {
  const { userId, orgId, makeContext } = await slackWorkspace(t);
  const ctx = makeContext("CPUBLIC");
  const email = placeholderEmail(ctx.channel.metadata.teamId, "USENDER");
  await db.update(tables.user).set({ email, emailVerified: false }).where(eq(tables.user.id, userId));
  const publish = publisher();
  const result = await publish(ctx);
  assert.equal(result.visibility, "team");
  assert.equal(result.requesterCannotOpenTeamDoc, true);

  await updateDoc({ organizationId: orgId, userId }, result.docId, { visibility: "public" });
  const shared = await publish({ ...ctx, approval: { outcome: "accepted" } },
    { docId: result.docId, expectedVersion: result.version, markdown: "Update" });
  assert.equal(shared.visibility, "public");
  assert.ok(!("requesterCannotOpenTeamDoc" in shared));
});

test("publish_doc recognizes a WhatsApp placeholder requester", async t => {
  const member = await slackWorkspace(t);
  const waUserId = `5511${randomInt(100_000_000, 1_000_000_000)}`;
  const teamNumber = "15550001111";
  Object.assign(process.env, { WHATSAPP_PHONE_NUMBER_ID: "123", WHATSAPP_DISPLAY_NUMBER: teamNumber,
    WHATSAPP_ACCESS_TOKEN: "test", WHATSAPP_APP_SECRET: "test", WHATSAPP_VERIFY_TOKEN: "test" });
  await db.update(tables.user).set({ email: `${member.userId}@whatsapp.invalid`, emailVerified: false })
    .where(eq(tables.user.id, member.userId));
  await db.insert(tables.whatsappBinding).values({ memberId: member.memberId, waUserId, boundAt: new Date(), teamNumber });
  const current = whatsappAuth(member, { waUserId });
  const publish = publisher();
  const result = await publish({ session: { auth: { current } } });
  assert.equal(result.requesterCannotOpenTeamDoc, true);
});

test("publish_doc flags an interactive external Slack sender whose Doc is published without a member userId", async t => {
  const { orgId, makeContext, room } = await slackWorkspace(t);
  process.env.FLAGS = "";
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = orgId;
  room.external = true;
  const base = makeContext("CPUBLIC");
  const teamId = base.channel.metadata.teamId;
  await db.insert(tables.slackChannelPolicy).values({
    organizationId: orgId,
    slackTeamId: teamId,
    slackChannelId: "CPUBLIC",
    allowExternalPrompt: true,
    threadReplyMode: "auto",
  });
  const current = memberAuth("waka-slack", { orgId, userId: null, memberId: null }, {
    slackTeamId: teamId,
    slackThreadId: "CPUBLIC:123.456",
    slackUserId: "UEXTERNAL",
    slackExternalSender: "true",
  });
  const publish = publisher();
  const result = await publish({ ...base, session: { ...base.session, auth: { current, initiator: current } } });
  assert.equal(result.visibility, "team");
  assert.equal(result.requesterCannotOpenTeamDoc, true);
});

test("only non-web schedules check the whole team for members without console access", async t => {
  const member = await slackWorkspace(t);
  const { orgId, memberId, userId, makeContext } = member;
  const publish = publisher();
  const slack = makeContext("CPUBLIC");
  async function scheduled(platform: "web" | "slack") {
    const threadId = platform === "web" ? webThreadId(memberId) : "CPUBLIC:123.456";
    const chat = await ensureChat({ organizationId: orgId, platform, channelId: threadId,
      chatType: platform === "web" ? "p2p" : "group", threadRootId: memberId });
    const turnId = randomUUID(), segmentId = randomUUID();
    const common = { organizationId: orgId, chatId: chat.id, turnId, parts: [] };
    await db.insert(tables.message).values([
      { ...common, id: turnId, role: "user", createdByUserId: userId },
      { ...common, id: segmentId, role: "assistant", status: "unknown" },
    ]);
    const current = memberAuth(platform === "web" ? "waka-web" : "waka-slack",
      { orgId, userId: null, memberId: null }, { threadId, scheduledSegmentId: segmentId,
        scheduledOccurrenceId: randomUUID(), scheduledVisibility: "org", scheduledRecipientMemberId: memberId,
        ...(platform === "slack" ? { slackTeamId: slack.channel.metadata.teamId } : { webThreadId: threadId }) });
    return publish({ session: { auth: { current } } });
  }

  assert.ok(!("requesterCannotOpenTeamDoc" in await scheduled("slack")));
  const peer = await makeTestUser();
  t.after(() => dropTestUsers([peer]));
  await makeTestMember(orgId, peer);
  for (const domain of ["slack.invalid", "WHATSAPP.INVALID"]) {
    await db.update(tables.user).set({ email: `${peer}@${domain}` }).where(eq(tables.user.id, peer));
    assert.equal((await scheduled("slack")).requesterCannotOpenTeamDoc, true);
  }
  assert.ok(!("requesterCannotOpenTeamDoc" in await scheduled("web")));
  const web = memberAuth("waka-web", member);
  for (const ctx of [slack, { session: { auth: { current: web } } }]) {
    const result = await publish(ctx);
    assert.equal(result.visibility, "team");
    assert.ok(!("requesterCannotOpenTeamDoc" in result));
  }
});
