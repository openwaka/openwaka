import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg } from "@waka/db/testing";
import type { TestContext } from "node:test";
import { db, sealChannelSecret, tables } from "@waka/db";

import { memberAuth } from "./whatsapp-auth";

export async function slackRoomFixture(t: TestContext, organizationId: string, profiles: Record<string, string>) {
  const team = "T" + randomUUID().replaceAll("-", "").toUpperCase();
  const room = { joined: true, archived: false, members: ["UBOT", "ULISTENER"], guest: false, senderGuest: false, external: false, unavailable: false as boolean | string, peer: "USENDER", name: "partners", timeZone: undefined as string | undefined };
  process.env.CHANNEL_SECRET_KEY ||= "slack-room-tests-only";
  await db.insert(tables.slackConnection).values({
    organizationId, slackTeamId: team, slackTeamName: "Workspace", appId: "AAPP", botUserId: "UBOT",
    botTokenSealed: sealChannelSecret("xoxb-test"),
  });
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname !== "slack.com") return fetch(input, init);
    const body = new URLSearchParams(String(init?.body));
    const channel = body.get("channel") ?? "";
    const sender = body.get("user") ?? "";
    switch (url.pathname.split("/").at(-1)) {
      case "chat.update": return Response.json({ ok: true, ts: "1.1", channel: "DCREATOR" });
      case "conversations.list": return Response.json({ ok: true, channels: [
        { id: "CPUBLIC", name: room.name, is_member: room.joined, is_shared: room.external, is_channel: true, is_private: false },
      ] });
      case "conversations.info":
        if (channel === "COTHERTEAM") return Response.json({ ok: false, error: "channel_not_found" });
        return Response.json(room.unavailable ? { ok: false, error: room.unavailable === true ? "missing_scope" : room.unavailable } : { ok: true, channel: {
          id: channel, name: room.name, is_member: room.joined, is_archived: room.archived, is_shared: room.external, is_channel: channel.startsWith("C"), is_private: channel === "CPRIVATE",
          is_mpim: channel.startsWith("G"), is_im: channel.startsWith("D"), user: room.peer,
        } });
      case "conversations.members": return Response.json({ ok: true, members: room.members });
      case "users.list": return Response.json({ ok: true, members: [{ id: "UBOT", team_id: team, is_bot: true }, { id: "UOTHER", team_id: team, is_restricted: false }, { id: "ULISTENER", team_id: team, is_restricted: room.guest }, { id: "USENDER", team_id: team, is_restricted: room.senderGuest }] });
      case "users.info": return Response.json({ ok: true, user: {
        id: sender, team_id: team, is_restricted: room.senderGuest, tz: room.timeZone, profile: { email: profiles[sender] },
      } });
      case "users.lookupByEmail": {
        const email = (body.get("email") ?? "").toLowerCase();
        const id = Object.keys(profiles).find((user) => profiles[user]?.toLowerCase() === email);
        return Response.json(id ? { ok: true, user: { id, team_id: team, is_restricted: false, profile: { email: profiles[id] } } } : { ok: false, error: "users_not_found" });
      }
      default: throw new Error("Unexpected Slack operation: " + url.pathname);
    }
  });
  return { team, room, attrs: (thread: string, sender = "USENDER") => ({
    slackTeamId: team, slackThreadId: thread, slackUserId: sender,
  }) };
}

export async function slackWorkspace(t: TestContext, profiles: Record<string, string> = {}) {
  const orgId = await makeTestOrg();
  const userId = randomUUID();
  const email = userId + "@example.test";
  const memberId = `m-${orgId}-${userId}`;
  const identity = { orgId, userId, memberId };
  const directory = await mkdtemp(join(tmpdir(), "slack-audience-"));
  t.after(async () => {
    await dropTestOrgs([orgId]);
    await dropTestUsers([userId]);
    await rm(directory, { recursive: true, force: true });
  });
  t.mock.property(process, "env", { ...process.env, WAKA_LOCAL_BLOB_DIR: directory, VERCEL: "",
    WAKA_S3_BUCKET_NAME: "", S3_BUCKET_NAME: "" });
  await db.insert(tables.user).values({ id: userId, name: "Member", email, emailVerified: true });
  await makeTestMember(orgId, userId);
  const { attrs, room, team } = await slackRoomFixture(t, orgId, { ...profiles, USENDER: email });
  const makeContext = (channel: string) => {
    const current = memberAuth("waka-slack", identity, { ...attrs(channel + ":123.456"), linkedUserId: "linked" });
    const turn = { id: randomUUID() };
    return { session: { id: randomUUID(), auth: { current, initiator: current }, turn }, turn, now: new Date(),
      channel: { metadata: { channelId: channel, threadTs: "123.456", teamId: team } },
      abortSignal: new AbortController().signal, memo: async (_key: unknown, read: () => unknown) => read(),
      getSandbox: async () => ({ run: async () => ({ exitCode: 0, stdout: "", stderr: "" }) }),
    };
  };
  return { ...identity, directory, makeContext, room };
}

/** Record DM targets without sending anything outside the Slack fixture. */
export function captureSlackDms(t: TestContext, canOpen = true) {
  const calls: string[][] = [];
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const operation = url.pathname.split("/").at(-1)!;
    if (url.hostname !== "slack.com" || !["conversations.open", "chat.postMessage"].includes(operation)) return fetch(input, init);
    const raw = String(init?.body);
    const body = new URLSearchParams(raw.startsWith("{") ? JSON.parse(raw) : raw);
    if (operation === "conversations.open") {
      calls.push(["open", body.get("users")!]);
      return Response.json(canOpen ? { ok: true, channel: { id: "DCREATOR" } } : { ok: false, error: "missing_scope" });
    }
    calls.push(["post", body.get("channel")!, body.get("markdown_text")!]);
    return Response.json({ ok: true, channel: "DCREATOR", ts: "1.1", message: {} });
  });
  return calls;
}
