import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, get } from "node:http";
import { after, test } from "node:test";

import { db, grantManualCredits, ObjectFileSystem, readCreditBalance, recordAisaAsyncJob, requireRow, tables } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser, MemoryBlobStore } from "@waka/db/testing";
import { eq } from "drizzle-orm";

import { requireWhatsappFileThread, resolveChatFile, sandboxFilePath, saveWhatsappAttachment, CHAT_FILE_LIMIT, SLACK_FILE_LIMIT, workspaceUpload } from "./whatsapp-files";
import { whatsappAuth } from "./whatsapp-auth";
import { SCRATCH_WORKSPACE } from "./workspace";

after(() => db.$client.end());

const identity = { orgId: "org", userId: "user", memberId: "member" };
const attachment = "/workspace/.eve/attachments/hash/report.txt";

function sandboxFile(data: Uint8Array) {
  return { readFile: async () => new Response(Buffer.from(data)).body };
}

test("copies the staged attachment into the member's inbox and sends it through the Graph adapter", async (t) => {
  const { createWhatsAppAdapter } = await import("@chat-adapter/whatsapp");
  const blobs = new MemoryBlobStore();
  const bytes = Buffer.from("A private report.");
  const requests: { path: string | undefined; body: Buffer; contentType?: string }[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    requests.push({ path: req.url, body, contentType: req.headers["content-type"] });
    assert.equal(req.headers.authorization, "Bearer fake-token");
    if (req.url?.endsWith("/INBOUND")) return res.end(JSON.stringify({ url: "https://cdn.fbsbx.com/file" }));
    if (req.url === "/file") return res.end(bytes);
    if (req.url?.endsWith("/media")) return res.end(JSON.stringify({ id: "UPLOADED" }));
    if (req.url?.endsWith("/messages")) return res.end(JSON.stringify({ messages: [{ id: "OUTBOUND" }] }));
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const graph = "http://127.0.0.1:" + address.port;
  const adapter = createWhatsAppAdapter({
    accessToken: "fake-token", appSecret: "fake-secret", verifyToken: "fake-verify",
    phoneNumberId: "1000000", apiUrl: graph,
  });

  const downloaded = await adapter.downloadMedia("INBOUND", (url, signal, headers) => new Promise((resolve, reject) => {
    assert.equal(url.href, "https://cdn.fbsbx.com/file");
    get(graph + url.pathname, { signal, headers }, resolve).on("error", reject);
  }));
  const sandbox = sandboxFile(downloaded);
  const saved = await saveWhatsappAttachment({ sandbox, path: attachment, identity, authorize: async () => {}, blobs, mediaType: "text/plain" });
  const scope = { kind: "user", organizationId: identity.orgId, userId: identity.userId } as const;
  const mine = new ObjectFileSystem({ scope, blobs });
  assert.deepEqual(Buffer.from(await mine.readFileBuffer("/workspace/" + saved.savedAs)), bytes);
  const anotherMember = new ObjectFileSystem({ scope: { ...scope, userId: "another" }, blobs });
  assert.equal(await anotherMember.exists("/workspace/" + saved.savedAs), false);

  const upload = await workspaceUpload(sandbox, attachment);
  await adapter.postMessage("whatsapp:1000000:5511900012345", { markdown: "", files: [upload] });
  assert.deepEqual(upload.data, bytes);
  assert.match(requests[2]!.body.toString(), /A private report\./);
  assert.match(requests[2]!.body.toString(), /Content-Type: text\/plain/i);
  const sent = JSON.parse(requests[3]!.body.toString());
  assert.equal(sent.to, "5511900012345");
  assert.deepEqual(sent.document, { id: "UPLOADED", filename: "report.txt" });

  const zip = Buffer.from([0x50, 0x4b, 3, 4]);
  const binary = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0]);
  for (const [extension, content, expectedType] of [
    ["XLSX", zip, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
    ["docx", zip, "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
    ["pptx", zip, "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
    ["zip", zip, "application/zip"], ["xls", binary, "application/vnd.ms-excel"],
    ["doc", binary, "application/msword"], ["ppt", binary, "application/vnd.ms-powerpoint"],
    ["pdf", Buffer.from("%PDF-"), "application/pdf"],
  ] as const) {
    const filename = "report." + extension;
    const file = await workspaceUpload(sandboxFile(content), filename);
    await adapter.postMessage("whatsapp:1000000:5511900012345", { markdown: "", files: [file] });
    const request = requests.at(-2)!;
    assert.ok(request.path?.endsWith("/media"));
    const form = await new Response(new Uint8Array(request.body), {
      headers: { "Content-Type": request.contentType! },
    }).formData();
    const media = form.get("file");
    assert.ok(media instanceof File);
    assert.equal(media.type, expectedType);
    assert.equal(media.name, filename);
  }
});

test("WhatsApp file sends require the bound interactive thread", () => {
  const current = { authenticator: "waka-whatsapp", attributes: { waUserId: "5511900012345" } };
  assert.throws(() => requireWhatsappFileThread(current, "another-thread"), /active WhatsApp chat/);
  assert.throws(() => requireWhatsappFileThread({ ...current, attributes: { scheduledOccurrenceId: "scheduled" } }, "thread"), /active WhatsApp chat/);
});

test("file delivery verifies the path returned by the sandbox", async () => {
  const result = (stdout: string) => ({ run: async () => ({ exitCode: 0, stdout, stderr: "" }) });
  assert.equal(await resolveChatFile(result("/workspace/report.pdf\n"), "report.pdf", "/workspace"), "/workspace/report.pdf");
  await assert.rejects(resolveChatFile(result("/tmp/report.pdf\n"), "report.pdf", "/workspace"), /session workspace/);
});

test("file recovery names the active root and a relative destination without disclosing the requested path", async () => {
  const missing = { run: async () => ({ exitCode: 1, stdout: "", stderr: "" }) };
  for (const root of ["/workspace", "/member/workspace", "/team/workspace", SCRATCH_WORKSPACE]) {
    for (const path of ["/tmp/private.pdf", "~/private.pdf", "$HOME/private.pdf", "../../../private.pdf"]) {
      await assert.rejects(resolveChatFile(missing, path, root), (error: Error) => {
        assert.ok(error.message.includes(root));
        assert.match(error.message, /outputs\//);
        assert.doesNotMatch(error.message, /private\.pdf/);
        return true;
      });
    }
  }
});

test("scratch delivery checks both the requested path and the resolved file against the same root", async () => {
  const file = SCRATCH_WORKSPACE + "/outputs/report.pdf";
  const result = (path: string) => ({ run: async () => ({ exitCode: 0, stdout: path + "\n", stderr: "" }) });
  assert.equal(sandboxFilePath("outputs/report.pdf", SCRATCH_WORKSPACE), file);
  assert.equal(await resolveChatFile(result(file), "link.pdf", SCRATCH_WORKSPACE), file);
  for (const path of [SCRATCH_WORKSPACE, SCRATCH_WORKSPACE + "-other/a", "../../team/a", "/member/a",
    "/team/a", "/linked-member/a", "/workspace/a", "/etc/passwd", "bad\0name"]) {
    assert.throws(() => sandboxFilePath(path, SCRATCH_WORKSPACE), /session workspace/);
    await assert.rejects(resolveChatFile(result(path), "link.pdf", SCRATCH_WORKSPACE), /session workspace/);
  }
  // A goal with colleagues works in scratch too, and can also use attachments and the team's files.
  for (const path of ["/team/a", "/workspace/a"]) assert.equal(await resolveChatFile(result(path), path, SCRATCH_WORKSPACE, undefined, true), path);
  for (const path of ["/member/a", "/linked-member/a", "/etc/passwd"]) assert.throws(() => sandboxFilePath(path, SCRATCH_WORKSPACE, true), /session workspace/);
  // Files made before the goal went back to its owner alone stay deliverable.
  for (const directory of ["/workspace", "/member/workspace"]) {
    assert.equal(sandboxFilePath(file, directory), file);
    for (const path of ["/tmp/report.pdf", SCRATCH_WORKSPACE + "-other/a"]) assert.throws(() => sandboxFilePath(path, directory), /session workspace/);
  }
  assert.throws(() => sandboxFilePath(file, "/team/workspace"), /session workspace/);
});

test("a direct chat can send from the same folders with and without mounted storage", async () => {
  for (const directory of ["/workspace", "/member/workspace"]) {
    for (const path of ["/workspace/a", "/team/workspace/outputs/a", "/member/workspace/outputs/a", "/linked-member/a"]) {
      assert.equal(sandboxFilePath(path, directory), path);
    }
    for (const path of ["/etc/passwd", "/member", "/members/a", "/member/../etc/passwd"]) {
      assert.throws(() => sandboxFilePath(path, directory), /session workspace/);
    }
  }
  // A shared room never sends private files.
  for (const path of ["/member/workspace/a", "/linked-member/a"]) assert.throws(() => sandboxFilePath(path, "/team/workspace"), /session workspace/);
});

test("a revoked attachment cannot reach storage or transcription", async () => {
  for (const phase of ["reading", "saved"]) {
    const blobs = new MemoryBlobStore();
    const fs = new ObjectFileSystem({ blobs, scope: { kind: "user", organizationId: identity.orgId, userId: identity.userId } });
    const stored = async () => (await fs.listFilesUnder("workspace/inbox/")).length;
    let transcribed = false;
    await assert.rejects(saveWhatsappAttachment({
      sandbox: sandboxFile(Buffer.from("voice")), identity, blobs, path: attachment, mediaType: "audio/ogg",
      authorize: async () => { if (phase === "reading" || await stored()) throw new Error("Link revoked"); },
      transcribe: async () => { transcribed = true; return "text"; },
    }), /Link revoked/);
    assert.equal(await stored(), phase === "reading" ? 0 : 1);
    assert.equal(transcribed, false);
  }
});

test("voice transcription uses the staged audio and leaves a saved copy on failure", async () => {
  const voice = Buffer.from("OggS audio");
  const blobs = new MemoryBlobStore();
  const input = { sandbox: sandboxFile(voice), identity, authorize: async () => {}, blobs, path: "/workspace/.eve/attachments/hash/voice.ogg", mediaType: "audio/ogg" };
  const saved = await saveWhatsappAttachment({ ...input, transcribe: async (bytes) => {
    assert.deepEqual(Buffer.from(bytes), voice);
    return "Please read the report.";
  } });
  assert.equal("transcript" in saved && saved.transcript, "Please read the report.");
  const missed = await saveWhatsappAttachment({ ...input, transcribe: async () => { throw new Error("transcription unavailable"); } });
  assert.equal("transcriptionUnavailable" in missed && missed.transcriptionUnavailable, true);
  assert.equal(saved.savedAs, missed.savedAs);
  const fs = new ObjectFileSystem({ blobs, scope: { kind: "user", organizationId: identity.orgId, userId: identity.userId } });
  assert.equal((await fs.listFilesUnder("workspace/inbox/")).length, 1);
});

test("workspace uploads default to 25 MiB and enforce the selected limit across chunks", async () => {
  assert.equal(sandboxFilePath("outputs/report.txt"), "/workspace/outputs/report.txt");
  assert.throws(() => sandboxFilePath("../etc/passwd"), /session workspace/);
  const chunk = new Uint8Array(1024 * 1024);
  const upload = (mb: number, extra: boolean, maxBytes?: number) => workspaceUpload({
    readFile: async () => new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < mb; i++) controller.enqueue(chunk);
        if (extra) controller.enqueue(new Uint8Array(1));
        controller.close();
      },
    }),
  }, "/workspace/report.txt", undefined, maxBytes);
  assert.equal((await upload(25, false)).data.length, CHAT_FILE_LIMIT);
  await assert.rejects(upload(25, true), /25 MB limit/);
  assert.equal((await upload(100, false, SLACK_FILE_LIMIT)).data.length, 100 * chunk.length);
  await assert.rejects(upload(100, true, SLACK_FILE_LIMIT), /100 MB limit/);
});

