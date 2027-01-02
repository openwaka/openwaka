import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Sandbox } from "@vercel/sandbox";
import { readS3IntegrationEnv } from "@waka/db";
import type { SandboxRunOptions } from "eve/sandbox";

import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import { prepareWorkspaceSandbox, VERCEL_WORKSPACE_IMAGE } from "../sandbox";
import { mountWorkspace } from "./workspace";

test("Eve's Vercel image provides office tools and workspace mounts", {
  skip: process.env.WAKA_SANDBOX_REAL === "1" ? false : "set WAKA_SANDBOX_REAL=1 with development credentials",
  timeout: 900_000,
}, async (t) => {
  const { WAKA_S3_BUCKET_NAME, WAKA_AWS_ROLE_ARN } = readS3IntegrationEnv(process.env);
  assert.ok(WAKA_S3_BUCKET_NAME && WAKA_AWS_ROLE_ARN,
    "Set WAKA_S3_BUCKET_NAME and WAKA_AWS_ROLE_ARN for an isolated development bucket");
  const blobs = workspaceBlobStore();
  const orgId = "ow-sbx-" + randomUUID();
  const objects = blobs.objects();
  t.after(async () => {
    const keys = [];
    for await (const { key } of objects.list(orgId + "/")) keys.push(key);
    if (keys.length) await objects.deleteMany(keys);
  });

  const box = await Sandbox.create({ image: VERCEL_WORKSPACE_IMAGE, timeout: 900_000 });
  t.after(() => box.delete());
  const sandbox = {
    async run({ command, env, signal }: SandboxRunOptions) {
      const result = await box.runCommand({
        cmd: "/bin/bash", args: ["--noprofile", "--norc", "-c", command],
        env: { PATH: "/usr/local/bin:/usr/bin:/bin", ...env, BASH_ENV: "", ENV: "" }, signal,
      });
      return { exitCode: result.exitCode ?? 1, stdout: await result.stdout(), stderr: await result.stderr() };
    },
  };
  const base = await sandbox.run({ command: "sudo -n true && test -c /dev/fuse" });
  assert.equal(base.exitCode, 0, base.stderr);
  await prepareWorkspaceSandbox(sandbox);
  await objects.put(orgId + "/member/linked/read.txt", Buffer.from("linked"));
  const space = { kind: "user", organizationId: orgId, userId: "member", linkedUserId: "linked", teamSkillsWritable: true } as const;
  await mountWorkspace(sandbox, space);
  const io = await sandbox.run({ command: [
    "/usr/bin/python3 -c 'import openpyxl, xlsxwriter, docx, pptx, pypdf, reportlab, fitz, pymupdf, zxingcpp'",
    "python3 -c 'import cv2, pandas, numpy, fitz, zxingcpp, markitdown'",
    "for tool in s3fs soffice pandoc pdftoppm gs ffmpeg convert markitdown npm pnpm yarn bun; do command -v \"$tool\" || exit 1; done",
    "for lib in libatk-1.0.so.0 libatk-bridge-2.0.so.0 libatspi.so.0 libXcomposite.so.1 libXdamage.so.1; do /sbin/ldconfig -p | grep -Fq \"$lib\" || { echo \"missing $lib\" >&2; exit 1; }; done",
    "mountpoint -q /team && mountpoint -q /member && mountpoint -q /linked-member",
    "printf team >/team/workspace/test.txt",
    "printf member >/member/workspace/test.txt",
    'test "$(cat /linked-member/read.txt)" = linked',
    "! touch /linked-member/forbidden",
  ].join(" && ") });
  assert.equal(io.exitCode, 0, io.stderr);
  assert.equal(Buffer.from((await objects.get(orgId + "/team/workspace/test.txt"))?.bytes ?? []).toString(), "team");
  assert.equal(Buffer.from((await objects.get(orgId + "/member/member/workspace/test.txt"))?.bytes ?? []).toString(), "member");

  // Reproduce a resume's missing mount while keeping the sandbox filesystem.
  const unmount = await sandbox.run({ command: "sudo -n umount /member" });
  assert.equal(unmount.exitCode, 0, unmount.stderr);
  await mountWorkspace(sandbox, space);
  const restored = await sandbox.run({ command: "cat /member/workspace/test.txt" });
  assert.equal(restored.exitCode, 0, restored.stderr);
  assert.equal(restored.stdout, "member");

  async function liveDaemons() {
    const result = await sandbox.run({ command: `ps -C s3fs -o pid=,stat= | awk '$2 !~ /^Z/ {print $1}'` });
    assert.equal(result.exitCode, 0, result.stderr);
    const pids = result.stdout.trim().split(/\s+/);
    assert.equal(pids.length, 3);
    return pids;
  }
  const previous = await liveDaemons();
  await mountWorkspace(sandbox, { ...space, teamSkillsWritable: false });
  const current = await liveDaemons();
  assert.ok(previous.every((pid) => !current.includes(pid)));
});
