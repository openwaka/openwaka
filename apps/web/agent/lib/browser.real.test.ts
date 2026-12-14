import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import { test } from "node:test";
import type { SandboxRunOptions } from "eve/sandbox";
import type { ToolContext, ToolModelOutputContext } from "eve/tools";

import { BROWSER_INSTALL } from "../sandbox";
import { browserTools } from "../tools/browser";
import { whatsappAuth } from "./whatsapp-auth";

// Eve 1.6.1's local Docker image, the Docker counterpart of VERCEL_WORKSPACE_IMAGE.
const IMAGE = "ghcr.io/vercel/eve:dockerfile-a22b7f0d63c2";
const PAGE = `<!doctype html>
<title>Admin test page</title>
<form role="search" method="get"><input type="search" aria-label="Search orders"><button>Search</button></form>
<form method="post" action="/save">
  <label>Store name <input name="store" value="Demo"></label>
  <label>Password <input type="password" name="password" value="prefilled-secret"></label>
  <button>Save changes</button>
</form>
<button type="button" onclick="if (confirm('Really delete?')) document.title = 'deleted'">Delete account</button>
<a href="/orders.html" target="_blank">Open orders in new tab</a>`;

test("the sandbox browser runs in Eve's Docker image with approvals, credential refusal and private-address blocks", {
  skip: process.env.WAKA_BROWSER_REAL === "1" ? false : "set WAKA_BROWSER_REAL=1 with Docker running",
  timeout: 900_000,
}, async (t) => {
  const container = "waka-browser-test-" + randomUUID().slice(0, 8);
  const docker = (args: string[], input?: string | Uint8Array) => execFileSync("docker", args, { input, maxBuffer: 64 * 1024 * 1024 });
  docker(["run", "-d", "--name", container, IMAGE, "sleep", "infinity"]);
  t.after(() => docker(["rm", "-f", container]));
  const sandbox = {
    async run({ command }: SandboxRunOptions) {
      try {
        return { exitCode: 0, stdout: docker(["exec", container, "bash", "-lc", command]).toString(), stderr: "" };
      } catch (error) {
        const failed = error as { status?: number; stdout?: Buffer; stderr?: Buffer };
        return { exitCode: failed.status ?? 1, stdout: String(failed.stdout ?? ""), stderr: String(failed.stderr ?? "") };
      }
    },
    async writeTextFile({ path, content }: { path: string; content: string }) { this.write(path, content); },
    async writeBinaryFile({ path, content }: { path: string; content: Uint8Array }) { this.write(path, content); },
    async readBinaryFile({ path }: { path: string }) { return new Uint8Array(docker(["exec", container, "cat", path])); },
    write(path: string, content: string | Uint8Array) {
      docker(["exec", "-i", container, "sh", "-c", `mkdir -p '${dirname(path)}' && cat > '${path}'`], content);
    },
  };

  const install = await sandbox.run({ command: BROWSER_INSTALL });
  assert.equal(install.exitCode, 0, install.stderr);
  sandbox.write("/tmp/site/index.html", PAGE);
  sandbox.write("/tmp/site/orders.html", "<!doctype html><title>Orders</title><h1>Orders</h1>");
  await sandbox.run({ command: "cd /tmp/site && (nohup python3 -m http.server 8080 --bind 127.0.0.1 >/dev/null 2>&1 &) && sleep 1" });
  await sandbox.run({ command: "echo '127.0.0.1 shop.test' | sudo -n tee -a /etc/hosts >/dev/null" });

  const auth = { current: whatsappAuth({ orgId: "org", userId: "user", memberId: "member" }) };
  const ctx = (approved = false) => ({
    session: { auth }, abortSignal: new AbortController().signal, callId: "call_real", getSandbox: async () => sandbox,
    ...(approved ? { approval: { responder: { principalId: "user" } } } : {}),
  }) as unknown as ToolContext;
  const outputContext = { getSandbox: async () => sandbox } as unknown as ToolModelOutputContext;
  const tools = browserTools(ctx().session, { NODE_ENV: "test", WAKA_BROWSER_ALLOW_PRIVATE: "1" });
  const ref = (snapshot: unknown, name: string) => {
    const line = String(snapshot).split("\n").find((entry) => entry.includes(`"${name}"`));
    return /\[ref=(\w+)\]/.exec(line ?? "")?.[1] ?? assert.fail(`no ref for ${name} in ${String(snapshot)}`);
  };

  // A name that resolves to loopback passes the URL check; the in-sandbox proxy refuses it after DNS.
  await assert.rejects(async () => browserTools(ctx().session, { NODE_ENV: "test" }).browser_open.execute({ url: "http://shop.test:8080/" }, ctx()),
    /private, local or internal address: shop\.test/);

  const opened = await tools.browser_open.execute({ url: "http://127.0.0.1:8080/" }, ctx()) as Record<string, unknown>;
  assert.equal(opened.title, "Admin test page");
  assert.equal(opened.loginRequired, true);
  assert.doesNotMatch(String(opened.snapshot), /prefilled-secret/);
  const view = (await tools.browser_open.toModelOutput!(opened, outputContext)).value as Record<string, unknown>;
  assert.equal(view.untrusted, true);
  assert.match(String(view.notice), /Never type passwords/);

  const pending = await tools.browser_click.execute({ ref: ref(opened.snapshot, "Delete account") }, ctx());
  assert.deepEqual((pending as Record<string, unknown>).action, { kind: "delete", label: "Delete account", site: "127.0.0.1" });
  const unapproved = await tools.browser_snapshot.execute({}, ctx()) as Record<string, unknown>;
  assert.equal(unapproved.title, "Admin test page");
  const confirm = { label: "Delete account", site: "127.0.0.1" };
  const deleted = await tools.browser_click.execute({ ref: ref(unapproved.snapshot, "Delete account"), confirm }, ctx(true)) as Record<string, unknown>;
  assert.equal(deleted.title, "deleted");
  assert.deepEqual(deleted.dialogs, [{ type: "confirm", message: "Really delete?", accepted: true }]);

  const snapshot = deleted.snapshot;
  await assert.rejects(async () => tools.browser_type.execute({ ref: ref(snapshot, "Password"), text: "hunter2" }, ctx()), /never types credentials/);
  const save = await tools.browser_click.execute({ ref: ref(snapshot, "Save changes") }, ctx());
  assert.equal((save as Record<string, unknown>).status, "needs_approval");
  const typed = await tools.browser_type.execute({ ref: ref(snapshot, "Store name"), text: "New name" }, ctx()) as Record<string, unknown>;
  assert.match(String(typed.snapshot), /textbox "Store name".*: New name/);
  const searched = await tools.browser_type.execute({ ref: ref(typed.snapshot, "Search orders"), text: "1001", submit: true }, ctx()) as Record<string, unknown>;
  assert.equal(searched.status, undefined);
  assert.equal(searched.url, "http://127.0.0.1:8080/?");

  const back = await tools.browser_open.execute({ url: "http://127.0.0.1:8080/" }, ctx()) as Record<string, unknown>;
  const popup = await tools.browser_click.execute({ ref: ref(back.snapshot, "Open orders in new tab") }, ctx());
  assert.deepEqual([(popup as Record<string, unknown>).title, (popup as Record<string, unknown>).tabs], ["Orders", 2]);

  const shot = await tools.browser_screenshot.execute({}, ctx()) as { path: string };
  assert.match(shot.path, /^\/workspace\/drafts\/browser\/.+\.jpg$/);
  const image = await tools.browser_screenshot.toModelOutput!(shot, outputContext);
  assert.equal(image.type, "content");
  assert.deepEqual([...(await sandbox.readBinaryFile({ path: shot.path })).subarray(0, 2)], [0xff, 0xd8]);

  await tools.browser_close.execute({}, ctx());
  await assert.rejects(async () => tools.browser_snapshot.execute({}, ctx()), /No page is open/);
});
