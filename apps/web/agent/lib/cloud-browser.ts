import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import browser from "@eve/agent-browser";
import * as official from "@eve/agent-browser/tools";
import { defineTool, toolOutput, toolOutputPart, type ToolContext, type ToolModelOutput } from "eve/tools";
import { z } from "zod";

import { isCloudBrowserEnabled } from "../../lib/api/team-settings";
import { inferApprovalLocale } from "@waka/protocol/approval-copy";
import { captureProductEvent } from "../../lib/analytics/product-server";
import { readLiveBrowser, saveLiveBrowser, type LiveBrowser } from "../../lib/browser-live";
import { hasBrowserSignIn, openBrowserSignIn, refreshBrowserSignIn, saveBrowserSignIn, type SignInOwner } from "../../lib/browser-sign-in";
import { logEvent } from "../../lib/event-log";
import { liveBrowserAddress } from "./browser-address";
import { ASK_FIRST, SIGN_IN_FILE } from "./browser-guard";
import { BROWSER_BINARY } from "./browser-runtime";
import { browserRoom, ownScheduledRun, teamAudience } from "./chat-audience";
import { memberLocale } from "./connector-sign-in";
import { filledIn, pageElements, pageWords } from "./page-elements";
import { agentActor, agentDimensions } from "./product-events";
import { claimReview, reviewedApproval } from "./reviewed-change";
import { isUnattended, parseToolInput, requireMember, type MemberAuth } from "./tool-support";
import { websitePrompt } from "./website-approval-copy";
import { shellQuote } from "./workspace";

const SESSION = "waka";
const SCREENSHOT = "/dev/shm/waka-screenshot.jpg";
const SNAPSHOT_CHARS = 24_000;

// Setting the options here, without mounting the extension, keeps its other tools and instructions out of the agent:
// it has only what `subagents/browser/tools` lists.
browser({ autoInstall: false, binary: BROWSER_BINARY, session: SESSION, contentBoundaries: true });

export type BrowserContext = Pick<ToolContext, "session" | "abortSignal" | "getSandbox">;
type Output = Record<string, unknown> & { _boundary?: { nonce: string; origin: string } };

/**
 * The person a browser step runs for. Checked again on every call, with the same room rule as connected accounts.
 * `signIns` says whose saved sign-ins the run may save and use: the person's, in their own one-to-one chat with Waka and
 * in a scheduled task they created that reports to them alone. Not in a run that an event from outside started.
 */
export async function browserMember(auth: MemberAuth) {
  const { orgId, userId } = await requireMember(auth);
  const { teamAllowed, audience } = await browserRoom(auth);
  if (!teamAllowed || !teamAudience(audience) || !await isCloudBrowserEnabled(orgId)) {
    throw new Error("The cloud browser is not available in this chat.");
  }
  const own = !auth.current!.attributes.scheduledOccurrenceId || ownScheduledRun(auth);
  const signIns: SignInOwner | null = userId && audience === "direct" && own ? { organizationId: orgId, userId } : null;
  return { organizationId: orgId, userId, signIns };
}

const omit = <T extends object>(value: T, ...keys: string[]) => Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key))) as Partial<T>;

const UNREACHABLE = "The browser cannot reach this address. Private addresses are never reachable. After the person used the browser, "
  + "it reaches only the sites they opened then. If the task needs another site, call browser_hand_over so they can open it.";

/** Runs one official tool and keeps the fields the model needs. */
async function run(name: keyof typeof official, input: Record<string, unknown>, ctx: BrowserContext): Promise<Output> {
  const output = await (official[name].execute!(input as never, ctx as ToolContext) as Promise<Output>).catch((error: Error) => {
    throw /ERR_TUNNEL_CONNECTION_FAILED/.test(error.message) ? new Error(UNREACHABLE) : error;
  });
  return omit(output, "lifecycle", "refs", "removedRefs", "targetId", "origin");
}

/**
 * Asks the browser's guard (browser-guard.ts) for its state, to take control back from the person, to let the agent act
 * for them on one site, or to load or collect sign-ins through SIGN_IN_FILE.
 */
