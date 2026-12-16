import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import {
  fetchMeContext,
  fetchOrgReminders,
  fetchOrgSkill,
  fetchOrgSkillFile,
  fetchOrgSkills,
  importSkill,
  orgSkillExportUrl,
  orgSkillFileUrl,
  readDiscordChannels,
  readDiscordConnection,
  saveSkillFile,
  startWhatsappLink,
  unbindOrgChannel,
  unlinkDiscordMember,
  updateDiscordChannels,
} from "./real-client";

import { MeErrorSchema, MeOrganizationSchema } from "../contracts/me";

const realFetch = globalThis.fetch;

// sendJson is private; every exported request helper goes through it.
describe("real-client sendJson", () => {
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it("returns status 0 with NETWORK_ERROR when no response arrives, instead of throwing", async () => {
    globalThis.fetch = async () => {
      throw new TypeError("Failed to fetch");
    };
    assert.deepEqual(await fetchOrgReminders("org_1"), { status: 0, body: { error: "NETWORK_ERROR" } });
    assert.deepEqual(await startWhatsappLink("org_1"), { status: 0, body: { error: "NETWORK_ERROR" } });
  });

  it("reads a body that is not a JSON object as {}", async () => {
    globalThis.fetch = async () =>
      new Response("<html><body><h1>502 Bad Gateway</h1></body></html>", { status: 502, headers: { "content-type": "text/html" } });
    assert.deepEqual(await fetchOrgReminders("org_1"), { status: 502, body: {} });
    globalThis.fetch = async () => new Response(null, { status: 204 });
    assert.deepEqual(await startWhatsappLink("org_1"), { status: 204, body: {} });
    globalThis.fetch = async () => Response.json(null);
    assert.deepEqual(await fetchOrgReminders("org_1"), { status: 200, body: {} });
  });

  it("passes a JSON object and its status through", async () => {
    globalThis.fetch = async () => Response.json({ error: "forbidden" }, { status: 403 });
    assert.deepEqual(await fetchOrgReminders("org_1"), { status: 403, body: { error: "forbidden" } });
  });

  it("reads the shared me context and preserves transport and authentication errors", async () => {
    const organization = MeOrganizationSchema.parse({ id: "team", name: "Team", role: "member", timeZone: null, logo: null });
    const body = { userId: "member", orgId: organization.id, role: organization.role, organizations: [organization], canCreateTeam: false };
    globalThis.fetch = async () => Response.json(body);
    assert.deepEqual(await fetchMeContext(), { status: 200, body });

    globalThis.fetch = async () => Response.json({ ...body, organizations: [null] });
    assert.deepEqual(await fetchMeContext(), { status: 200, body: {} });
    const denied = MeErrorSchema.parse({ error: "unauthorized" });
    globalThis.fetch = async () => Response.json(denied, { status: 401 });
    assert.deepEqual(await fetchMeContext(), { status: 401, body: denied });
    globalThis.fetch = async () => { throw new TypeError("offline"); };
    assert.deepEqual(await fetchMeContext(), { status: 0, body: { error: "NETWORK_ERROR" } });
  });

  it("reads the skills with GET requests, and addresses a skill and its files by name", async () => {
    const calls: Array<{ url: string; method: string }> = [];
    globalThis.fetch = async (input, init) => {
      calls.push({ url: String(input), method: init?.method ?? "GET" });
      return Response.json({ skills: [], storage: true });
    };
    assert.deepEqual(await fetchOrgSkills("org_1"), { status: 200, body: { skills: [], storage: true } });
    await fetchOrgSkill("org_1", "weekly-report");
    assert.deepEqual(calls, [
      { url: "/api/orgs/org_1/skills", method: "GET" },
      { url: "/api/orgs/org_1/skills/weekly-report", method: "GET" },
    ]);
    globalThis.fetch = async () => Response.json({ error: "not_found" }, { status: 404 });
    assert.deepEqual(await fetchOrgSkill("org_1", "gone"), { status: 404, body: { error: "not_found" } });

    assert.equal(orgSkillFileUrl("org_1", "weekly-report", "scripts/sum"), "/api/orgs/org_1/skills/weekly-report/file?path=scripts%2Fsum");
    assert.equal(orgSkillFileUrl("org_1", "weekly-report", "scripts/sum", true), "/api/orgs/org_1/skills/weekly-report/file?path=scripts%2Fsum&download=1");
  });

  it("saves a skill file with PUT { content, etag }, and reads a file with its etag", async () => {
    const calls: Array<{ url: string; method: string; body: unknown }> = [];
    globalThis.fetch = async (input, init) => {
      calls.push({ url: String(input), method: init?.method ?? "GET", body: init?.body });
      return Response.json({ etag: '"new"' });
    };
    assert.deepEqual(await saveSkillFile("org_1", "weekly-report", "scripts/sum", "echo\n", '"old"'), { status: 200, body: { etag: '"new"' } });
    assert.deepEqual(calls, [
      {
        url: "/api/orgs/org_1/skills/weekly-report/file?path=scripts%2Fsum",
        method: "PUT",
        body: JSON.stringify({ content: "echo\n", etag: '"old"' }),
      },
    ]);
    globalThis.fetch = async () => Response.json({ error: "conflict" }, { status: 409 });
    assert.deepEqual(await saveSkillFile("org_1", "weekly-report", "a", "x", "e"), { status: 409, body: { error: "conflict" } });

    globalThis.fetch = async () => new Response("hello", { headers: { "content-type": "text/plain; charset=utf-8", etag: '"abc"' } });
    assert.deepEqual(await fetchOrgSkillFile("org_1", "weekly-report", "a.txt"), { status: 200, text: "hello", etag: '"abc"' });
    globalThis.fetch = async () => new Response(new Uint8Array([0, 1]), { headers: { "content-type": "application/octet-stream", etag: '"bin"' } });
    assert.deepEqual(await fetchOrgSkillFile("org_1", "weekly-report", "a.bin"), { status: 200, text: null, etag: '"bin"' });
    globalThis.fetch = async () => Response.json({ error: "not_found" }, { status: 404 });
    assert.deepEqual(await fetchOrgSkillFile("org_1", "weekly-report", "gone"), { status: 404, text: null, etag: null, error: "not_found" });
    globalThis.fetch = async () => {
      throw new TypeError("Failed to fetch");
    };
    assert.deepEqual(await fetchOrgSkillFile("org_1", "weekly-report", "a"), { status: 0, text: null, etag: null, error: "NETWORK_ERROR" });
  });

  it("uploads a ZIP or a picked folder as multipart form data, with ?dryRun=1 for a check, and addresses the export by name", async () => {
    const calls: Array<{ url: string; method: string; form: FormData }> = [];
    globalThis.fetch = async (input, init) => {
      calls.push({ url: String(input), method: init?.method ?? "GET", form: init?.body as FormData });
      return Response.json({ name: "x", description: "d", files: [], skipped: [] });
    };
    const zip = new File([new Uint8Array([1, 2])], "skill.zip");
    assert.equal((await importSkill("org_1", { zip }, { dryRun: true })).status, 200);
    const picked = new File(["a"], "SKILL.md");
    Object.defineProperty(picked, "webkitRelativePath", { value: "my-skill/SKILL.md" });
    const loose = new File(["b"], "notes.txt");
    await importSkill("org_1", { files: [picked, loose] });
    assert.deepEqual(calls.map(({ url, method }) => ({ url, method })), [
      { url: "/api/orgs/org_1/skills/import?dryRun=1", method: "POST" },
      { url: "/api/orgs/org_1/skills/import", method: "POST" },
    ]);
    assert.equal((calls[0]!.form.get("zip") as File).name, "skill.zip");
    assert.deepEqual(calls[1]!.form.getAll("file").map((file) => (file as File).name), ["my-skill/SKILL.md", "notes.txt"]);
    assert.equal(orgSkillExportUrl("org_1", "weekly-report"), "/api/orgs/org_1/skills/weekly-report/export");
  });

  it("calls Discord connection, channels, policy patch, member unlink, and server disconnect endpoints", async () => {
    const calls: Array<{ url: string; method: string; body: unknown }> = [];
    globalThis.fetch = async (input, init) => {
      calls.push({ url: String(input), method: init?.method ?? "GET", body: init?.body });
      return Response.json({ ok: true });
    };

    await readDiscordConnection("org 1");
    await readDiscordChannels("org 1");
    await updateDiscordChannels("org 1", { allowExternalChannels: false });
    await unlinkDiscordMember("org 1");
    await unbindOrgChannel("org_1", "discord");

    assert.deepEqual(calls, [
      { url: "/api/orgs/org%201/channels/discord", method: "GET", body: undefined },
      { url: "/api/orgs/org%201/channels/discord/channels", method: "GET", body: undefined },
      { url: "/api/orgs/org%201/channels/discord/channels", method: "PATCH", body: JSON.stringify({ allowExternalChannels: false }) },
      { url: "/api/orgs/org%201/channels/discord/link", method: "DELETE", body: undefined },
      { url: "/api/orgs/org_1/channels/discord", method: "DELETE", body: undefined },
    ]);
  });
});
