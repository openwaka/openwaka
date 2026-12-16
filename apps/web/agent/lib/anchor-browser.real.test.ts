import assert from "node:assert/strict";
import { test } from "node:test";

import { browserProvider, runAnchorBrowser, type AnchorConfig, type AnchorHandle, type AnchorHandleStore } from "./anchor-browser";
import type { BrowserElement, BrowserRequest } from "./browser";

// Drives a real Anchor Browser session against an inline fixture page. Needs ANCHORBROWSER_API_KEY and internet access.
const enabled = process.env.WAKA_BROWSER_REAL_ANCHOR === "1";

const FIXTURE = "data:text/html," + encodeURIComponent(`<!doctype html><title>Fixture shop</title>
<main>
  <h1>Orders</h1>
  <form role="search" method="get" action="#"><input type="search" name="q" aria-label="Search orders"></form>
  <form method="post" action="#"><label>Password <input type="password" name="password"></label></form>
  <p id="status">Account active</p>
  <button onclick="if (confirm('Delete this account?')) document.getElementById('status').textContent = 'Account deleted'">Delete account</button>
</main>`);

function memoryStore() {
  const saved: { handle: AnchorHandle | null } = { handle: null };
  const store: AnchorHandleStore = {
    load: async () => saved.handle,
    save: async (handle) => { saved.handle = handle; },
    clear: async () => { saved.handle = null; },
  };
  return { store, saved };
}

function refOf(snapshot: string, pattern: RegExp) {
  const line = snapshot.split("\n").find((entry) => pattern.test(entry));
  const ref = line ? /\[ref=(\w+)\]/.exec(line)?.[1] : undefined;
  assert.ok(ref, `no ref for ${pattern} in:\n${snapshot}`);
  return ref;
}

test("the Anchor provider drives a cloud session and ends it", { skip: !enabled && "set WAKA_BROWSER_REAL_ANCHOR=1 and ANCHORBROWSER_API_KEY" }, async () => {
  const provider = browserProvider({ WAKA_BROWSER_PROVIDER: "anchor", ANCHORBROWSER_API_KEY: process.env.ANCHORBROWSER_API_KEY });
  assert.equal(provider?.kind, "anchor");
  const config = (provider as { config: AnchorConfig }).config;
  const { store, saved } = memoryStore();
  const run = (request: BrowserRequest) => runAnchorBrowser(config, store, request);

  try {
    const opened = await run({ action: "open", url: FIXTURE });
    assert.equal(opened.title, "Fixture shop");
    assert.equal(opened.loginRequired, true);
    assert.ok(saved.handle, "the handle is stored");
    const firstSession = saved.handle.id;
    const snapshot = String(opened.snapshot);

    // Refs survive the reconnect between tool calls.
    const deleteRef = refOf(snapshot, /button "Delete account"/);
    const { element } = await run({ action: "describe", ref: deleteRef }) as { element: BrowserElement };
    assert.equal(element.name, "Delete account");
    assert.equal(element.tag, "button");
    assert.equal(element.site, "");

    // Without approval the confirm dialog is dismissed. With approval it is accepted, unless Anchor dismissed it first:
    // the reported outcome must match the page either way.
    const dismissed = await run({ action: "click", ref: deleteRef, expect: element, approved: false });
    assert.deepEqual((dismissed.dialogs as { type: string; accepted: boolean }[]).map((dialog) => [dialog.type, dialog.accepted]), [["confirm", false]]);
    assert.match(String(dismissed.snapshot), /Account active/);
    const again = refOf(String(dismissed.snapshot), /button "Delete account"/);
    const { element: same } = await run({ action: "describe", ref: again }) as { element: BrowserElement };
    const approved = await run({ action: "click", ref: again, expect: same, approved: true });
    const [dialog] = approved.dialogs as { type: string; accepted: boolean }[];
    assert.equal(dialog?.type, "confirm");
    assert.match(String(approved.snapshot), dialog!.accepted ? /Account deleted/ : /Account active/);

    // A ref from an older snapshot that now names another element is refused.
    const stale = saved.handle.snapshot;
    saved.handle = { ...saved.handle, snapshot: stale.replace('button "Delete account"', 'button "Something else"') };
    await assert.rejects(run({ action: "describe", ref: again }), /page changed since the last snapshot/);
    saved.handle = { ...saved.handle, snapshot: stale };

    // Typed passwords are masked in snapshots.
    const passwordRef = refOf(stale, /textbox "Password"/);
    const { element: password } = await run({ action: "describe", ref: passwordRef }) as { element: BrowserElement };
    assert.equal(password.type, "password");
    const typed = await run({ action: "type", ref: passwordRef, expect: password, approved: false, text: "hunter2-secret", submit: false });
    assert.doesNotMatch(String(typed.snapshot), /hunter2-secret/);
    assert.match(String(typed.snapshot), /\*{8}/);

    const shot = await run({ action: "screenshot" });
    assert.ok(Buffer.from(String(shot.image), "base64").subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])), "a JPEG");

    assert.deepEqual(await run({ action: "close" }), { closed: true, dialogs: [], blocked: [] });
    assert.equal(saved.handle, null);
    const ended = await fetch(`https://api.anchorbrowser.io/v1/sessions/${firstSession}`, { headers: { "anchor-api-key": config.apiKey } });
    const status = ended.ok ? ((await ended.json()) as { data?: { status?: string } }).data?.status : String(ended.status);
    assert.notEqual(status, "running", "the session ended");
    await assert.rejects(run({ action: "snapshot" }), /No page is open/);
  } finally {
    await run({ action: "close" }).catch(() => {});
  }
});

// A third-party page behind Cloudflare's bot check. The default session (WAKA_ANCHOR_PRESET=basic) stays on
// "Just a moment..."; the default stealth preset should reach the sign-in form. Depends on Shopify's live site.
test("the stealth preset opens a page behind a bot check", { skip: !enabled && "set WAKA_BROWSER_REAL_ANCHOR=1 and ANCHORBROWSER_API_KEY" }, async () => {
  const provider = browserProvider({ WAKA_BROWSER_PROVIDER: "anchor", ANCHORBROWSER_API_KEY: process.env.ANCHORBROWSER_API_KEY });
  const config = (provider as { config: AnchorConfig }).config;
  assert.equal(config.preset, "stealth");
  const { store } = memoryStore();
  try {
    const opened = await runAnchorBrowser(config, store, { action: "open", url: "https://accounts.shopify.com/store-login" });
    assert.equal(opened.botCheck, undefined, "no bot check left");
    assert.match(String(opened.title), /Log in/);
    assert.match(String(opened.snapshot), /Email/);
  } finally {
    await runAnchorBrowser(config, store, { action: "close" }).catch(() => {});
  }
});
