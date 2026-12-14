import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BLOCKED_SUBNETS } from "@waka/connector-client/mcp";
import type { SandboxRunOptions } from "eve/sandbox";
import type { ToolContext, ToolModelOutputContext } from "eve/tools";

import { BROWSER_DRIVER_SHA256, BROWSER_INSTALL } from "../sandbox";
import dynamicBrowser, { browserTools } from "../tools/browser";
import {
  browserPrompt, browserUrl, clickRisk, sameAction, secretField, secretText, typeRisk, type BrowserElement,
} from "./browser";
import { BROWSER_DRIVER } from "./browser-driver";
import { memberAuth, whatsappAuth } from "./whatsapp-auth";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { dynamicEvaluate } = requireEve("#dynamic/definition.js");

const SCHEDULED_DENIAL = "This action needs approval. Ask the person to request it in their WhatsApp chat.";
const env: NodeJS.ProcessEnv = { NODE_ENV: "test" };
const postForm = { method: "post", action: "/settings", search: false, password: false };

function element(overrides: Partial<BrowserElement> = {}): BrowserElement {
  return {
    role: "button", name: "", tag: "button", type: "", ariaRole: "", text: "", label: "", fieldName: "", autocomplete: "",
    editable: false, href: "", inDialog: false, site: "admin.example.com", form: null, ...overrides,
  };
}

const button = (name: string, overrides: Partial<BrowserElement> = {}) => element({ name, text: name, ...overrides });
const field = (name: string, overrides: Partial<BrowserElement> = {}) => element({ role: "textbox", tag: "input", name, label: name, ...overrides });

test("the browser opens only public http and https URLs without credentials", () => {
  assert.equal(browserUrl("https://shop.example.com/admin", false).hostname, "shop.example.com");
  assert.equal(browserUrl("http://203.0.114.10/", false).hostname, "203.0.114.10");
  for (const url of [
    "http://localhost:3000/", "http://127.0.0.1/", "http://10.0.0.8/", "http://[::1]/", "http://[::ffff:127.0.0.1]/",
    "http://169.254.169.254/latest/meta-data/", "http://metadata.google.internal/", "http://printer.local/", "http://app.localhost/",
  ]) {
    assert.throws(() => browserUrl(url, false), /Private, local and internal/, url);
  }
  assert.throws(() => browserUrl("file:///etc/passwd", false), /Only http and https/);
  assert.throws(() => browserUrl("javascript:alert(1)", false), /Only http and https/);
  assert.throws(() => browserUrl("chrome://settings", false), /Only http and https/);
  assert.throws(() => browserUrl("https://admin:hunter2@shop.example.com/", false), /credentials/);
  assert.throws(() => browserUrl("shop.example.com", false), /absolute/);
  assert.equal(browserUrl("http://localhost:3000/", true).port, "3000");
});

test("clicks that submit, send, publish, pay, delete or change settings need approval", () => {
  const cases: [BrowserElement, string | null][] = [
    [button("Delete account"), "delete"],
    [button("Yes, remove this user"), "delete"],
    [button("Place order"), "pay"],
    [button("Pay now"), "pay"],
    [button("Send"), "send"],
    [button("Submit"), "submit"],
    [button("Publish post"), "publish"],
    [button("Invite teammates"), "publish"],
    [button("Save changes"), "change"],
    [button("Cancel order"), "change"],
    [button("Sign contract"), "change"],
    [button("Enable two-step login", { role: "checkbox", tag: "input", type: "checkbox", text: "" }), "change"],
    [element({ role: "switch", name: "Email alerts" }), "change"],
    [button("OK", { inDialog: true }), "confirm"],
    [button("Continue", { form: postForm }), "submit"],
    [button("Sign in", { form: { ...postForm, password: true } }), "submit"],
    [button("删除"), "delete"],
    [button("立即购买"), "pay"],
    [button("提交订单"), "submit"],
    [button("发布"), "publish"],
    [button("保存设置"), "change"],
    [button("取消订单"), "change"],
    [button("Excluir conta"), "delete"],
    [button("Finalizar compra"), "pay"],
    [button("Salvar alterações"), "change"],
    [button("Publicar"), "publish"],
    [button("Enviar mensagem"), "send"],
  ];
  for (const [target, kind] of cases) {
    const risk = clickRisk(target);
    assert.equal(risk?.kind ?? null, kind, target.name);
    assert.deepEqual(risk && { label: risk.label, site: risk.site }, { label: target.name, site: "admin.example.com" });
  }
});

