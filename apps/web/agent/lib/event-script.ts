import { logEvent } from "../../lib/event-log";
import { openScriptSandbox, type SandboxLike, ScriptOutputLimitError } from "./script-sandbox";

export const EVENT_SCRIPT_TIMEOUT_MS = 10 * 60_000;
export const MAX_SCRIPT_OUTPUT_CHARS = 8_000;
const MAX_ERROR_CHARS = 1_000;

const DIRECTORY = "/tmp/event-script";
const SCRIPT = DIRECTORY + "/handler.py";
const EVENT = DIRECTORY + "/event.json";
// Constant text: the script and the event only ever travel as file contents. Output goes through size-limited files,
// so a script that prints without end cannot fill this process's memory.
const COMMAND = [
  "ulimit -f 65536",
  `python3 -I -B ${SCRIPT} ${EVENT} < ${EVENT} > ${DIRECTORY}/stdout 2> ${DIRECTORY}/stderr`,
  "code=$?",
  `head -c ${(MAX_SCRIPT_OUTPUT_CHARS + 1) * 4} ${DIRECTORY}/stdout`,
  `tail -c ${MAX_ERROR_CHARS * 4} ${DIRECTORY}/stderr >&2`,
  "exit $code",
].join("\n");

export type EventScriptResult =
  | { ok: true; timedOut: false; unavailable?: false; exitCode: 0; output: string | null; stderr: string; error?: undefined }
  | { ok: false; timedOut: boolean; unavailable: boolean; exitCode: number | null; output: null; error: string };

/** Postgres rejects NUL, and terminal control codes have no meaning in a chat message. */
function clean(text: string) {
  return text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").replace(/\r\n?/g, "\n")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "").trim();
}

function clip(text: string, limit: number) {
  return text.length <= limit ? text : text.slice(0, limit - 1).replace(/[\ud800-\udbff]$/, "") + "…";
}

function duration(ms: number) {
  const [count, unit] = ms >= 60_000 ? [ms / 60_000, "minute"] : [ms / 1000, "second"];
  return +count.toFixed(1) + " " + unit + (count === 1 ? "" : "s");
}

/** Run one event through a Python script in a fresh sandbox. No model is involved. */
export async function runEventScript(
  { scriptSource, payload, timeoutMs = EVENT_SCRIPT_TIMEOUT_MS, allowNetwork = true, abortSignal }: {
    scriptSource: string; payload: string; timeoutMs?: number; allowNetwork?: boolean; abortSignal?: AbortSignal;
  },
  { openSandbox = openScriptSandbox }: { openSandbox?: (options: { timeoutMs: number; allowNetwork?: boolean; signal: AbortSignal }) => Promise<SandboxLike> } = {},
): Promise<EventScriptResult> {
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), timeoutMs);
  const signal = abortSignal ? AbortSignal.any([deadline.signal, abortSignal]) : deadline.signal;
  // Stop waiting at the deadline even if the provider ignores the signal.
  const stopped = new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  stopped.catch(() => {});
  let opening: Promise<SandboxLike> | undefined;
  let sandbox: SandboxLike | undefined;
  try {
    abortSignal?.throwIfAborted();
    opening = openSandbox({ timeoutMs, allowNetwork, signal });
    sandbox = await Promise.race([opening, stopped]);
    await Promise.race([sandbox.writeFiles([{ path: SCRIPT, content: scriptSource }, { path: EVENT, content: payload }], { signal }), stopped]);
    const { exitCode, stdout, stderr } = await Promise.race([sandbox.run({
      command: COMMAND, env: { WAKA_EVENT_PAYLOAD_FILE: EVENT, PYTHONDONTWRITEBYTECODE: "1" }, signal,
    }), stopped]);
    // The end of a Python traceback names the error.
    const diagnostics = clean(stderr).slice(-MAX_ERROR_CHARS).replace(/^[\udc00-\udfff]/, "");
    if (exitCode !== 0) {
      return { ok: false, timedOut: false, unavailable: false, exitCode, output: null, error: diagnostics || "Script exited with code " + exitCode + "." };
    }
    return { ok: true, timedOut: false, exitCode, output: clip(clean(stdout), MAX_SCRIPT_OUTPUT_CHARS) || null, stderr: diagnostics };
  } catch (error) {
    abortSignal?.throwIfAborted();
    if (error instanceof ScriptOutputLimitError) {
      return { ok: false, timedOut: false, unavailable: false, exitCode: null, output: null, error: error.message };
    }
    if (sandbox && deadline.signal.aborted) {
      return { ok: false, timedOut: true, unavailable: false, exitCode: null, output: null, error: "Script timed out after " + duration(timeoutMs) + "." };
    }
    logEvent("sandbox.failed", { reason: "open_failed" }, "ERROR");
    return { ok: false, timedOut: false, unavailable: true, exitCode: null, output: null, error: "The script sandbox is unavailable. Try again later." };
  } finally {
    clearTimeout(timer);
    // A sandbox that opens after the deadline still has to be closed.
    if (sandbox) await sandbox.delete().catch(() => {});
    else void opening?.then(late => late.delete()).catch(() => {});
  }
}
