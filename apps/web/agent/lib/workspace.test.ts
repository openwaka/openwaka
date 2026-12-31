import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { db, sandboxSpaceMounts } from "@waka/db";
import type { SandboxRunOptions } from "eve/sandbox";
import { defineTool, type ToolContext } from "eve/tools";
import { z } from "zod";

import { captureEvents } from "../../lib/event-log-fixture";
import selectSandbox, { environment, prepareWorkspaceSandbox, VERCEL_SESSION_SNAPSHOTS } from "../sandbox";
import { ensureWorkspaceMounts, mountWorkspace, sanitizeMountStderr, sandboxSpace, SCRATCH_WORKSPACE, withWorkspace, workspaceDirectory, workspacePath, workspacePolicy } from "./workspace";

const member = {
  authenticator: "waka-web", principalType: "user", principalId: "alice",
  attributes: { orgId: "org1", userId: "alice", memberId: "member1", linkedUserId: "bob" },
};
const config = { bucket: "test-bucket", region: "us-east-1" };

test("installed Eve Vercel bindings start Bash without login or startup files", () => {
  const eve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
  for (const name of ["vercel", "vercel-base-runtime"]) {
    const source = readFileSync(eve.resolve(`#sandbox/runtime/bindings/${name}.js`), "utf8");
    assert.doesNotMatch(source, /["'`](?:-l|-lc|--login)["'`]/);
    assert.match(source, /--noprofile["'`],\s*["'`]--norc["'`],\s*["'`]-c/);
  }
});

test("the personal context restriction fits the STS session policy limit for linked members", () => {
  for (const automated of [true, false]) {
    const policy = workspacePolicy("b".repeat(40), {
      kind: "user", organizationId: "o".repeat(32), userId: "u".repeat(32), linkedUserId: "v".repeat(32), automated,
    });
    assert.ok(policy.length <= 2048);
  }
});

test("mounts use the bound organization, the member and an optional read-only linked space", async () => {
  const space = await sandboxSpace({ current: member, initiator: member });
  assert.deepEqual(sandboxSpaceMounts(space), { team: "org1/team", member: "org1/member/alice", linkedMember: "org1/member/bob" });
  const policy = JSON.parse(workspacePolicy(config.bucket, space));
  assert.deepEqual(policy.Statement.at(-1), {
    Effect: "Deny", Action: ["s3:*"], Resource: ["arn:aws:s3:::*/org1/member/bob/profile/context.md"],
  });
  const automated = JSON.parse(workspacePolicy(config.bucket, { ...space, automated: true }));
  assert.deepEqual(automated.Statement.at(-1).Resource, ["arn:aws:s3:::*/org1/member/*/profile/context.md"]);
  const writes = policy.Statement.filter((statement: { Effect: string; Action: string[] }) =>
    statement.Effect === "Allow" && statement.Action.includes("s3:PutObject"));
  assert.deepEqual(writes.map((statement: { Resource: string[] }) => statement.Resource), [
    ["arn:aws:s3:::test-bucket/org1/team/*", "arn:aws:s3:::test-bucket/org1/member/alice/*"],
  ]);
  assert.ok(policy.Statement.some((statement: { Action: string[]; Resource: string[] }) =>
    statement.Action.length === 1 && statement.Action[0] === "s3:GetObject" &&
    statement.Resource.includes("arn:aws:s3:::test-bucket/org1/member/bob/*")));
  assert.doesNotMatch(JSON.stringify(policy), /org2/);
  await assert.rejects(sandboxSpace({ current: { ...member, attributes: { ...member.attributes, orgId: "org2" } }, initiator: member }), /identity changed/);
  const team = { ...member, attributes: { orgId: "org2" } };
  assert.deepEqual(sandboxSpaceMounts(await sandboxSpace({ current: team, initiator: team })), { team: "org2/team", member: null, linkedMember: null });
});

test("prepares s3fs without credentials and remounts on resume or a role change", async () => {
  const calls: SandboxRunOptions[] = [];
  let mountedSkills: string | undefined;
  let minted = 0;
  const sandbox = {
    async run(options: SandboxRunOptions) {
      calls.push(options);
      if (options.env?.AWS_SESSION_TOKEN) mountedSkills = options.env.WAKA_SKILLS;
      const exitCode = (mountedSkills && mountedSkills === options.env?.WAKA_SKILLS) || options.command.includes("apt-get install") ? 0 : 1;
      return { exitCode, stdout: "", stderr: "" };
    },
  };
  const mounts = sandboxSpaceMounts(await sandboxSpace({ current: member, initiator: member }));
  const mount = (teamSkillsWritable = false) => ensureWorkspaceMounts(sandbox, { ...mounts, teamSkillsWritable }, config, async () => {
    minted++;
    return { accessKeyId: "test-key", secretAccessKey: "test-secret", sessionToken: "test-token", expiration: new Date(Date.now() + 3_600_000) };
  });

  await prepareWorkspaceSandbox(sandbox);
  assert.match(calls[0]!.command, /apt-get install .*s3fs/);
  await mount();
  await mount();
  mountedSkills = undefined;
  await mount();
  await mount(true);
  await mount(false);
  assert.equal(minted, 4);
  assert.deepEqual(calls.map((call) => Boolean(call.env?.AWS_SESSION_TOKEN)), [false, false, true, false, false, true, false, true, false, true]);
  assert.deepEqual(calls.slice(1).map((call) => call.env?.WAKA_SKILLS), ["ro", "ro", "ro", "ro", "ro", "rw", "rw", "ro", "ro"]);
  assert.match(calls[1]!.command, /\$WAKA_TEAM:\$WAKA_MEMBER:\$WAKA_LINKED:\$WAKA_SKILLS/);
  assert.match(calls[2]!.command, /printf "%s" "\$WAKA_TEAM:\$WAKA_MEMBER:\$WAKA_LINKED:\$WAKA_SKILLS" > \/run\/waka-workspace\/prefixes/);
  assert.equal(calls[2]?.env?.WAKA_LINKED, "org1/member/bob");
  for (const call of calls.slice(1)) {
    assert.equal(call.env?.BASH_ENV, "");
    assert.equal(call.env?.ENV, "");
    if (call.env?.AWS_SESSION_TOKEN) {
      assert.match(call.command, /^exec sudo -n -E bash --noprofile --norc -c /);
    }
  }
  const remount = calls[2]!.command;
  assert.match(remount, /test "\$1\/exe" -ef \/usr\/bin\/s3fs && grep -Fzxq -- "\$2" "\$1\/cmdline"/);
  assert.match(remount, /for signal in TERM KILL; do\s+serves_mount "\$1" "\$2" \|\| return 0\s+kill -"\$signal"/);
  assert.match(remount, /stop_s3fs "\$proc" "\$root"[\s\S]+umount "\$root" 2>\/dev\/null \|\| umount -l "\$root"[\s\S]+s3fs "\$WAKA_BUCKET/);
  assert.match(calls[2]!.command, /\/linked-member ,ro/);
  assert.ok(calls.slice(1).every((call) => !call.command.includes("apt-get")));
  assert.doesNotMatch(calls.map((call) => call.command).join("\n"), /test-secret|test-token/);
});

test("a missing or expired session credential prevents the mount command", async () => {
  let calls = 0;
  await assert.rejects(ensureWorkspaceMounts({
    async run() {
      calls++;
      return { exitCode: 1, stdout: "", stderr: "" };
    },
  }, { team: "org1/team", member: null, linkedMember: null }, config, async () => {
    return { accessKeyId: "test-key", secretAccessKey: "test-secret" };
  }), /S3 credentials are unavailable/);
  assert.equal(calls, 1);
});

test("workspace path resolution preserves Eve attachment and skill paths", () => {
  const attachment = "/tmp/waka-slack-files/FLOCAL/chart.png";
  for (const directory of [SCRATCH_WORKSPACE, "/team/workspace", "/member/workspace", "/workspace"]) {
    assert.equal(workspacePath(attachment, directory), attachment);
  }
  assert.equal(workspacePath("outputs/a.txt", "/member/workspace"), "/member/workspace/outputs/a.txt");
  assert.equal(workspacePath("outputs/a.txt", "/team/workspace"), "/team/workspace/outputs/a.txt");
  assert.equal(workspacePath("/workspace/.eve/attachments/a/b.txt", "/member/workspace"), "/workspace/.eve/attachments/a/b.txt");
  assert.equal(workspacePath("$HOME/.agents/skills/a/SKILL.md", "/member/workspace"), "$HOME/.agents/skills/a/SKILL.md");
});

test("home aliases reject parent components before sandbox expansion", () => {
  for (const directory of ["/workspace", "/team/workspace", "/member/workspace"]) {
    for (const home of ["~", "$HOME"]) {
      assert.throws(() => workspacePath(home + "/drafts/../notes", directory), /workspace is unavailable/);
      assert.equal(workspacePath(home + "/drafts/..notes", directory), home + "/drafts/..notes");
    }
    assert.equal(workspacePath("drafts/../notes", directory), directory + "/notes");
  }
});

test("scratch paths resolve drafts and managed skills but exclude every stored space", () => {
  assert.equal(workspacePath("drafts/report.py", SCRATCH_WORKSPACE), "/tmp/waka-scratch/drafts/report.py");
  for (const path of ["/workspace/.eve/skills/docx/reference.md", "$HOME/.agents/skills/xlsx/SKILL.md", "$EVE_SKILLS_DIR/pdf/forms.md"]) {
    assert.equal(workspacePath(path, SCRATCH_WORKSPACE), path);
  }
  for (const root of ["team", "member", "linked-member"]) {
    for (const path of ["/" + root, "/" + root + "/file", "../../" + root, "~/../../" + root, "$HOME/../../" + root]) {
      assert.throws(() => workspacePath(path, SCRATCH_WORKSPACE), /workspace is unavailable/);
    }
  }
  // A goal with colleagues can use the team's files, and nobody's private ones.
  assert.equal(workspacePath("/team/file", SCRATCH_WORKSPACE, true), "/team/file");
  for (const path of ["/member/file", "/linked-member/file"]) assert.throws(() => workspacePath(path, SCRATCH_WORKSPACE, true), /workspace is unavailable/);
});

test("unverified Slack sessions require the original live member and successful teardown before scratch access", async t => {
  t.mock.property(process, "env", { ...process.env, VERCEL: "1", WAKA_S3_BUCKET_NAME: "", S3_BUCKET_NAME: "", WAKA_AWS_ROLE_ARN: "" });
  const current = { ...member, authenticator: "waka-slack" };
  const auth = { current, initiator: current };
  let active = true;
  t.mock.method(db.query.member, "findFirst", async () => active ? { id: member.attributes.memberId } : undefined);
  const calls: SandboxRunOptions[] = [];
  let fail = "";
  const sandbox = { async run(options: SandboxRunOptions) {
    calls.push(options);
    return { exitCode: fail && options.command.includes(fail) ? 1 : 0, stdout: "", stderr: "" };
  } };
  const ctx = { session: { auth }, getSandbox: async () => sandbox, abortSignal: new AbortController().signal };
  for (const key of ["orgId", "userId", "memberId"]) {
    auth.initiator = { ...current, attributes: { ...current.attributes, [key]: "changed" } };
    await assert.rejects(workspaceDirectory(ctx), /identity changed/);
  }
  auth.initiator = current;
  active = false;
  await assert.rejects(workspaceDirectory(ctx), /current workspace member is required/);
  assert.equal(calls.length, 0);

  active = true;
  assert.equal(await workspaceDirectory(ctx), "/tmp/waka-scratch");
  assert.equal(calls.length, 2);
  assert.ok(calls.every(call => call.signal === ctx.abortSignal));
  const [unmount, prepare] = calls;
  assert.deepEqual(unmount.env, { BASH_ENV: "", ENV: "", WAKA_TEAM: "", WAKA_MEMBER: "", WAKA_LINKED: "", WAKA_SKILLS: "" });
  assert.match(unmount.command, /^exec sudo -n -E bash --noprofile --norc -c /);
  assert.match(unmount.command, /exec 9>\/run\/waka-workspace\/lock\nflock 9\nrm -f \/run\/waka-workspace\/refresh/);
  assert.match(unmount.command, /for root in \/team \/member \/linked-member; do[\s\S]+stop_s3fs "\$proc" "\$root"[\s\S]+umount "\$root"[\s\S]+> \/run\/waka-workspace\/prefixes/);
  assert.doesNotMatch(unmount.command, /WAKA_BUCKET|AWS_|mount_prefix/);
  assert.match(prepare.command, /install -d -m 700 \/tmp\/waka-scratch/);
  assert.doesNotMatch(prepare.command, /sudo/);
  fail = "flock";
  await assert.rejects(workspaceDirectory(ctx), /Could not unmount/);
  assert.equal(calls.length, 3);
  fail = "install -d -m 700";
  await assert.rejects(workspaceDirectory(ctx), /prepare the scratch workspace/);

  process.env.VERCEL = "";
  calls.length = 0;
  fail = "";
  assert.equal(await workspaceDirectory(ctx), "/tmp/waka-scratch");
  assert.equal(calls.length, 2);
  assert.equal(calls[0].command, "if test -e /team/workspace; then sudo -n rm -rf /team/workspace; fi");
  assert.match(calls[1].command, /install -d -m 700 \/tmp\/waka-scratch/);
  fail = "rm -rf /team/workspace";
  await assert.rejects(workspaceDirectory(ctx), /clean up the team workspace/);
});

test("shared Slack channel threads allow another team member in the same thread while rejecting DMs and mismatches", async t => {
  t.mock.property(process, "env", { ...process.env, VERCEL: "1", WAKA_S3_BUCKET_NAME: "", S3_BUCKET_NAME: "", WAKA_AWS_ROLE_ARN: "" });
  const sharedMember = (userId: string, memberId: string, slackUserId: string, connId = "conn1", thread = "CROOM:123.456", team = "TTEAM") => ({
    authenticator: "waka-slack", principalType: "user", principalId: userId,
    issuer: `slack:${connId}:${memberId}:${slackUserId}`,
    attributes: { orgId: "org1", userId, memberId, slackTeamId: team, slackThreadId: thread, slackUserId },
  });
  const alice = sharedMember("alice", "memberA", "UALICE");
  const bob = sharedMember("bob", "memberB", "UBOB");
  let activeMemberId = "memberB";
  t.mock.method(db.query.member, "findFirst", async () => activeMemberId ? { id: activeMemberId } : undefined);
  const calls: SandboxRunOptions[] = [];
  const sandbox = { async run(options: SandboxRunOptions) { calls.push(options); return { exitCode: 0, stdout: "", stderr: "" }; } };
  const dir = (current: NonNullable<ToolContext["session"]["auth"]["current"]>, initiator: NonNullable<ToolContext["session"]["auth"]["initiator"]>) =>
    workspaceDirectory({ session: { auth: { current, initiator } }, getSandbox: async () => sandbox, abortSignal: new AbortController().signal });

  // Same shared Slack thread, different teammate: passes identity check (unverified room here still tears down mounts and falls back to scratch).
  assert.equal(await dir(bob, alice), SCRATCH_WORKSPACE);
  assert.equal(calls.length, 2);

  // Conversation-mode scheduled/goal run on behalf of Alice in a thread started by Bob passes workspaceIdentity
  // (reaching requireMember's scheduled recipient check instead of throwing "identity changed"), and Bob replying after Alice's goal succeeds.
  const goalTurn = {
    authenticator: "waka-slack", principalType: "user", principalId: "alice",
    issuer: "goal:occ1",
    attributes: { orgId: "org1", userId: "alice", memberId: "memberA", slackTeamId: "TTEAM", threadId: "CROOM:123.456", scheduledOccurrenceId: "occ1" },
  };
  await assert.rejects(dir(goalTurn, bob), /no verified recipient/);
  assert.equal(await dir(bob, goalTurn), SCRATCH_WORKSPACE);

  // Current speaker must still be a live workspace member.
  activeMemberId = "";
  await assert.rejects(dir(bob, alice), /current workspace member is required/);
  activeMemberId = "memberB";

  // Security boundaries that must still reject as identity changed:
  type Principal = NonNullable<ToolContext["session"]["auth"]["current"]>;
  const rejected: [string, Principal, Principal][] = [
    ["1:1 Slack DM", sharedMember("bob", "memberB", "UBOB", "conn1", "DDM1:123.456"), sharedMember("alice", "memberA", "UALICE", "conn1", "DDM1:123.456")],
    ["different thread", sharedMember("bob", "memberB", "UBOB", "conn1", "CROOM:999.999"), alice],
    ["different channel", sharedMember("bob", "memberB", "UBOB", "conn1", "COTHER:123.456"), alice],
    ["different Slack workspace", sharedMember("bob", "memberB", "UBOB", "conn1", "CROOM:123.456", "TOTHER"), alice],
    ["different Slack installation", sharedMember("bob", "memberB", "UBOB", "conn2"), alice],
    ["different org", { ...bob, attributes: { ...bob.attributes, orgId: "org2" } }, alice],
    ["personal-only installation (no slack issuer)", { ...bob, issuer: undefined }, { ...alice, issuer: undefined }],
    ["issuer memberId mismatch", { ...bob, issuer: "slack:conn1:memberA:UBOB" }, alice],
    ["issuer slackUserId mismatch", { ...bob, issuer: "slack:conn1:memberB:UALICE" }, alice],
    ["external Slack sender", { ...bob, attributes: { ...bob.attributes, slackExternalSender: "true" } }, alice],
  ];
  for (const [label, current, initiator] of rejected) {
    await assert.rejects(dir(current, initiator), /identity changed/, `expected rejection for ${label}`);
  }
});

test("a mounted workspace requires the original member on every call", async (t) => {
  t.mock.property(process, "env", {
    ...process.env, VERCEL: "1", WAKA_S3_BUCKET_NAME: config.bucket, WAKA_AWS_REGION: config.region,
    WAKA_AWS_ROLE_ARN: "arn:aws:iam::123456789012:role/test", WAKA_S3_ENDPOINT: "",
  });
  let row: { id: string; role: string } | undefined = { id: member.attributes.memberId, role: "admin" };
  t.mock.method(db.query.member, "findFirst", async () => row);
  const run = t.mock.fn(async (options: SandboxRunOptions) => {
    assert.equal(options.env?.AWS_SESSION_TOKEN, undefined);
    return { exitCode: 0, stdout: "", stderr: "" };
  });
  const ctx = { session: { auth: { current: member, initiator: member } }, getSandbox: t.mock.fn(async () => ({ run })) };

  assert.equal(await workspaceDirectory(ctx), "/member/workspace");
  assert.equal(run.mock.calls[0]?.arguments[0].env?.WAKA_SKILLS, "rw");
  row.role = "member";
  assert.equal(await workspaceDirectory(ctx), "/member/workspace");
  assert.equal(run.mock.calls[1]?.arguments[0].env?.WAKA_SKILLS, "ro");

  row.role = "admin";
  const automated = { ...member, attributes: { ...member.attributes, webIntroduction: "true" } };
  await workspaceDirectory({ ...ctx, session: { auth: { current: automated, initiator: member } } });
  assert.equal(run.mock.calls[2]?.arguments[0].env?.WAKA_SKILLS, "ro:automated");

  row = undefined;
  await assert.rejects(workspaceDirectory(ctx), /current workspace member is required/);
  row = { id: "replacement", role: "admin" };
  await assert.rejects(workspaceDirectory(ctx), /current workspace member is required/);
  assert.equal(ctx.getSandbox.mock.callCount(), 3);
});

test("guards writes to team skills in the local workspace", async (t) => {
  const vercel = process.env.VERCEL;
  delete process.env.VERCEL;
  t.after(() => {
    if (vercel !== undefined) process.env.VERCEL = vercel;
  });
  let role = "member";
  const originalFindMember = db.query.member.findFirst;
  const findMember = t.mock.fn(async () => ({ role }));
  Object.assign(db.query.member, { findFirst: findMember });
  t.after(() => { db.query.member.findFirst = originalFindMember; });
  const paths: string[] = [];
  const tool = withWorkspace(defineTool({
    description: "Write a test path.",
    inputSchema: z.object({ path: z.string() }),
    execute({ path }) { paths.push(path); },
  }), (input, directory) => ({ path: workspacePath(input.path, directory) }), (input) => [input.path]);
  const run = async (path: string, current: NonNullable<ToolContext["session"]["auth"]["current"]> = member) => {
    const ctx = { session: { auth: { current } } } as ToolContext;
    const result = await tool.execute({ path }, ctx);
    assert.ok(result);
    for await (const value of result) assert.equal(value, undefined);
  };

  const refusal = { message: "Only an admin can change team skills. Tell the user to ask an admin, or offer to save it in their private files under /member instead." };
  await assert.rejects(run("/team/skills"), refusal);
  await assert.rejects(run("/team/workspace/../skills/report/SKILL.md"), refusal);
  assert.deepEqual(paths, []);
  assert.deepEqual(findMember.mock.calls[0]?.arguments, [{
    where: { id: "member1", organizationId: "org1", userId: "alice" },
    columns: { role: true },
  }]);
  assert.equal(findMember.mock.callCount(), 2);

  await run("/team/skills/../x");
  await run("/team/skills-draft/a");
  await run("/member/workspace/drafts/report/SKILL.md");
  assert.deepEqual(paths, ["/team/x", "/team/skills-draft/a", "/member/workspace/drafts/report/SKILL.md"]);
  assert.equal(findMember.mock.callCount(), 2);

  role = "admin";
  await run("/team/skills/report/SKILL.md");
  assert.equal(paths[3], "/team/skills/report/SKILL.md");

  for (const attribute of ["scheduledOccurrenceId", "scheduledSegmentId", "scheduledReminderId", "eventRunId", "webIntroduction"]) {
    await assert.rejects(run("/team/skills/report/SKILL.md", {
      ...member, attributes: { ...member.attributes, [attribute]: "run" },
    }), /Only an admin can change team skills/);
  }
  assert.equal(findMember.mock.callCount(), 3);

  await assert.rejects(run("/team/skills/report/SKILL.md", {
    ...member, attributes: { orgId: "org1" },
  }), refusal);
  assert.equal(paths.length, 4);
  assert.equal(findMember.mock.callCount(), 3);
});

test("a read that misses a file waits for the command creating it in the same step", async () => {
  const files = new Set<string>(["/workspace/old.txt"]);
  const command = Promise.withResolvers<void>();
  const reads: string[] = [];
  const bash = withWorkspace(defineTool({
    description: "Run a test command.", inputSchema: z.object({ path: z.string() }),
    async execute({ path }) { await command.promise; files.add(path); return { status: "completed", exitCode: 0 }; },
  }), (input, directory) => ({ path: workspacePath(input.path, directory) }));
  const read = withWorkspace(defineTool({
    description: "Read a test file.", inputSchema: z.object({ path: z.string() }),
    async execute({ path }) { reads.push(path); if (!files.has(path)) throw new Error("File not found: " + path); return path; },
  }), (input, directory) => ({ path: workspacePath(input.path, directory) }));
  const context = (toolName: string) => ({
    toolName, abortSignal: new AbortController().signal, session: { id: "read-race", auth: { current: null }, turn: { id: "turn1" } },
  }) as unknown as ToolContext;
  const run = async (tool: typeof bash | typeof read, name: string, path: string) => {
    const values: unknown[] = [];
    for await (const value of (await tool.execute({ path }, context(name))) as AsyncIterable<unknown>) values.push(value);
    return values.at(-1);
  };

  const writing = run(bash, "bash", "new.txt");
  // An existing file is read at once, even while the command runs.
  assert.equal(await run(read, "read_file", "old.txt"), "/workspace/old.txt");
  const pending = run(read, "read_file", "new.txt");
  await new Promise((resolve) => setImmediate(resolve));
  command.resolve();
  assert.equal(await pending, "/workspace/new.txt");
  await writing;
  assert.deepEqual(reads, ["/workspace/old.txt", "/workspace/new.txt", "/workspace/new.txt"]);

  await assert.rejects(run(read, "read_file", "absent.txt"), /File not found/);
  assert.equal(reads.length, 4, "without a running command a missing file fails once");
});

test("sandbox preparation, open and mount failures omit commands, paths, credentials and stderr", async t => {
  const events = captureEvents(t);
  const secret = "private@example.test AWS_SECRET_ACCESS_KEY";
  const box = { async run() { return { exitCode: 1, stdout: "", stderr: secret }; } };
  await assert.rejects(prepareWorkspaceSandbox(box), /Could not prepare/);
  const error = new Error(secret);
  t.mock.method(environment, "open", async () => { throw error; });
  await assert.rejects(async () => selectSandbox({ session: { auth: { current: member, initiator: member } } } as unknown as Parameters<typeof selectSandbox>[0]),
    caught => caught === error);
  t.mock.property(process, "env", { ...process.env, WAKA_S3_BUCKET_NAME: "", S3_BUCKET_NAME: "", WAKA_AWS_ROLE_ARN: "" });
  await assert.rejects(mountWorkspace(box, await sandboxSpace({ current: member, initiator: member })));
  assert.deepEqual(events.map(e => e.attributes), [
    { event: "sandbox.failed", reason: "prepare_failed" },
    { event: "sandbox.failed", org_id: "org1", reason: "open_failed" },
    { event: "sandbox.failed", org_id: "org1", reason: "mount_failed" },
  ]);
});

test("a session sandbox on Vercel keeps one snapshot for a week, and Docker gets no Vercel options", async t => {
  assert.deepEqual(VERCEL_SESSION_SNAPSHOTS, { snapshotExpiration: 604_800_000, keepLastSnapshots: { count: 1 } });
  const opened: unknown[] = [];
  t.mock.method(environment, "open", async (options?: unknown) => { opened.push(options); return {}; });
  const input = { session: { auth: { current: member, initiator: member } } } as unknown as Parameters<typeof selectSandbox>[0];
  await selectSandbox(input);
  t.mock.property(process, "env", { ...process.env, VERCEL: "1" });
  await selectSandbox(input);
  assert.deepEqual(opened, [undefined, VERCEL_SESSION_SNAPSHOTS]);
});

test("uses 900s STS duration and remounts cleanly when a long-running task passes the refresh deadline", async () => {
  const source = readFileSync(new URL("./workspace.ts", import.meta.url), "utf8");
  assert.match(source, /durationSeconds:\s*900\b/);

  // Simulate a 15-minute (900s) STS credential where refresh is set 5 minutes before expiry (at +10 min).
  let nowSec = Math.floor(Date.now() / 1000);
  let storedRefresh = 0;
  let minted = 0;
  const sandbox = {
    async run(options: SandboxRunOptions) {
      if (options.env?.WAKA_REFRESH) {
        storedRefresh = Number(options.env.WAKA_REFRESH);
        return { exitCode: 0, stdout: "", stderr: "" };
      }
      // Emulate CHECK: passes only while current clock is strictly before storedRefresh.
      return { exitCode: storedRefresh > 0 && nowSec < storedRefresh ? 0 : 1, stdout: "", stderr: "" };
    },
  };
  const mounts = { team: "org1/team", member: "org1/member/alice", linkedMember: null, teamSkillsWritable: false };
  const mint = async () => {
    minted += 1;
    return {
      accessKeyId: `key-${minted}`,
      secretAccessKey: `secret-${minted}`,
      sessionToken: `token-${minted}`,
      expiration: new Date((nowSec + 900) * 1000),
    };
  };

  await ensureWorkspaceMounts(sandbox, mounts, config, mint);
  assert.equal(minted, 1);
  assert.equal(storedRefresh, nowSec + 600);

  // Within the 10-minute refresh window: CHECK passes, no remount.
  nowSec += 599;
  await ensureWorkspaceMounts(sandbox, mounts, config, mint);
  assert.equal(minted, 1);

  // At +10 minutes (long-running task): CHECK fails and workspace remounts with fresh 900s credentials.
  nowSec += 1;
  await ensureWorkspaceMounts(sandbox, mounts, config, mint);
  assert.equal(minted, 2);
  assert.equal(storedRefresh, nowSec + 600);
});

test("mount script clears stray local files after unmount, passes nonempty to s3fs, and logs sanitized stderr on failure", async (t) => {
  const warnings: string[] = [];
  t.mock.method(console, "warn", (...args: unknown[]) => warnings.push(String(args[0])));
  const tempKey = ["ASIA", "1234567890", "ABCDEF"].join("");
  let mountCommand = "";
  const sandbox = {
    async run(options: SandboxRunOptions) {
      if (options.env?.AWS_SESSION_TOKEN) {
        mountCommand = options.command;
        return {
          exitCode: 1,
          stdout: "",
          stderr: `s3fs: MOUNTPOINT directory /member is not empty bucket=test-bucket access=${tempKey} secret=my-secret-val tok=my-session-tok path=org1/member/alice\nwaka_mount_step=mount:/member exit=1\n`,
        };
      }
      return { exitCode: 1, stdout: "", stderr: "" };
    },
  };
  const mounts = { team: "org1/team", member: "org1/member/alice", linkedMember: null, teamSkillsWritable: false };
  await assert.rejects(
    ensureWorkspaceMounts(sandbox, mounts, config, async () => ({
      accessKeyId: tempKey,
      secretAccessKey: "my-secret-val",
      sessionToken: "my-session-tok",
      expiration: new Date(Date.now() + 900_000),
    })),
    /Could not mount the workspace/,
  );

  // Script resilience: cleans unmounted mountpoint dirs only after mountinfo check, handles stacked mounts, and passes nonempty.
  assert.match(mountCommand, /while findmnt -rn --nocanonicalize --mountpoint "\$root"/);
  assert.match(mountCommand, /\/proc\/self\/mountinfo[\s\S]+find "\$root" -mindepth 1 -maxdepth 1 -exec rm -rf -- \{\} \+/);
  assert.match(mountCommand, /allow_other,nonempty,/);

  // Server warning keeps exitCode and failing step while scrubbing every credential, bucket and workspace prefix.
  assert.equal(warnings.length, 1);
  const record = JSON.parse(warnings[0]!) as { event: string; op: string; exitCode: number; stderr: string };
  assert.equal(record.event, "waka.sandbox.mount_failed");
  assert.equal(record.op, "mount");
  assert.equal(record.exitCode, 1);
  assert.match(record.stderr, /waka_mount_step=mount:\/member exit=1/);
  for (const secret of [tempKey, "my-secret-val", "my-session-tok", "test-bucket", "org1/member/alice"]) {
    assert.ok(!record.stderr.includes(secret), `stderr leaked ${secret}`);
  }
  assert.equal(sanitizeMountStderr("AWS_SECRET_ACCESS_KEY=xyz123 AKIAIOSFODNN7EXAMPLE"), "AWS_SECRET_ACCESS_KEY=[redacted] [redacted]");
});