test("navigation, search and dismissing do not need approval", () => {
  const safe = [
    element({ role: "link", tag: "a", name: "Order history", href: "https://admin.example.com/orders" }),
    element({ role: "link", tag: "a", name: "Payment methods" }),
    element({ role: "link", tag: "a", name: "Resend code" }),
    button("Search", { form: { ...postForm, method: "get", search: true } }),
    button("Filter", { form: { ...postForm, method: "get" } }),
    button("Cancel"),
    button("Close"),
    button("Next page"),
    button("OK"),
    button("取消"),
    button("关闭"),
    button("Cancelar"),
    button("Show more", { type: "button", form: postForm }),
    element({ role: "checkbox", tag: "input", type: "checkbox", name: "I agree to the terms" }),
    field("Confirm password", { type: "password" }),
    field("Order note", { form: postForm }),
  ];
  for (const target of safe) assert.equal(clickRisk(target), null, target.name);
});

test("pressing Enter needs approval outside search boxes", () => {
  const message = element({ role: "textbox", tag: "div", ariaRole: "textbox", name: "Message", editable: true });
  assert.equal(typeRisk(message, false), null);
  assert.deepEqual(typeRisk(message, true), { kind: "submit", label: "Message", site: "admin.example.com" });
  assert.equal(typeRisk(field("Store name", { form: postForm }), true)?.kind, "submit");
  assert.equal(typeRisk(field("Search orders", { role: "searchbox", type: "search" }), true), null);
  assert.equal(typeRisk(field("Query", { form: { ...postForm, search: true } }), true), null);
  assert.equal(typeRisk(field("Query", { form: { ...postForm, method: "get" } }), true), null);
  assert.equal(typeRisk(field("Query", { form: { ...postForm, method: "get", password: true } }), true)?.kind, "submit");
  assert.equal(typeRisk(field("City", { role: "combobox" }), true), null);
});

test("password, code, key and card fields and secret-shaped text are refused", () => {
  for (const target of [
    field("Password", { type: "password" }),
    field("", { autocomplete: "one-time-code" }),
    field("", { autocomplete: "cc-number" }),
    field("Verification code"),
    field("API key"),
    field("", { fieldName: "userPassword" }),
    field("", { fieldName: "otp_code" }),
    field("PIN"),
    field("验证码"),
    field("登录密码"),
    field("Senha"),
    field("Código de verificação"),
  ]) {
    assert.equal(secretField(target), true, JSON.stringify(target));
  }
  for (const target of [field("Store name"), field("Email"), field("Pinterest page"), field("Search orders")]) {
    assert.equal(secretField(target), false, target.name);
  }
  for (const text of [
    "sk-proj-" + "a".repeat(40), "ghp_" + "b".repeat(36), "AKIA" + "C".repeat(16), "xoxb-" + "123456789012-abcdefghij",
    "eyJ" + "hbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature", "-----BEGIN RSA " + "PRIVATE KEY-----",
  ]) {
    assert.equal(secretText(text), true, text);
  }
  assert.equal(secretText("Spring sale: 20% off all shoes"), false);
  assert.equal(secretText("Ask the task-management team"), false);
});

