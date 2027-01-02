import callbackDns from "node:dns";
import dns from "node:dns/promises";
import { syncBuiltinESMExports } from "node:module";

// Only for the local web process the e2e stack starts: a `node --import` preload that sends fetches aimed at external
// services to fake services on this machine:
// - api.dub.co -> the fake Dub collector (fake-dub.mjs, WAKA_E2E_DUB_ORIGIN)
// - api.resend.com -> the fake Resend inbox (fake-email.mjs, WAKA_E2E_RESEND_ORIGIN)
// - codeload.github.com -> the fake GitHub archive download (fake-github.mjs, WAKA_E2E_GITHUB_ORIGIN)
// - slack.com/api, files.slack.com and hooks.slack.com -> the fake Slack Web API (WAKA_E2E_SLACK_ORIGIN)
// - console.neon.tech -> the disposable Site database directory (WAKA_E2E_NEON_ORIGIN)
// - ai-gateway.vercel.sh -> the fake AI Gateway (WAKA_E2E_GATEWAY_ORIGIN)
// - api-sandbox.asaas.com -> the fake Asaas of its spec (WAKA_E2E_ASAAS_ORIGIN). The production host is always refused.
// - sandbox.plaid.com -> the fake Plaid (fake-plaid.mjs, WAKA_E2E_PLAID_ORIGIN)
// The suggested next message in web chat is answered here with "no suggestion", so it neither reaches a model nor counts
// as a model call in another spec. WAKA_E2E_NEXT_STEP=1 lets it through.
// The product code keeps its https addresses. It is in no build output or image; NODE_ENV=production or a target that
// is not local refuses to start.
function localOrigin(name) {
  const value = process.env[name];
  if (!value) return null;
  if (process.env.NODE_ENV === "production") {
    throw new Error(`${name} must never be set in production`);
  }
  const target = new URL(value);
  if (target.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(target.hostname)) {
    throw new Error(`${name} must be a local http origin`);
  }
  return target;
}

const vercel = localOrigin("WAKA_E2E_VERCEL_ORIGIN");
if (vercel) {
  const resolveTxt = dns.resolveTxt;
  dns.resolveTxt = async name => name === "_waka.status.example.test"
    ? (await fetch(new URL("/txt", vercel))).json()
    : resolveTxt(name);
  syncBuiltinESMExports();
}

// Specs save https://example.com as the address of a team's own API, and nothing connects to it. The check that it is a public
// address must not depend on this machine: some proxies answer every name with an address of 198.18.0.0/15, which it refuses.
callbackDns.lookup = new Proxy(callbackDns.lookup, {
  apply(lookup, self, args) {
    const [name, options] = args, callback = args.at(-1), found = { address: "93.184.215.14", family: 4 };
    if (name !== "example.com") return Reflect.apply(lookup, self, args);
    process.nextTick(() => options?.all ? callback(null, [found]) : callback(null, found.address, found.family));
  },
});
syncBuiltinESMExports();

const dub = localOrigin("WAKA_E2E_DUB_ORIGIN");
const resend = localOrigin("WAKA_E2E_RESEND_ORIGIN");
const github = localOrigin("WAKA_E2E_GITHUB_ORIGIN");
const telegram = localOrigin("WAKA_E2E_TELEGRAM_ORIGIN");
const teams = localOrigin("WAKA_E2E_TEAMS_ORIGIN");
const slack = localOrigin("WAKA_E2E_SLACK_ORIGIN");
const neon = localOrigin("WAKA_E2E_NEON_ORIGIN");
const gateway = localOrigin("WAKA_E2E_GATEWAY_ORIGIN");
const asaas = localOrigin("WAKA_E2E_ASAAS_ORIGIN");
const plaid = localOrigin("WAKA_E2E_PLAID_ORIGIN");

const nextStep = process.env.WAKA_E2E_NEXT_STEP === "1";
const noNextStep = () => Response.json({
  content: [{ type: "text", text: "NONE" }], finishReason: { unified: "stop" }, warnings: [],
  usage: { inputTokens: { total: 0 }, outputTokens: { total: 0 } },
});

/** The local service this address is sent to instead, or null when it is not redirected. */
function targetFor(url) {
  if (url.protocol !== "https:") return null;
  const host = url.hostname.toLowerCase();
  if (host === "api.vercel.com" || host === "status.example.test") {
    if (!vercel) throw new Error("e2e Vercel requires a local fake");
    return vercel;
  }
  if (host === "console.neon.tech") {
    if (!neon) throw new Error("e2e Site database requires a local fake");
    return neon;
  }
  if (host === "api.dub.co") {
    if (!dub) throw new Error("e2e Dub requires a local fake");
    return dub;
  }
  if (resend && host === "api.resend.com") return resend;
  if (github && ["codeload.github.com", "api.github.com", "raw.githubusercontent.com"].includes(host)) return github;
  if (host === "api.telegram.org") {
    if (!telegram) throw new Error("e2e Telegram requires a local fake");
    return telegram;
  }
  if ((host === "slack.com" && url.pathname.startsWith("/api/")) || host === "files.slack.com" || host === "hooks.slack.com") {
    if (!slack) throw new Error("e2e Slack requires a local fake");
    return slack;
  }
  if (["login.botframework.com", "login.microsoftonline.com", "graph.microsoft.com", "smba.trafficmanager.net", "pilot-my.sharepoint.com"].includes(host)) {
    if (!teams) throw new Error("e2e Teams requires a local fake");
    return teams;
  }
  if (host === "api.asaas.com" || host === "api-sandbox.asaas.com") {
    if (!asaas || host === "api.asaas.com") throw new Error("e2e Asaas requires a local fake");
    return asaas;
  }
  if (gateway && host === "ai-gateway.vercel.sh") return gateway;
  if (host === "sandbox.plaid.com") {
    if (!plaid) throw new Error("e2e Plaid requires a local fake");
    return plaid;
  }
  return null;
}

{
  const original = globalThis.fetch;
  globalThis.fetch = function e2eRedirectFetch(input, init) {
    const href = typeof input === "string" ? input : input instanceof URL ? input.href : input?.url;
    let url;
    try {
      url = new URL(href);
    } catch {
      return original(input, init);
    }
    if (!nextStep && url.hostname === "ai-gateway.vercel.sh" && typeof init?.body === "string" && init.body.includes('"tags":["next-step"]')) {
      return Promise.resolve(noNextStep());
    }
    const target = targetFor(url);
    if (!target) return original(input, init);
    const host = url.hostname.toLowerCase();
    const redirected = new URL(target);
    redirected.pathname = url.pathname;
    redirected.search = url.search;
    if (typeof input === "object" && !(input instanceof URL)) {
      // A Request object: copy out the method, headers and body, then send.
      const headers = new Headers(input.headers);
      for (const [key, value] of new Headers(init?.headers ?? {})) headers.set(key, value);
      headers.set("x-e2e-host", host);
      return original(redirected, {
        method: init?.method ?? input.method,
        headers,
        body: init?.body ?? input.body,
        duplex: "half",
        signal: init?.signal ?? input.signal,
        redirect: init?.redirect ?? input.redirect,
      });
    }
    const headers = new Headers(init?.headers ?? {});
    headers.set("x-e2e-host", host);
    return original(redirected, { ...init, headers });
  };
}