export async function guard(command: "status" | "release" | "approve" | "load" | "collect", ctx: BrowserContext, site = "") {
  const { stdout, stderr, exitCode } = await (await ctx.getSandbox()).run({ command: `${BROWSER_BINARY} guard ${command} ${shellQuote(site)}`, signal: ctx.abortSignal });
  if (exitCode !== 0) throw new Error("The browser did not answer: " + stderr);
  return JSON.parse(stdout) as { key: string; person: boolean; signedIn: boolean; hosts: string[]; keeps: boolean };
}

/** Whether the person stays signed in to this address and the browser does not have that yet. */
async function toLoad(owner: SignInOwner | null, url: string, ctx: BrowserContext): Promise<boolean> {
  if (!owner || !hostOf(url) || !await hasBrowserSignIn(owner, hostOf(url))) return false;
  // Once the person used the site here, what they did counts, not the older state.
  return !(await guard("status", ctx)).hosts.includes(new URL(url).hostname);
}

async function loadSignIn(owner: SignInOwner, url: string, ctx: BrowserContext): Promise<void> {
  const saved = await openBrowserSignIn(owner, hostOf(url));
  if (!saved) return;
  await (await ctx.getSandbox()).writeTextFile({ path: SIGN_IN_FILE, content: JSON.stringify({ ...saved.state, hosts: saved.allowedHosts, since: saved.since }) });
  await guard("load", ctx);
}

/** `since` is when the person chose to stay signed in. It tells their choices for one site apart. */
type Collected = { site: string; chosen: boolean; hosts: string[]; state: object; since: string };

/**
 * Stores the sign-ins the person chose to keep, and the newest state of the ones used here, as websites renew cookies.
 * If this fails, they only have to sign in again next time.
 */
export async function keepSignIns(ctx: BrowserContext): Promise<void> {
  try {
    if (!(await guard("status", ctx)).keeps) return;
    const { signIns: owner } = await browserMember(ctx.session.auth);
    if (!owner) return;
    await guard("collect", ctx, new Date().toISOString());
    const sandbox = await ctx.getSandbox();
    const collected = await sandbox.readTextFile({ path: SIGN_IN_FILE });
    await sandbox.removePath({ path: SIGN_IN_FILE, force: true });
    for (const { site, chosen, hosts, state, since } of JSON.parse(collected ?? "[]") as Collected[]) {
      if (!chosen) {
        await refreshBrowserSignIn(owner, site, state, since);
        continue;
      }
      await saveBrowserSignIn(owner, site, state, hosts, since);
      const caller = ctx.session.auth.current;
      captureProductEvent("waka_browser_sign_in_changed", agentActor(caller), { ...agentDimensions(caller), action: "saved" });
    }
  } catch {
    logEvent("sandbox.failed", { reason: "sign_in_not_kept" }, "ERROR");
  }
}

/** Lets the requester watch and use this browser. False in a scheduled run, and when this deployment cannot show it. */
export async function shareBrowser(ctx: BrowserContext, waiting?: LiveBrowser["waiting"]): Promise<boolean> {
  const { organizationId: orgId, userId, signIns } = await browserMember(ctx.session.auth);
  if (!userId || isUnattended(ctx.session.auth)) return false;
  const [{ key }, saved] = await Promise.all([guard("status", ctx), readLiveBrowser(ctx.session.id)]);
  // A sandbox that stopped comes back with a new key, and maybe at another address.
  const address = saved?.key === key ? saved.address : await liveBrowserAddress(ctx.session.id, await ctx.getSandbox());
  if (!address) return false;
  return saveLiveBrowser(ctx.session.id, { orgId, userId, address, key, keep: Boolean(signIns), ...(waiting && { waiting }) },
    ctx.session.auth.current?.attributes.webThreadId);
}

/** Keeps what a page says between agent-browser's markers for untrusted content. */
function modelOutput({ image, ...output }: Output): ToolModelOutput {
  const text = official.snapshot.toModelOutput!(output, undefined as never) as ToolModelOutput;
  if (typeof image !== "string" || text.type !== "text") return text;
  return toolOutput.content([toolOutputPart.text(text.value), toolOutputPart.file(image, { mediaType: "image/jpeg" })]);
}

const selector = z.string().regex(/^@e\d+$/).describe("@ref from the latest browser_snapshot, such as @e12.");