test("an approval matches only the same label on the same site", () => {
  const target = button("Delete  account");
  assert.equal(sameAction({ label: "Delete account", site: "Admin.Example.com" }, target), true);
  assert.equal(sameAction({ label: "Delete", site: "admin.example.com" }, target), false);
  assert.equal(sameAction({ label: "Delete account", site: "evil.example" }, target), false);
});

test("approval prompts name the action, the site and the typed text in the chat's language", () => {
  const confirm = { label: "Delete account", site: "admin.example.com" };
  assert.equal(browserPrompt({ confirm }), 'In the browser, click "Delete account" on admin.example.com?');
  assert.equal(browserPrompt({ confirm, language: "zh" }), "在浏览器中点击 admin.example.com 上的「Delete account」？");
  assert.equal(browserPrompt({ confirm, language: "pt-BR" }), 'No navegador, clicar em "Delete account" em admin.example.com?');
  const message = { label: "Message", site: "chat.example.com" };
  assert.equal(browserPrompt({ confirm: message, text: "Ship it\non Friday", submit: true }),
    'In the browser, type into "Message" on chat.example.com and press Enter?\n"Ship it on Friday"');
  assert.match(browserPrompt({ confirm: message, text: "Oi", submit: true, language: "pt-BR" }), /e pressionar Enter\?\n"Oi"$/);
  assert.match(browserPrompt({ confirm: message, text: "你好", submit: true, language: "zh" }), /并按回车？\n「你好」$/);
});

type Reply = Record<string, unknown>;

function fakeBrowser(reply: (request: Reply) => Reply) {
  const requests: Reply[] = [];
  const files = new Map<string, string | Uint8Array>();
  const sandbox = {
    async run({ command }: SandboxRunOptions) {
      const match = /^sudo -n -u waka-browser -- node \/opt\/waka-browser\/driver\.mjs '([A-Za-z0-9+/=]+)'$/.exec(command);
      assert.ok(match, command);
      const request = JSON.parse(Buffer.from(match[1]!, "base64").toString("utf8")) as Reply;
      requests.push(request);
      return { exitCode: 0, stdout: JSON.stringify(reply(request)) + "\n", stderr: "" };
    },
    async writeTextFile({ path, content }: { path: string; content: string }) { files.set(path, content); },
    async writeBinaryFile({ path, content }: { path: string; content: Uint8Array }) { files.set(path, content); },
    async readBinaryFile({ path }: { path: string }) { return (files.get(path) as Uint8Array | undefined) ?? null; },
  };
  const outputContext = { getSandbox: async () => sandbox } as unknown as ToolModelOutputContext;
  return { sandbox, requests, files, outputContext, actions: () => requests.map((request) => request.action) };
}

function context(sandbox: object, options: { scheduled?: boolean; approved?: boolean } = {}): ToolContext {
  const identity = options.scheduled ? { orgId: "org", userId: null, memberId: null } : { orgId: "org", userId: "user", memberId: "member" };
  return {
    session: { auth: { current: whatsappAuth(identity, options.scheduled ? { scheduledOccurrenceId: "occ" } : {}) } },
    abortSignal: new AbortController().signal,
    callId: "call_test",
    getSandbox: async () => sandbox,
    ...(options.approved ? { approval: { responder: { principalId: "user" } } } : {}),
  } as unknown as ToolContext;
}

const page = { url: "https://admin.example.com/users", title: "Users", tabs: 1, loginRequired: false, snapshot: "- button \"Delete account\" [ref=e7]", dialogs: [], blocked: [] };

function driver(target: BrowserElement) {
  return (request: Reply) => request.action === "describe" ? { ok: true, result: { element: target } } : { ok: true, result: { ...page, element: target } };
}

