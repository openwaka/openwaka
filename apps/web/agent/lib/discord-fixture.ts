import assert from "node:assert/strict";
import { generateKeyPairSync, randomInt, randomUUID, sign } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { db, LocalDirBlobStore, tables } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg } from "@waka/db/testing";
import type { RouteHandlerArgs } from "eve/channels";
import type { DiscordChannelState } from "eve/channels/discord";
import type { ToolContext } from "eve/tools";

import discord from "../channels/discord";
import type { MemberAuth } from "./tool-support";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/channels"));
const { ContextContainer, contextStorage } = requireEve("#context/container.js");
const { SessionKey } = requireEve("#context/keys.js");
const { emptySessionView, foldLine } = requireEve("#protocol/session-projection/fold.js");
const adapter = Reflect.get(discord, "adapter");
type Principal = NonNullable<MemberAuth["current"]>;
type Entry = { address: string; auth: Principal; state: DiscordChannelState };
type Button = { custom_id: string; label: string; style: number };
type Message = { channel: string; id: string; method: string; content?: string; file?: string;
  embeds?: { description: string }[]; components?: { components: Button[] }[] };

function snowflake() {
  return "1" + randomInt(100000000, 999999999) + randomInt(10000000, 99999999);
}

export async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "discord-test-"));
  const orgId = await makeTestOrg();
  const userId = randomUUID();
  const memberId = `m-${orgId}-${userId}`;
  const [guild, parent, thread, dm, user, guest, role, app] = Array.from({ length: 8 }, snowflake);
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  t.mock.property(process, "env", { ...process.env, EVE_DEV: "1", VERCEL: "", FLAGS: "", WAKA_FLAG_DISCORD_CHANNEL: "on",
    DISCORD_CLIENT_ID: app, DISCORD_APPLICATION_ID: app, DISCORD_CLIENT_SECRET: "fixture", DISCORD_BOT_TOKEN: "fixture",
    DISCORD_PUBLIC_KEY: publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("hex"),
    WAKA_S3_BUCKET_NAME: "", S3_BUCKET_NAME: "", WAKA_LOCAL_BLOB_DIR: directory, WAKA_BILLING: "0",
    WAKA_E2E_DISCORD_ORIGIN: "", DISCORD_DAILY_EXTERNAL_TURNS: "100" });
  t.after(async () => {
    await dropTestOrgs([orgId]);
    await dropTestUsers([userId]);
    await rm(directory, { recursive: true, force: true });
  });
  await db.insert(tables.user).values({ id: userId, name: "Member", email: userId + "@example.test", emailVerified: true });
  await makeTestMember(orgId, userId);
  await db.insert(tables.discordBinding).values({ organizationId: orgId, memberId, discordUserId: user });
  await db.insert(tables.discordConnection).values({ organizationId: orgId, guildId: guild, guildName: "Server" });
  const settings = { private: false, roles: [role], create: false, failDm: false, failSend: false, threadType: 11 };
  const calls: Message[] = [];
  const deliveries: Entry[] = [];
  const answers: Principal[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init: RequestInit = {}) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname.replace(/^\/api\/v10/, "");
    if (path === "/users/@me/channels") {
      assert.equal(JSON.parse(String(init.body)).recipient_id, user);
      return settings.failDm ? new Response(null, { status: 403 }) : Response.json({ id: dm, type: 1, recipients: [{ id: user }] });
    }
    if (path.startsWith(`/guilds/${guild}/members/`)) {
      return Response.json({ user: { id: path.split("/").at(-1) }, roles: settings.roles });
    }
    const [, , channel, action, messageId, suffix] = path.split("/");
    if (!action) return Response.json({ id: channel, guild_id: guild, name: "news", type: channel === thread ? settings.threadType : 0,
      parent_id: channel === thread ? parent : null, permission_overwrites: settings.private ? [{ id: guild, type: 0, deny: "1024" }] : [] });
    if (suffix === "threads") return settings.create ? Response.json({ id: thread }) : new Response(null, { status: 403 });
    if (action === "typing" || action === "thread-members") return new Response(null, { status: 204 });
    if (action !== "messages") throw new Error("Unexpected Discord request " + path);
    if (settings.failSend && channel !== dm) return new Response(null, { status: 403 });
    const id = messageId ?? snowflake();
    const body = init.body instanceof FormData ? { file: await (init.body.get("files[0]") as File).text() } : JSON.parse(String(init.body));
    calls.push({ ...body, channel, id, method: init.method });
    return Response.json({ id, channel_id: channel });
  });

  async function submit(gateway: boolean, payload: object, badSignature = false) {
    const pending: Promise<unknown>[] = [];
    const route = discord.routes.find(r => r.path.endsWith(gateway ? "/gateway" : "/discord"));
    assert.ok(route && route.transport !== "websocket");
    const body = JSON.stringify(payload);
    const ts = String(Math.floor(Date.now() / 1000));
    const signature = sign(null, Buffer.from(ts + body), privateKey).toString("hex");
    const request = new Request("http://localhost:3000" + route.path, { method: "POST", body,
      headers: { "x-signature-timestamp": ts, "x-signature-ed25519": badSignature ? "bad" : signature } });
    const response = await route.handler(request, {
      waitUntil: (task: Promise<unknown>) => pending.push(task),
      resolveSession: async () => undefined,
      from: (address: string) => ({
        async send(_: unknown, entry: Entry) {
          deliveries.push({ address, auth: entry.auth, state: entry.state });
          return { sessionId: "session" };
        },
        async respond(_: unknown, entry: Entry) { answers.push(entry.auth); return { sessionId: "session" }; },
      }),
    } as unknown as RouteHandlerArgs<DiscordChannelState>);
    await Promise.all(pending);
    return response;
  }

  async function message(channel = thread, sender = user, mention = true, roles: string[] = []) {
    const response = await submit(true, { t: "MESSAGE_CREATE", d: { id: snowflake(), content: "hello", channel_id: channel,
      guild_id: channel === dm ? undefined : guild, author: { id: sender, username: "Person" },
      mentions: mention ? [{ id: app }] : [], member: { roles } } });
    assert.ok(response.ok, `gateway returned ${response.status}`);
    return response.status === 202 ? deliveries.at(-1) : undefined;
  }

  async function interaction(channel: string, sender: string, button?: Button, messageId?: string, badSignature = false) {
    const actor = { id: sender, username: "Person" };
    return submit(false, {
      type: button ? 3 : 2, id: snowflake(), application_id: app, channel_id: channel, token: "fixture",
      ...(channel === dm ? { user: actor, channel: { type: 1 } } : { guild_id: guild, member: { user: actor, roles: settings.roles } }),
      data: button ? { custom_id: button.custom_id, component_type: 2 } : { name: "ask" },
      message: messageId ? { id: messageId } : undefined,
    }, badSignature);
  }

  function turn(entry = deliveries.at(-1)!) {
    const { auth: current, state } = entry;
    const session = { auth: { current, initiator: current }, id: randomUUID(), turn: { id: randomUUID() } };
    const metadata = { channelId: state.channelId, guildId: state.guildId };
    const ctx = { session, state, view: emptySessionView(), discord: {
      ...metadata, guildId: state.guildId ?? undefined,
      post: async (content: string) => calls.push({ channel: state.channelId!, content, id: snowflake(), method: "POST" }),
    } };
    const tool = { session, channel: { metadata }, abortSignal: new AbortController().signal, getSandbox: async () => ({
      run: async () => ({ exitCode: 0, stdout: "/team/workspace/test.txt", stderr: "" }),
      readFile: async () => new Blob(["file contents"]).stream(),
    }) } as unknown as ToolContext;
    const container = new ContextContainer();
    container.set(SessionKey, { sessionId: session.id, ...session });
    async function emit(type: string, data: object = {}) {
      const turnId = session.turn.id;
      const event = { type, data: { turnId, cause: { deliveryId: "delivery" }, ...data }, scope: { turnId } };
      if (type === "interaction.opened") foldLine(ctx.view, { facts: [event] }, ctx.view.position, { retention: "operational" });
      await contextStorage.run(container, () => adapter[type](event, ctx));
    }
    return { session, tool, emit, reply: (value: string) => emit("content.completed", { phase: "reply", kind: "text", value }) };
  }
  const policy = (allowedRoleIds: string[] | null = null) => db.insert(tables.discordChannelPolicy).values({
    organizationId: orgId, guildId: guild, discordChannelId: parent, allowExternalPrompt: true, allowedRoleIds,
    threadReplyMode: "auto", newPostsMode: "auto",
  });
  return { directory, orgId, userId, memberId, guild, parent, thread, dm, user, guest, role, settings, calls, deliveries, answers,
    message, interaction, turn, policy, blobs: new LocalDirBlobStore(directory) };
}
