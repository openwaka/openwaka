import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { protocol, webSession } from "./fixture";
import { refused, skillDenied, tool } from "./tools";

export default defineEval<typeof config>({
  description: "Canonical send paths, strict publication and streamed file limits.",
  tags: ["user-cases-protocol", "user-cases-core"],
  timeoutMs: 120_000,
  async test(t) {
    await protocol(t, async f => {
      const { workspaceUpload, resolveChatFile } = await import("../../agent/lib/whatsapp-files");
      const { publishDocTool } = await import("../../agent/tools/docs");
      const actor = await f.member(), session = await webSession(actor);
      const docker = (...args: string[]) => promisify(execFile)("docker", args, { timeout: 15000 });
      const { stdout } = await docker("run", "-d", "--rm", "--network=none", "--pull=never", "--user=0",
        "--entrypoint=sh", "ghcr.io/vercel/eve:dockerfile-8859ed401f25", "-c", "sleep 120");
      const container = stdout.trim();
      try {
        const shell = async (command: string) => docker("exec", container, "sh", "-c", command);
        await shell("mkdir -p /workspace /tmp/outside && cd /workspace && printf report > draft.md && " +
          "ln -s draft.md link.md && printf private > /tmp/outside/other.md && ln -s /tmp/outside external && touch empty.md");
        const sandbox = {
          async run({ command }: { command: string }) {
            try { return { exitCode: 0, stdout: (await shell(command)).stdout }; }
            catch (e) {
              if ((e as { code: number }).code === 1) return { exitCode: 1, stdout: "" };
              throw e;
            }
          },
          async readFile({ path }: { path: string }) {
            return new Response((await docker("exec", container, "cat", path)).stdout).body;
          },
        };
        const resolve = (path: string) => resolveChatFile(sandbox as never, path, "/workspace", f.signal);
        const publish = (markdownPath: string) => tool(f, session, publishDocTool(), { markdownPath, title: "Review" }, undefined,
          { getSandbox: async () => sandbox }).execute();
        f.check(await resolve("folder/../draft.md"), "harmless normalization", "/workspace/draft.md");
        f.check((await publish("folder/../draft.md")).version, "regular source published", 1);
        f.check(await resolve("link.md"), "send follows contained symlink", "/workspace/draft.md");
        f.check(await refused(() => publish("link.md"), /missing or unreadable/), "publication rejects symlink");
        for (const [n, path] of ["bad\0name.md", "../tmp/outside/other.md", "external/other.md"].entries()) {
          f.check(await refused(() => resolve(path), /workspace/), "unsafe send path " + n);
          f.check(await refused(() => publish(path), /workspace|\.md file|invalid|Markdown/i), "unsafe publication " + n);
        }
        f.check(await refused(() => workspaceUpload(sandbox as never, "/workspace/empty.md"), /empty/), "empty stream");
        const upload = (bytes: number) => workspaceUpload({ readFile: async () => new ReadableStream({
          pull(controller) {
            if (!bytes) return controller.close();
            const part = Math.min(bytes, 65536);
            bytes -= part;
            controller.enqueue(new Uint8Array(part));
          },
        }) } as never, "/workspace/report.bin");
        const limit = 25 * 1024 ** 2;
        f.check((await upload(limit)).data.length, "25 MiB accepted", limit);
        f.check(await refused(() => upload(limit + 1), /25 MB/), "one excess byte refused");
        f.check(await skillDenied(f, session), "wrapped team skill write refused");
        await shell("test ! -e /team/skills/review/SKILL.md");
        f.check((await f.sql('SELECT 1 FROM doc WHERE "organizationId"=$1', actor.orgId)).length, "only one publication", 1);
      } finally { await docker("rm", "-f", container); }
    });
  },
});