test("browser_open checks the URL before the sandbox and marks the page untrusted", async () => {
  const { sandbox, requests, outputContext } = fakeBrowser(() => ({ ok: true, result: { ...page, loginRequired: true, blocked: ["10.0.0.5"] } }));
  const tools = browserTools({ auth: context(sandbox).session.auth }, env);
  await assert.rejects(async () => tools.browser_open.execute({ url: "http://169.254.169.254/" }, context(sandbox)), /Private, local and internal/);
  assert.equal(requests.length, 0);

  const output = await tools.browser_open.execute({ url: "https://admin.example.com/users" }, context(sandbox)) as Reply;
  assert.deepEqual(requests, [{ action: "open", url: "https://admin.example.com/users", allowPrivate: false }]);
  const view = await tools.browser_open.toModelOutput!(output, outputContext);
  assert.equal(view.type, "json");
  const value = view.value as Reply;
  assert.equal(value.untrusted, true);
  assert.equal(value.snapshot, page.snapshot);
  assert.match(String(value.notice), /Never type passwords.*never ask the person for them/);
  assert.match(String(value.notice), /private, local or internal addresses: 10\.0\.0\.5/);

  const local = fakeBrowser(() => ({ ok: true, result: page }));
  await browserTools({ auth: context(local.sandbox).session.auth }, { ...env, WAKA_BROWSER_ALLOW_PRIVATE: "1" })
    .browser_open.execute({ url: "http://localhost:3000/" }, context(local.sandbox));
  assert.equal(local.requests[0]!.allowPrivate, true);
});

test("the browser is offered only when enabled and is neither offered nor run in an unverified Slack room", async (t) => {
  const identity = { orgId: "org", userId: "user", memberId: "member" };
  const direct = { current: whatsappAuth(identity) };
  const slack = { current: memberAuth("waka-slack", identity) };
  const mocked = { ...process.env, WAKA_BROWSER: "" };
  t.mock.property(process, "env", mocked);
  assert.equal(await dynamicEvaluate(dynamicBrowser)({ session: { auth: direct } }), null);
  mocked.WAKA_BROWSER = "1";
  assert.ok(await dynamicEvaluate(dynamicBrowser)({ session: { auth: direct } }));
  assert.equal(await dynamicEvaluate(dynamicBrowser)({ session: { auth: slack } }), null);

  const { sandbox, requests } = fakeBrowser(() => ({ ok: true, result: page }));
  const ctx = { ...context(sandbox), session: { auth: slack } } as unknown as ToolContext;
  await assert.rejects(async () => browserTools(ctx.session, env).browser_open.execute({ url: "https://admin.example.com/" }, ctx),
    /Team resources are unavailable/);
  assert.equal(requests.length, 0);
});

test("a long snapshot is clipped inline and saved whole under drafts/browser", async () => {
  const snapshot = Array.from({ length: 2_000 }, (_, index) => `- link "Item ${index}" [ref=e${index}]`).join("\n");
  const { sandbox, files, outputContext } = fakeBrowser(() => ({ ok: true, result: { ...page, snapshot } }));
  const tools = browserTools({ auth: context(sandbox).session.auth }, env);
  const view = await tools.browser_snapshot.toModelOutput!(await tools.browser_snapshot.execute({}, context(sandbox)) as Reply, outputContext);
  const value = view.value as Reply;
  assert.equal(value.untrusted, true);
  assert.equal(value.snapshotClipped, true);
  assert.ok(String(value.snapshot).length <= 12_000);
  assert.match(String(value.snapshotPath), /^\/workspace\/drafts\/browser\/[0-9a-f-]{36}\.yaml$/);
  assert.equal(files.get(String(value.snapshotPath)), snapshot);
});

