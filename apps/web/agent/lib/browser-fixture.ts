import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { TestContext } from "node:test";
import { db, tables, webThreadId } from "@waka/db";
import { eq } from "drizzle-orm";

import { BROWSER_BINARY } from "./browser-runtime";
import { slackWorkspace } from "./slack-room-fixture";
import { memberAuth } from "./whatsapp-auth";

const FAKE = resolve(import.meta.dirname, "../../../../scripts/e2e/fake-browser.mjs");
export const FORM = "https://shop.example/contact";

/** A chat with the cloud browser: the real tools, a real database, and scripts/e2e/fake-browser.mjs instead of the browser. */
export async function browserSetup(t: TestContext, flag?: string) {
  const f = await slackWorkspace(t);
  process.env.WAKA_FLAG_CLOUD_BROWSER = flag ?? `someone-else, ${f.orgId}`;
  const switchBrowser = (cloudBrowserEnabled: boolean) => db.update(tables.organization).set({ cloudBrowserEnabled }).where(eq(tables.organization.id, f.orgId));
  await switchBrowser(true);
  const state = join(f.directory, "browser.json");
  const inMemory = (path: string) => path.replaceAll("/dev/shm", f.directory);
  /** Every command the tools ran in the sandbox. */
  const commands: string[] = [];
  const sandbox = {
    async run({ command }: { command: string }) {
      commands.push(command);
      const { status, stdout, stderr } = spawnSync("bash", ["-c", inMemory(command.replaceAll(BROWSER_BINARY, FAKE))],
        { encoding: "utf8", env: { ...process.env, WAKA_FAKE_BROWSER_STATE: state } });
      return { exitCode: status, stdout, stderr };
    },
    readBinaryFile: async () => Buffer.from("jpeg"),
    readTextFile: async ({ path }: { path: string }) => existsSync(inMemory(path)) ? readFileSync(inMemory(path), "utf8") : null,
    writeTextFile: async ({ path, content }: { path: string; content: string }) => writeFileSync(inMemory(path), content),
    removePath: async ({ path }: { path: string }) => rmSync(inMemory(path), { force: true }),
  };
  const withBrowser = <T extends object>(ctx: T) => Object.assign(ctx, { getSandbox: async () => sandbox });
  const web = withBrowser(f.makeContext("CROOM"));
  web.session.auth.current = web.session.auth.initiator =
    memberAuth("waka-web", f, { webThreadId: webThreadId(f.memberId) });
  const page = () => existsSync(state) ? JSON.parse(readFileSync(state, "utf8")) : null;
  /** The website changes by itself, or null: the sandbox stopped and its browser is gone. */
  const change = (next: object | null) => next ? writeFileSync(state, JSON.stringify({ ...page(), ...next })) : rmSync(state);
  const call = (tool: { execute?: unknown }, input: object, ctx: unknown = web) =>
    (tool.execute as (input: unknown, ctx: unknown) => Promise<Record<string, unknown>>)(input, { ...ctx as object, callId: "read" });
  return { f, web, withBrowser, switchBrowser, page, change, call, commands };
}
export const browse = { effect: "browse", description: "Open the shop" };