function reading<T extends z.ZodRawShape>(description: string, shape: T, execute: (input: z.output<z.ZodObject<T>>, ctx: ToolContext) => Promise<Output>) {
  const inputSchema = z.object(shape).strict();
  return defineTool({
    description, inputSchema,
    async execute(input, ctx) {
      await browserMember(ctx.session.auth);
      return execute(input as z.output<z.ZodObject<T>>, ctx);
    },
    toModelOutput: modelOutput,
  });
}

/** The page as the browser's accessibility tree has it. Scripts in the page cannot change how it is read. */
async function look(ctx: BrowserContext, part?: string) {
  const output = await official.snapshot.execute!({ interactive: true, compact: true, ...(part && { selector: part }) } as never, ctx as ToolContext);
  const { origin, snapshot: text, refs } = output as Output & { origin?: string; snapshot?: string; refs?: Record<string, { role: string; name: string }> };
  return { url: String(origin ?? ""), elements: pageElements(String(text ?? ""), refs ?? {}) };
}

const hostOf = (url: string) => /^https?:/.test(url) && URL.canParse(url) ? new URL(url).host : "";

/** The site the browser is on, or "" when it is empty. */
export const pageHost = async (ctx: BrowserContext) => hostOf((await look(ctx)).url);

const CHANGE = "browser-step-target";
const declared = {
  effect: z.enum(["browse", "changes_something"]).describe("changes_something when this step sends, submits, posts, buys, books, saves, deletes, signs up or changes anything outside this browser."),
  description: z.string().min(1).max(300).describe("What this step does, in one plain line for the person, in the task's language."),
};

const CLOSED = "The browser closed while it waited for the approval, so nothing was done on the website. "
  + "Stop here. Report that in plain words, and that you can start again if the person wants.";

const READ_ONLY = "This scheduled run is signed in as the person, and nobody can approve a step now. It can read and scroll, and open addresses and links "
  + "of the websites they stay signed in to, nothing else. Do not try another way. Report what needs the person, so they can ask for it in their chat.";