test("a risky click returns needs_approval and clicks only after the member approves the same action", async () => {
  const target = button("Delete account");
  const { sandbox, requests, actions } = fakeBrowser(driver(target));
  const tools = browserTools({ auth: context(sandbox).session.auth }, env);
  const click = tools.browser_click;

  const first = await click.execute({ ref: "e7" }, context(sandbox));
  assert.deepEqual(first, {
    status: "needs_approval", action: { kind: "delete", label: "Delete account", site: "admin.example.com" },
    message: (first as Reply).message,
  });
  assert.deepEqual(actions(), ["describe"]);
  const view = await click.toModelOutput!(first as never, fakeBrowser(driver(target)).outputContext);
  assert.equal((view.value as Reply).untrusted, true);

  const policy = click.approval;
  assert.ok(policy && "request" in policy && typeof policy.request === "function" && "prompt" in policy);
  const confirm = { label: "Delete account", site: "admin.example.com" };
  const decide = (toolInput: object, ctx: ToolContext) => policy.request({ session: ctx.session, toolInput } as never);
  assert.equal(await decide({ ref: "e7" }, context(sandbox)), "not-applicable");
  assert.equal(await decide({ ref: "e7", confirm }, context(sandbox)), "user-approval");
  assert.deepEqual(await decide({ ref: "e7", confirm }, context(sandbox, { scheduled: true })), { type: "denied", reason: SCHEDULED_DENIAL });
  assert.equal(typeof policy.prompt === "function" && policy.prompt({ input: { ref: "e7", confirm, language: "zh" }, callId: "call_test" } as never),
    "在浏览器中点击 admin.example.com 上的「Delete account」？");

  await click.execute({ ref: "e7", confirm }, context(sandbox, { approved: true }));
  assert.deepEqual(requests.at(-1), { action: "click", ref: "e7", expect: target, approved: true, allowPrivate: false });

  requests.length = 0;
  await assert.rejects(async () => click.execute({ ref: "e7", confirm: { ...confirm, label: "Keep account" } }, context(sandbox, { approved: true })),
    /no longer shows the approved action/);
  assert.deepEqual(actions(), ["describe"]);
});

test("scheduled runs refuse risky clicks and allow plain navigation", async () => {
  const risky = fakeBrowser(driver(button("Publish post")));
  await assert.rejects(async () => browserTools({ auth: context(risky.sandbox).session.auth }, env)
    .browser_click.execute({ ref: "e3" }, context(risky.sandbox, { scheduled: true })), { message: SCHEDULED_DENIAL });
  assert.deepEqual(risky.actions(), ["describe"]);

  const link = element({ role: "link", tag: "a", name: "Order history" });
  const safe = fakeBrowser(driver(link));
  await browserTools({ auth: context(safe.sandbox).session.auth }, env).browser_click.execute({ ref: "e4" }, context(safe.sandbox, { scheduled: true }));
  assert.deepEqual(safe.requests.at(-1), { action: "click", ref: "e4", expect: link, approved: false, allowPrivate: false });
});

test("browser_type refuses credentials and asks before pressing Enter outside search", async () => {
  const password = fakeBrowser(driver(field("Password", { type: "password", form: postForm })));
  const tools = browserTools({ auth: context(password.sandbox).session.auth }, env);
  await assert.rejects(async () => tools.browser_type.execute({ ref: "e2", text: "hunter2" }, context(password.sandbox)), /never types credentials/);
  assert.deepEqual(password.actions(), ["describe"]);
  await assert.rejects(async () => tools.browser_type.execute({ ref: "e2", text: "ghp_" + "x".repeat(36) }, context(password.sandbox)), /API key, token/);
  assert.deepEqual(password.actions(), ["describe"]);

  const message = element({ role: "textbox", tag: "div", ariaRole: "textbox", name: "Message", editable: true, site: "chat.example.com" });
  const chat = fakeBrowser(driver(message));
  const typing = browserTools({ auth: context(chat.sandbox).session.auth }, env).browser_type;
  await typing.execute({ ref: "e5", text: "Draft" }, context(chat.sandbox));
  assert.deepEqual(chat.requests.at(-1), { action: "type", ref: "e5", text: "Draft", submit: false, expect: message, approved: false, allowPrivate: false });
  const pending = await typing.execute({ ref: "e5", text: "Ship it", submit: true }, context(chat.sandbox));
  assert.equal((pending as Reply).status, "needs_approval");
  assert.equal(chat.requests.at(-1)!.action, "describe");
  const confirm = { label: "Message", site: "chat.example.com" };
  await typing.execute({ ref: "e5", text: "Ship it", submit: true, confirm }, context(chat.sandbox, { approved: true }));
  assert.deepEqual(chat.requests.at(-1), { action: "type", ref: "e5", text: "Ship it", submit: true, expect: message, approved: true, allowPrivate: false });
});

