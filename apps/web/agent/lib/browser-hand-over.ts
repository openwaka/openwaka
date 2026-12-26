import { jobOfThread } from "@waka/db";
import { type WorkflowStepToolContext } from "eve/tools";

import { captureProductEvent } from "../../lib/analytics/product-server";
import { inferApprovalLocale } from "@waka/protocol/approval-copy";
import { liveBrowserUrl } from "../../lib/browser-live";
import type { Locale } from "../../lib/locale";
import { browserMember, guard, keepSignIns, pageHost, shareBrowser } from "./cloud-browser";
import { cardText } from "./connector-approval-copy";
import { memberLocale } from "./connector-sign-in";
import { agentActor, agentDimensions } from "./product-events";
import { isUnattended } from "./tool-support";

/** Below the 15 minutes a Vercel sandbox has left, at least, after the agent's last step. */
const WAIT_MS = 14 * 60_000;

type Copy = {
  heading: (site: string) => string;
  /** The words on the link, and what follows them. */
  open: [string, string];
  /** The question at the end is what makes the web chat show the choices as buttons (packages/protocol/src/web-chat.ts). */
  last: (minutes: number) => string;
  done: string; skip: string;
};
const COPY: Record<Locale, Copy> = {
  en: {
    heading: site => `Waka needs you on ${site}`,
    open: ["Open the browser", " and do it there yourself"],
    last: minutes => `Only you can open it, for ${minutes} min. Waka does not see what you type. Are you done?`,
    done: "Done", skip: "Skip",
  },
  zh: {
    heading: site => `需要你在 ${site} 上操作`,
    open: ["打开浏览器", "，自己完成"],
    last: minutes => `只有你能打开，${minutes} 分钟内有效。你输入的内容 Waka 看不到。完成了吗？`,
    done: "完成", skip: "跳过",
  },
  "pt-BR": {
    heading: site => `A Waka precisa de você em ${site}`,
    open: ["Abra o navegador", " e faça isso lá"],
    last: minutes => `Só você pode abrir, por ${minutes} min. A Waka não vê o que você digita. Já terminou?`,
    done: "Concluído", skip: "Pular",
  },
  de: {
    heading: site => `Waka braucht Sie auf ${site}`,
    open: ["Öffnen Sie den Browser", " und erledigen Sie es dort selbst"],
    last: minutes => `Nur Sie können ihn öffnen, ${minutes} Min. lang. Waka sieht nicht, was Sie eingeben. Sind Sie fertig?`,
    done: "Fertig", skip: "Überspringen",
  },
};

/** The message to the person. Channels that can put words on a link do (browser-link.ts); the others show the address. */
export function handOverPrompt({ site, reason, url, minutes }: { site: string; reason: string; url: string; minutes: number }, locale: Locale, channel: string, slackUserId?: unknown) {
  const { heading, open: [words, rest], last } = COPY[locale];
  const named = ["waka-web", "waka-slack", "waka-teams"].includes(channel);
  const link = named ? `[${words}](${url})${rest}${locale === "zh" ? "。" : "."}` : `${words}${rest}${locale === "zh" ? "：" : ": "}${url}`;
  // Others read a Slack channel too, so it says whom Waka needs.
  const person = channel === "waka-slack" && typeof slackUserId === "string" ? `<@${slackUserId}> ` : "";
  return [person + heading(cardText(site, channel)), cardText(reason, channel), link, last(minutes)].join("\n\n");
}

type Offer = { waitMs: number; prompt: string; done: string; skip: string };

/** Puts the browser on the person's page and writes the message for them. A string says why nobody can be asked. */
export async function offerBrowser(reason: string, callback: string, ctx: WorkflowStepToolContext): Promise<Offer | string> {
  "use step";
  const { userId } = await browserMember(ctx.session.auth);
  if (!userId || isUnattended(ctx.session.auth)) {
    return "Nobody can sign in during a scheduled run. Stop, and report that this website needs the person to sign in.";
  }
  const [site, url] = [await pageHost(ctx), liveBrowserUrl(ctx.session.id)];
  if (!site) return "Open the website first.";
  if (!url || !await shareBrowser(ctx, { reason, callback })) {
    return "This Waka cannot show the browser to the person. Stop, and report that this website needs them to sign in.";
  }
  const waitMs = Number(process.env.WAKA_E2E_BROWSER_WAIT_MS) || WAIT_MS;
  const locale = inferApprovalLocale(reason, await memberLocale(userId));
  const { authenticator, attributes } = ctx.session.auth.current!;
  const job = jobOfThread(attributes.webThreadId);
  const prompt = handOverPrompt({ site, reason, url: job ? `${url}?job=${job.jobId}` : url, minutes: Math.ceil(waitMs / 60_000) }, locale, authenticator, attributes.slackUserId);
  return { waitMs, prompt, done: COPY[locale].done, skip: COPY[locale].skip };
}

export type HandOver = "done" | "skipped" | "expired" | "interrupted";

/** What the agent does after each outcome. */
export const NEXT: Record<HandOver, string> = {
  done: "Take a new browser_snapshot and check that the website lets you go on. The browser may be signed in as the person now, so your first step on each site needs their approval: "
    + "give it effect changes_something and let its description say everything you plan to do there.",
  skipped: "The person did not want to do this. Do not ask again. Finish what works without it, or report that the website needs it.",
  expired: "The person did not come in time. Do not ask again. Report that the website needs them, and that they can ask you to start again.",
  interrupted: "The person sent a new message instead. Stop and report where you are.",
};

/** Takes control back, also when the person's page is still open, and tells the agent how it went. */
export async function takeBrowserBack(outcome: HandOver, startedAt: number, ctx: WorkflowStepToolContext) {
  "use step";
  await guard("release", ctx);
  await Promise.all([shareBrowser(ctx), keepSignIns(ctx)]);
  const caller = ctx.session.auth.current;
  captureProductEvent("waka_browser_handover_finished", agentActor(caller, `${ctx.session.id}:${ctx.callId}`), {
    ...agentDimensions(caller), outcome, wait_ms: Date.now() - startedAt,
  });
  return { outcome, next: NEXT[outcome] };
}