/** Where a link leads. A scheduled run opens that address instead of clicking, because a script on the link can do anything. */
async function linkAddress(name: keyof typeof official, input: object, ctx: BrowserContext): Promise<string> {
  if (name === "click" && "selector" in input) {
    const { url, elements } = await look(ctx);
    const isLink = elements.find(({ ref }) => "@" + ref === input.selector)?.role === "link";
    const { value } = isLink ? await run("get_attr", { selector: input.selector, name: "href" }, ctx) : {};
    if (typeof value === "string" && !/^\s*#?\s*$/.test(value) && URL.canParse(value, url)) return new URL(value, url).href;
  }
  throw new Error(READ_ONLY);
}

/**
 * A step that can change something. The model declares whether it does. If so, the requester approves it first, and it
 * runs only while the page is as the card showed it: the address, what the page calls the target, and what is filled in.
 */
function acting<T extends z.ZodRawShape>(name: keyof typeof official, description: string, shape: T) {
  const inputSchema = z.object({ ...shape, ...declared }).strict();
  type Input = z.output<z.ZodObject<T>> & z.output<z.ZodObject<typeof declared>>;
  const parse = (value: unknown) => parseToolInput(inputSchema, value) as Input;
  async function plan(input: Input, ctx: BrowserContext) {
    const url = "url" in input ? String(input.url) : undefined;
    const page = url ? { url, elements: [] } : await look(ctx);
    const target = url ? undefined
      : "selector" in input ? page.elements.find(({ ref }) => "@" + ref === input.selector)
      // A key goes to the focused element, or to the page when nothing has the focus.
      : (await look(ctx, ":focus").catch(() => null))?.elements[0];
    const filled = filledIn(page.elements);
    const seen = [page.url, target && [target.role, target.name], filled, input];
    return {
      site: hostOf(page.url), target, filled,
      // A digest, so what is typed on a website is not stored.
      pin: createHash("sha256").update(JSON.stringify(seen)).digest("hex"),
    };
  }
  return defineTool({
    description, inputSchema,
    approval: reviewedApproval(CHANGE, async (value, ctx) => {
      const input = parse(value);
      const { organizationId, userId } = await browserMember(ctx.session.auth);
      if (input.effect === "browse") return null;
      const { site, target, filled, pin } = await plan(input, ctx);
      if (!site) throw new Error("Open the website first.");
      if ("selector" in input && !target) throw new Error("This element is not on the page. Take a new browser_snapshot.");
      const entered = ["url", "text", "values", "key"].flatMap(key => (input as Record<string, unknown>)[key] ?? []).map(String);
      const locale = inferApprovalLocale(input.description, userId ? await memberLocale(userId) : "en");
      return {
        // A run without a member is a scheduled one, which `reviewedApproval` refuses before it uses the actor.
        actor: { organizationId, userId: userId ?? "" }, pin,
        prompt: websitePrompt({ site, description: input.description, entered, target, filled }, locale, ctx.session.auth.current!.authenticator),
      };
    }),
    async execute(value, ctx) {
      const input = parse(value);
      const { organizationId, userId, signIns } = await browserMember(ctx.session.auth);
      const changes = input.effect === "changes_something";
      // The site the agent may act on from now on, when the browser is signed in.
      let site = "";
      if (changes) {
        const requireApproved = await claimReview(CHANGE, { organizationId, userId: userId ?? "" }, ctx);
        const now = await plan(input, ctx);
        // A sandbox that stopped comes back with an empty browser.
        if (!now.site) throw new Error(CLOSED);
        requireApproved(now.pin);
        site = now.site;
      }
      const unattended = isUnattended(ctx.session.auth);
      let url = "url" in input ? String(input.url) : "";
      if (unattended && !url && (await guard("status", ctx)).signedIn) url = await linkAddress(name, input, ctx);
      if (await toLoad(signIns, url, ctx)) {
        if (!changes && !unattended) throw new Error(ASK_FIRST);
        await loadSignIn(signIns!, url, ctx);
      }
      if (unattended && (await guard("status", ctx)).signedIn) {
        // What a page says could otherwise leave in the address of another website that the browser reaches.
        site = hostOf(url);
        if (!signIns || !await hasBrowserSignIn(signIns, site)) throw new Error(READ_ONLY);
      }
      if (site) await guard("approve", ctx, site);
      const output = await (url ? run("open", { url }, ctx) : run(name, omit(input, "effect", "description"), ctx));
      // Such as example.com, which leads to the www.example.com they signed in to.
      const arrived = url && typeof output.url === "string" ? output.url : "";
      if (hostOf(arrived) !== hostOf(url) && await toLoad(signIns, arrived, ctx)) {
        output.next = `The person stays signed in to ${hostOf(arrived)}. To use that, open this address with browser_open.`;
      }
      if (name === "open") await shareBrowser(ctx).catch(() => logEvent("sandbox.failed", { reason: "live_view_failed" }, "ERROR"));
      return output.dialogOpened ? { ...output, ...await answerDialog(changes, ctx) } : output;
    },
    toModelOutput: modelOutput,
  });
}

/** A page's own "Are you sure?" blocks it until someone answers. Only an approved step confirms it. */
async function answerDialog(approved: boolean, ctx: BrowserContext) {
  const sandbox = await ctx.getSandbox();
  const dialog = async (action: "status" | "accept" | "dismiss") => {
    const { stdout } = await sandbox.run({ command: `${BROWSER_BINARY} --session ${SESSION} --json dialog ${action}`, signal: ctx.abortSignal });
    return (JSON.parse(stdout.trim().split("\n").at(-1) ?? "") as { data?: { hasDialog?: boolean; message?: string } | null }).data;
  };
  const open = await dialog("status");
  if (!open?.hasDialog) return {};
  await dialog(approved ? "accept" : "dismiss");
  return {
    dialog: open.message,
    dialogAnswer: approved ? "confirmed" : "cancelled. If the task needs this step, repeat it with effect changes_something.",
  };
}

export const open = acting("open", "Open a web address.", {
  url: z.url({ protocol: /^https?$/ }),
});

export const snapshot = reading("Read the page: its controls, each with an @ref.", {
  text: z.boolean().optional().describe("Also return the page's text and link addresses."),
  selector: z.string().min(1).optional().describe("CSS selector of the one part to read."),
}, async ({ text, selector: part }, ctx) => {
  const output = await run("snapshot", { interactive: !text, compact: true, includeUrls: Boolean(text), ...(part && { selector: part }) }, ctx);
  const page = String(output.snapshot ?? "");
  return page.length <= SNAPSHOT_CHARS ? output
    : { ...output, snapshot: page.slice(0, SNAPSHOT_CHARS), cut: "The page is longer. Read one part of it with selector." };
});

export const click = acting("click", "Click an element.", { selector });

export const fill = acting("fill", "Replace the text of a field.", { selector, text: z.string() });

export const select = acting("select", "Choose options in a dropdown list.", {
  selector, values: z.array(z.string()).min(1).describe("Option values or labels."),
});

export const press = acting("press", "Press a key where the focus is.", {
  key: z.string().min(1).describe("Such as Enter, Tab or Control+a."),
});

export const scroll = reading("Scroll the page.", {
  direction: z.enum(["up", "down", "left", "right"]).optional(),
  amount: z.number().int().positive().max(20_000).optional().describe("Pixels."),
}, (input, ctx) => run("scroll", input, ctx));

/** Whether a person sees this text on the page, or browser_snapshot shows it. "A|B" asks for either. The page never gets the text. */
async function showsText(text: string, ctx: BrowserContext) {
  // In capitals, because a page that shows its text in capitals turns ß into SS.
  const plain = (value: unknown) => String(value ?? "").replace(/\s+/g, " ").toUpperCase();
  const wanted = text.split("|").map(part => plain(part).trim()).filter(Boolean);
  const has = (shown: unknown) => wanted.some(part => plain(shown).includes(part));
  const { snapshot: page } = await run("snapshot", { interactive: false, compact: true }, ctx);
  if (has(pageWords(String(page ?? "")))) return true;
  // The snapshot lacks what a website hides from screen readers. Not every page has a body, such as an image or frames.
  return has((await run("get_text", { selector: ":root" }, ctx)).text);
}

const WAIT_MS = 10_000;
/** Opening a page already waits for its load event, and some websites never stop making requests. */
const LOAD_MS = 3_500;
/** A page can go quiet before it shows what it loaded. */
const RENDER_MS = 2_000;
/** What the browser answers while a new page is arriving. */
const ARRIVING = /document changed while|target navigated|cannot find context|context was destroyed|element not found: :root\./i;
/** The browser's whole answer when what it waited for did not come. Any other error is a real failure. */
const MISSED = new Set([
  "agent-browser agent_browser_wait_for_selector failed: Wait timed out after 1ms",
  `agent-browser agent_browser_wait_for_load failed: Timed out after ${LOAD_MS}ms waiting for load state 'networkidle'`,
]);

export const wait = reading("Wait for a text, an element or, without input, the page to load. Only when the latest browser_snapshot shows it still loading.", {
  text: z.string().min(1).optional().describe("One short text. A|B waits for either."),
  selector: z.string().min(1).optional().describe("CSS selector."),
}, async ({ text, selector: element }, ctx) => {
  // Short looks, because the browser runs one command at a time: a long one would hold back a click from the same step.
  const there = (): Promise<unknown> => text ? showsText(text, ctx)
    : element ? run("wait_for_selector", { selector: element, waitTimeoutMs: 1 }, ctx)
    : run("wait_for_load", { state: "networkidle", waitTimeoutMs: LOAD_MS }, ctx);
  // Loading is asked once: each time holds the browser for LOAD_MS.
  const loading = !text && !element, start = Date.now(), end = start + (loading ? 0 : WAIT_MS);
  do {
    if (await there().catch((error: Error) => { if (!MISSED.has(error.message) && !ARRIVING.test(error.message)) throw error; })) {
      if (loading) await sleep(Math.max(0, start + RENDER_MS - Date.now()), undefined, { signal: ctx.abortSignal });
      return { ready: true };
    }
    await sleep(500, undefined, { signal: ctx.abortSignal });
  } while (Date.now() < end);
  // A browser that stopped comes back empty.
  if (!hostOf(String((await run("get_url", {}, ctx)).url))) throw new Error("Open the website first.");
  return { ready: false, next: "It did not appear or finish loading in time. Call browser_snapshot next, not this wait again." };
});

export const screenshot = reading("Look at the visible part of the page. Use it when the layout or an image matters.", {}, async (_input, ctx) => {
  const output = omit(await run("screenshot", { path: SCREENSHOT, format: "jpeg", quality: 60 }, ctx), "path", "imageDataUrl");
  const bytes = await (await ctx.getSandbox()).readBinaryFile({ path: SCREENSHOT });
  if (!bytes) throw new Error("The screenshot could not be read.");
  return { ...output, image: Buffer.from(bytes).toString("base64") };
});