test("a page that changed after describe stops the action", async () => {
  const target = element({ role: "link", tag: "a", name: "Orders" });
  const { sandbox } = fakeBrowser((request) => request.action === "describe"
    ? { ok: true, result: { element: target } }
    : { ok: true, result: { changed: true, element: { ...target, name: "Delete" } } });
  await assert.rejects(async () => browserTools({ auth: context(sandbox).session.auth }, env).browser_click.execute({ ref: "e1" }, context(sandbox)),
    /changed before the action ran/);
});

test("screenshots are saved to the workspace and shown to the model as an image", async () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  const { sandbox, files, outputContext } = fakeBrowser(() => ({ ok: true, result: { ...page, snapshot: undefined, image: jpeg.toString("base64") } }));
  const tool = browserTools({ auth: context(sandbox).session.auth }, env).browser_screenshot;
  const output = await tool.execute({}, context(sandbox)) as { path: string };
  assert.match(output.path, /^\/workspace\/drafts\/browser\/[0-9a-f-]{36}\.jpg$/);
  assert.equal("image" in output, false);
  assert.deepEqual(Buffer.from(files.get(output.path) as Uint8Array), jpeg);
  const view = await tool.toModelOutput!(output, outputContext);
  assert.equal(view.type, "content");
  const [text, image] = view.value as { type: string; text?: string; data?: { data: string }; mediaType?: string }[];
  assert.equal(JSON.parse(text!.text!).untrusted, true);
  assert.deepEqual({ mediaType: image!.mediaType, data: image!.data!.data }, { mediaType: "image/jpeg", data: jpeg.toString("base64") });
});

test("driver errors and a sandbox without the browser reach the model as failures", async () => {
  const failing = fakeBrowser(() => ({ ok: false, error: { code: "blocked_address", message: "The page needs a private, local or internal address: 10.0.0.1" } }));
  await assert.rejects(async () => browserTools({ auth: context(failing.sandbox).session.auth }, env)
    .browser_open.execute({ url: "https://redirects.example/" }, context(failing.sandbox)), /private, local or internal address: 10\.0\.0\.1/);
  const missing = { async run() { return { exitCode: 1, stdout: "", stderr: "sudo: unknown user waka-browser" }; } };
  await assert.rejects(async () => browserTools({ auth: context(missing).session.auth }, env)
    .browser_snapshot.execute({}, context(missing)), /no browser.*start a new chat/);
});

test("the sandbox template installs this driver, which parses and applies the MCP address blocks", () => {
  assert.equal(createHash("sha256").update(BROWSER_DRIVER).digest("hex"), BROWSER_DRIVER_SHA256,
    "update BROWSER_DRIVER_SHA256 in agent/sandbox.ts so Eve rebuilds the sandbox template");
  assert.ok(BROWSER_INSTALL.includes(Buffer.from(BROWSER_DRIVER).toString("base64")));
  assert.match(BROWSER_INSTALL, /useradd --system .*waka-browser/);
  assert.match(BROWSER_INSTALL, /playwright-core install --with-deps --only-shell chromium/);
  assert.ok(BROWSER_DRIVER.includes(JSON.stringify(BLOCKED_SUBNETS)));
  const file = join(mkdtempSync(join(tmpdir(), "waka-browser-")), "driver.mjs");
  writeFileSync(file, BROWSER_DRIVER);
  execFileSync(process.execPath, ["--check", file]);
});