test("voice transcription bills gateway cost once per call, settles on late failure, and respects billing and balance", async (t) => {
  const orgId = await makeTestOrg();
  const userId = await makeTestUser();
  await makeTestMember(orgId, userId);
  const { id: memberId } = requireRow(await db.query.member.findFirst({
    where: { organizationId: orgId, userId },
    columns: { id: true },
  }));
  t.after(async () => {
    await dropTestOrgs([orgId]);
    await dropTestUsers([userId]);
  });

  const savedEnv = {
    WAKA_BILLING: process.env.WAKA_BILLING,
    WAKA_CREDIT_MARKUP: process.env.WAKA_CREDIT_MARKUP,
    AI_GATEWAY_API_KEY: process.env.AI_GATEWAY_API_KEY,
    WAKA_TRANSCRIBE_MODEL: process.env.WAKA_TRANSCRIBE_MODEL,
  };
  t.after(() => {
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  Object.assign(process.env, {
    WAKA_BILLING: "1",
    WAKA_CREDIT_MARKUP: "1",
    AI_GATEWAY_API_KEY: "test-only",
    WAKA_TRANSCRIBE_MODEL: "openai/gpt-4o-mini-transcribe",
  });

  const voice = Buffer.from("OggS voice note");
  const threadId = "whatsapp:1000000:5511900012345";
  const auth = { current: whatsappAuth({ orgId, userId, memberId }, { waUserId: "5511900012345", threadId }) };
  const sessionId = randomUUID();
  const turnId = randomUUID();
  const voiceIdentity = { orgId, userId, memberId };
  const voicePath = "/workspace/.eve/attachments/hash/voice.ogg";

  let nextResponse = { text: "Send the invoice", cost: "0.00125" };
  let onGatewayRespond: (() => void) | undefined;
  let gatewayCalls = 0;
  const nativeFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname !== "ai-gateway.vercel.sh" || !url.pathname.endsWith("/transcription-model")) {
      return nativeFetch(input, init);
    }
    gatewayCalls++;
    onGatewayRespond?.();
    return Response.json({
      text: nextResponse.text,
      segments: [],
      language: "en",
      durationInSeconds: 3.5,
      warnings: [],
      providerMetadata: { gateway: { cost: nextResponse.cost } },
    });
  });

  const run = (callId: string, signal?: AbortSignal) => saveWhatsappAttachment({
    sandbox: sandboxFile(voice),
    path: voicePath,
    mediaType: "audio/ogg",
    identity: voiceIdentity,
    authorize: async () => {},
    blobs: new MemoryBlobStore(),
    signal,
    billing: { auth, sessionId, turnId, callId },
  });

  // 1. Zero balance blocks the model call and returns transcriptionUnavailable while saving the file.
  const atZero = await run("call-zero");
  assert.equal("transcriptionUnavailable" in atZero && atZero.transcriptionUnavailable, true);
  assert.equal(gatewayCalls, 0);

  // 2. Balance fully held by a pending job also blocks the model call.
  await grantManualCredits(orgId, BigInt(10_000));
  const holdJobId = "hold-" + randomUUID();
  await recordAisaAsyncJob({ jobId: holdJobId, organizationId: orgId, anchorMessageId: null, heldMicros: BigInt(10_000), readCall: null });
  const whileHeld = await run("call-held");
  assert.equal("transcriptionUnavailable" in whileHeld && whileHeld.transcriptionUnavailable, true);
  assert.equal(gatewayCalls, 0);
  await db.delete(tables.aisaAsyncJob).where(eq(tables.aisaAsyncJob.jobId, holdJobId));

  // 3. Normal transcription charges exact gateway cost and records the transcription model.
  const first = await run("call-1");
  assert.equal("transcript" in first && first.transcript, "Send the invoice");
  assert.equal(gatewayCalls, 1);
  assert.equal(await readCreditBalance(orgId), BigInt(8_750));
  const rows = await db.query.message.findMany({
    where: { organizationId: orgId, role: "assistant" },
    columns: { costMicrosUsd: true, model: true },
  });
  assert.deepEqual(rows, [{ costMicrosUsd: 1_250, model: "openai/gpt-4o-mini-transcribe" }]);

  // 4. Retrying with the same callId does not double-charge; a new callId charges again.
  await run("call-1");
  assert.equal(await readCreditBalance(orgId), BigInt(8_750));
  await run("call-2");
  assert.equal(await readCreditBalance(orgId), BigInt(7_500));

  // 5. Empty transcript still records the incurred gateway cost.
  nextResponse = { text: "   ", cost: "0.0008" };
  const empty = await run("call-empty");
  assert.equal("transcriptionUnavailable" in empty && empty.transcriptionUnavailable, true);
  assert.equal(await readCreditBalance(orgId), BigInt(6_700));

  // 6. Abort right after the gateway responds still records the incurred cost before throwing.
  const controller = new AbortController();
  nextResponse = { text: "Aborted late", cost: "0.0007" };
  onGatewayRespond = () => controller.abort(new Error("cancelled after model"));
  await assert.rejects(run("call-abort", controller.signal), /cancelled after model/);
  onGatewayRespond = undefined;
  assert.equal(await readCreditBalance(orgId), BigInt(6_000));

  // 7. Zero gateway cost records no charge.
  nextResponse = { text: "Free", cost: "0" };
  const zeroCost = await run("call-free");
  assert.equal("transcript" in zeroCost && zeroCost.transcript, "Free");
  assert.equal(await readCreditBalance(orgId), BigInt(6_000));

  // 8. Billing off skips credit deduction and balance gating.
  process.env.WAKA_BILLING = "0";
  nextResponse = { text: "Unmetered", cost: "0.002" };
  const unmetered = await run("call-unmetered");
  assert.equal("transcript" in unmetered && unmetered.transcript, "Unmetered");
  assert.equal(await readCreditBalance(orgId), BigInt(6_000));

  const billedRows = await db.query.message.findMany({
    where: { organizationId: orgId, role: "assistant" },
    columns: { costMicrosUsd: true },
  });
  assert.deepEqual(billedRows.map((row) => row.costMicrosUsd).toSorted((a, b) => a! - b!), [700, 800, 1_250, 1_250]);
});

test("WhatsApp routes outgoing messages through the configured delivery transport exactly once", async () => {
  const { createWhatsAppAdapter } = await import("@chat-adapter/whatsapp");
  const requests: string[] = [];
  const adapter = createWhatsAppAdapter({
    accessToken: "fake-token", appSecret: "fake-secret", verifyToken: "fake-verify",
    phoneNumberId: "1000000", apiUrl: "http://127.0.0.1:1",
    fetch: async input => {
      requests.push(new URL(input instanceof Request ? input.url : input).pathname);
      return Response.json({ messages: [{ id: "OUTBOUND" }] });
    },
  });
  await adapter.postMessage("whatsapp:1000000:5511900012345", "Done");
  assert.equal(requests.length, 1);
  assert.match(requests[0]!, /\/1000000\/messages$/);
});
