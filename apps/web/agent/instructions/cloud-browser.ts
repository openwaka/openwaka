import { defineDynamic, defineInstructions } from "eve/instructions";

import { turnCloudBrowser } from "../lib/chat-audience";

/**
 * Without this, a team that has the browser switched off only lacks a tool, and Waka cannot say why or who can change it.
 * It joins the history, so the text for "on" has to replace an earlier "off".
 */
export const CLOUD_BROWSER_NOTE = {
  off: "The team has using websites in the cloud browser switched off. If a request needs it, because a site has to be clicked through, filled in or signed in to, or web_fetch cannot read a page, "
    + "say that you cannot do that because the team has it switched off, and that a team admin can turn on “Use websites in a cloud browser” under Settings → Members → Settings, or ask you to in chat. "
    + "Then offer another way, such as reading a public page or connecting an account. Do not bring it up otherwise.",
  on: "The team has using websites in the cloud browser switched on. This replaces any earlier note that it is off.",
};

export default defineDynamic(async ctx => {
  const enabled = await turnCloudBrowser(ctx);
  return enabled === null ? null : defineInstructions({ role: "user", content: CLOUD_BROWSER_NOTE[enabled ? "on" : "off"] });
});
