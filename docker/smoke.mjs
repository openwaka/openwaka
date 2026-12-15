#!/usr/bin/env node
// Check a running Docker Compose stack (docker/docker-compose.yaml) without a model: the app and the agent answer, an
// account can sign up, an uploaded file comes back from the bundled storage (on a new stack, where the account creates
// the team), and the sandbox daemon holds the agent's template with the workspace packages installed.
// See docs/deploy/docker.md.
//
// Usage: node docker/smoke.mjs [--origin http://localhost:3000] [--wait 1800] [--base-sandbox]
//   --wait          Seconds to wait for the first start, which installs the sandbox packages.
//   --base-sandbox  The stack runs with WAKA_E2E_BASE_SANDBOX=1 (no packages in the template): skip the package check.
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: { origin: { type: "string" }, wait: { type: "string" }, "base-sandbox": { type: "boolean" } },
});
const origin = (values.origin ?? "http://localhost:3000").replace(/\/$/, "");
const waitSeconds = Number(values.wait ?? 1800);
const composeDir = new URL(".", import.meta.url);
const SANDBOX_DOCKER = ["docker", "--host=unix:///run/waka-sandbox/docker.sock"];

function pass(message) {
  console.log(`ok   ${message}`);
}

function fail(message) {
  console.error(`FAIL ${message}`);
  process.exit(1);
}

/** Run a command in a service of this stack and return its output. */
function inService(service, command) {
  const result = spawnSync("docker", ["compose", "exec", "-T", service, ...command], { cwd: composeDir, encoding: "utf8" });
  if (result.status !== 0) fail(`${command.join(" ")} in ${service}: ${result.stderr || result.stdout || result.error?.message}`);
  return result.stdout.trim();
}

async function waitForAgent() {
  const deadline = Date.now() + waitSeconds * 1000;
  for (;;) {
    try {
      if ((await fetch(`${origin}/eve/v1/health`)).ok) return;
    } catch {
      // The server is not listening yet.
    }
    if (Date.now() > deadline) fail(`the agent did not answer at ${origin}/eve/v1/health within ${waitSeconds}s (docker compose logs web)`);
    await new Promise((resolve) => setTimeout(resolve, 5000));
  }
}

await waitForAgent();
pass("the agent answers /eve/v1/health");

const login = await fetch(`${origin}/login`);
if (login.status !== 200) fail(`/login answered ${login.status}`);
pass("the sign-in page loads");

// Password sign-up is on while RESEND_API_KEY is unset.
const email = `smoke.${randomUUID()}@example.com`;
const signUp = await fetch(`${origin}/api/auth/sign-up/email`, {
  method: "POST",
  headers: { "content-type": "application/json", origin },
  body: JSON.stringify({ name: "Docker Smoke", email, password: randomUUID() }),
});
if (!signUp.ok) fail(`sign-up answered ${signUp.status}: ${await signUp.text()}`);
const cookie = signUp.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
const context = await (await fetch(`${origin}/api/me/context`, { headers: { cookie } })).json();
pass("an account signs up");

// The console creates the Default team after the first sign-in (apps/web/lib/auth/after-sign-in.ts). Do the same.
let orgId = context.orgId;
if (!orgId && context.canCreateTeam) {
  const created = await fetch(`${origin}/api/auth/organization/create`, {
    method: "POST",
    headers: { cookie, origin, "content-type": "application/json" },
    body: JSON.stringify({ name: "Default", slug: `default-${randomUUID().slice(0, 8)}` }),
  });
  if (!created.ok) fail(`creating the first team answered ${created.status}: ${await created.text()}`);
  orgId = (await created.json()).id;
  pass("the first account creates the team");
}

if (orgId) {
  const bytes = Buffer.from(`OpenWaka Docker smoke ${randomUUID()} 文件\n`);
  const upload = await fetch(
    `${origin}/api/orgs/${orgId}/uploads?upload=${randomUUID()}&part=0&parts=1&name=${encodeURIComponent("smoke 文件.txt")}&type=text/plain`,
    { method: "POST", headers: { cookie, origin, "content-type": "application/octet-stream" }, body: bytes },
  );
  if (!upload.ok) fail(`the upload answered ${upload.status}: ${await upload.text()}`);
  const stored = await fetch(new URL((await upload.json()).url, origin), { headers: { cookie } });
  if (!stored.ok || !Buffer.from(await stored.arrayBuffer()).equals(bytes)) fail(`the uploaded file did not come back intact (${stored.status})`);
  pass("an uploaded file is stored and read back");
} else {
  // A deployment hosts one team: later accounts join it by invitation.
  console.log("skip the upload check: this deployment already has a team, and the new account is not in it");
}

const templates = inService("sandbox", [...SANDBOX_DOCKER, "image", "ls", "--format", "{{.Repository}}:{{.Tag}}", "eve-sandbox-template"])
  .split("\n")
  .filter(Boolean);
if (templates.length === 0) fail("the sandbox daemon has no eve-sandbox-template image");
pass(`the sandbox daemon holds the agent's template (${templates[0]})`);

if (!values["base-sandbox"]) {
  // What prepareWorkspaceSandbox (apps/web/agent/sandbox.ts) installs: one check per installer.
  const check = "soffice --version && python3 -c 'import pptx, pdfplumber' && node -e \"require('/node_modules/docx')\" && pnpm --version";
  inService("sandbox", [...SANDBOX_DOCKER, "run", "--rm", "--entrypoint", "/bin/sh", templates[0], "-c", check]);
  pass("the template has the workspace packages");
}

console.log("\nThe stack works. A chat turn also needs AI_GATEWAY_API_KEY in docker/.env.");
