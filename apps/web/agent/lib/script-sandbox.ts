import { spawn } from "node:child_process";
import { Sandbox } from "@vercel/sandbox";

import { VERCEL_WORKSPACE_IMAGE } from "../sandbox";

export type SandboxLike = {
  writeFiles(files: { path: string; content: string }[], options: { signal: AbortSignal }): Promise<unknown>;
  run(options: { command: string; env: Record<string, string>; signal: AbortSignal }): Promise<{ exitCode: number; stdout: string; stderr: string }>;
  delete(): Promise<unknown>;
};
type OpenOptions = { timeoutMs: number; allowNetwork?: boolean; signal: AbortSignal };

/** Eve's default Docker image, with the same overrides. It is already present wherever the chat sandbox runs. */
export const dockerImage = () => "ghcr.io/vercel/eve:" + (process.env.EVE_SANDBOX_IMAGE_TAG?.trim() || "dockerfile-ab54608e02d2");
const SHELL = ["--noprofile", "--norc", "-c"];
const CLOSE_TIMEOUT_MS = 30_000;

/**
 * Start an empty sandbox for one script. Eve opens its own sandboxes only for a chat session, and a script has none.
 * No team files, credentials or server environment variables go in. The sandbox ends by itself if this process dies.
 */
export function openScriptSandbox(options: OpenOptions): Promise<SandboxLike> {
  return process.env.VERCEL ? openVercel(options) : openDocker(options);
}

async function openVercel({ timeoutMs, allowNetwork = true, signal }: OpenOptions): Promise<SandboxLike> {
  const box = await Sandbox.create({
    image: VERCEL_WORKSPACE_IMAGE,
    timeout: timeoutMs + 60_000,
    persistent: false,
    resources: { vcpus: 1 },
    ...(allowNetwork ? {} : { networkPolicy: "deny-all" as const }),
    signal,
  });
  return {
    writeFiles: (files, options) => box.writeFiles(files, options),
    async run({ command, ...options }) {
      const result = await box.runCommand({ cmd: "/bin/bash", args: [...SHELL, command], ...options });
      return { exitCode: result.exitCode, stdout: await result.stdout(), stderr: await result.stderr() };
    },
    delete: () => box.delete({ signal: AbortSignal.timeout(CLOSE_TIMEOUT_MS) }),
  };
}

async function openDocker({ timeoutMs, allowNetwork = true, signal }: OpenOptions): Promise<SandboxLike> {
  const started = await docker([
    "run", "--detach", "--rm", "--label", "waka.event-script=1", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
    "--cpus", "1", "--memory", "1g", "--pids-limit", "256", ...(allowNetwork ? [] : ["--network", "none"]),
    "--entrypoint", "/bin/sleep", dockerImage(), String(Math.ceil(timeoutMs / 1000) + 60),
  ], { signal });
  const id = started.stdout.trim();
  if (started.exitCode !== 0 || !id) throw new Error("Could not start the script container: " + started.stderr);
  return {
    async writeFiles(files, options) {
      for (const { path, content } of files) {
        const command = 'mkdir -p "$(dirname "$1")" && cat >"$1"';
        const written = await docker(["exec", "-i", id, "/bin/sh", "-c", command, "sh", path], { input: content, ...options });
        if (written.exitCode !== 0) throw new Error("Could not write to the script container: " + written.stderr);
      }
    },
    run: ({ command, env, signal }) => docker([
      "exec", ...Object.entries(env).flatMap(([name, value]) => ["--env", name + "=" + value]), id, "/bin/bash", ...SHELL, command,
    ], { signal }),
    delete: () => docker(["rm", "--force", id], { signal: AbortSignal.timeout(CLOSE_TIMEOUT_MS) }),
  };
}

function docker(args: string[], { input, signal }: { input?: string; signal: AbortSignal }) {
  return new Promise<{ exitCode: number; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.env.EVE_DOCKER_PATH?.trim() || "docker", args, { signal, stdio: "pipe" });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => resolve({
      exitCode: code ?? 1, stdout: Buffer.concat(stdout).toString("utf8"), stderr: Buffer.concat(stderr).toString("utf8"),
    }));
    // The exit code reports a command that stops reading its input.
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}
