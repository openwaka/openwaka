import { spawn } from "node:child_process";
import { Writable } from "node:stream";
import { Sandbox } from "@vercel/sandbox";

import { VERCEL_WORKSPACE_IMAGE } from "../sandbox";

export type SandboxLike = {
  writeFiles(files: { path: string; content: string }[], options: { signal: AbortSignal }): Promise<unknown>;
  run(options: { command: string; env: Record<string, string>; signal: AbortSignal }): Promise<{ exitCode: number; stdout: string; stderr: string }>;
  delete(): Promise<unknown>;
};
type OpenOptions = { timeoutMs: number; allowNetwork?: boolean; signal: AbortSignal };

/** Eve's default Docker image, with the same overrides. It is already present wherever the chat sandbox runs. */
export const dockerImage = () => "ghcr.io/vercel/eve:" + (process.env.EVE_SANDBOX_IMAGE_TAG?.trim() || "dockerfile-8859ed401f25");
const SHELL = ["--noprofile", "--norc", "-c"];
const CLOSE_TIMEOUT_MS = 30_000;
// The script wrapper normally returns at most 32,004 bytes of output and 4,000 bytes of diagnostics.
const MAX_COMMAND_BYTES = 64 * 1024;

export class ScriptOutputLimitError extends Error {
  constructor() {
    super("Script output exceeded 64 KiB and was truncated. Reduce the output and try again.");
  }
}

/** Bound the transport before decoding, keeping the two streams separate. */
class CommandOutput {
  private readonly buffers = { stdout: Buffer.alloc(MAX_COMMAND_BYTES), stderr: Buffer.alloc(MAX_COMMAND_BYTES) };
  private readonly sizes = { stdout: 0, stderr: 0 };

  append(stream: "stdout" | "stderr", data: Buffer) {
    const size = data.length;
    if (this.sizes.stdout + this.sizes.stderr + size > MAX_COMMAND_BYTES) return false;
    data.copy(this.buffers[stream], this.sizes[stream]);
    this.sizes[stream] += size;
    return true;
  }

  result(exitCode: number) {
    return {
      exitCode,
      stdout: this.buffers.stdout.toString("utf8", 0, this.sizes.stdout),
      stderr: this.buffers.stderr.toString("utf8", 0, this.sizes.stderr),
    };
  }
}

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
    async run({ command, env, signal }) {
      // Keep the command attached: the SDK starts it once and can resume interrupted logs.
      // It also caches the output, so abort the request itself as soon as the two streams exceed the limit.
      const overflow = new AbortController();
      let bytes = 0;
      const counter = new Writable({
        write(chunk: Buffer, _encoding, done) {
          bytes += chunk.length;
          if (bytes > MAX_COMMAND_BYTES && !overflow.signal.aborted) overflow.abort(new ScriptOutputLimitError());
          done();
        },
      });
      try {
        const result = await box.runCommand({
          cmd: "/bin/bash", args: [...SHELL, command], env, signal: AbortSignal.any([signal, overflow.signal]),
          stdout: counter, stderr: counter,
        });
        overflow.signal.throwIfAborted();
        return { exitCode: result.exitCode, stdout: await result.stdout(), stderr: await result.stderr() };
      } catch (error) {
        throw overflow.signal.reason ?? error;
      }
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
    const output = new CommandOutput();
    let exceeded = false;
    function collect(stream: "stdout" | "stderr", chunk: Buffer) {
      if (exceeded || output.append(stream, chunk)) return;
      exceeded = true;
      child.kill("SIGKILL");
      reject(new ScriptOutputLimitError());
    }
    child.stdout.on("data", (chunk: Buffer) => collect("stdout", chunk));
    child.stderr.on("data", (chunk: Buffer) => collect("stderr", chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      if (!exceeded) resolve(output.result(code ?? 1));
    });
    // The exit code reports a command that stops reading its input.
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}
