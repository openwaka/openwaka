import { webThreadId } from "@waka/db";
import { localDev } from "eve/channels/auth";
import type { EveAuthFn } from "eve/channels/eve";

import { localMemberEvalsEnabled } from "./eval-environment";
import { webMemberById } from "./web-member";
import { memberAuth } from "./whatsapp-auth";

const local = localDev();

/** The runner supplies the bearer. The member ID selects a row in this run's disposable database. */
export const evalAuth: EveAuthFn = async (request) => {
  if (!localMemberEvalsEnabled(process.env) || process.env.EVE_EVALUATION !== "1" || !process.env.WAKA_EVAL_TOKEN ||
      request.headers.get("authorization") !== `Bearer ${process.env.WAKA_EVAL_TOKEN}`) return null;
  const caller = await local(request);
  if (!caller) return null;
  const memberId = request.headers.get("x-waka-eval-member");
  if (!memberId) return { ...caller, allowToolStubs: true };
  const member = await webMemberById(memberId);
  return member && {
    // The HTTP channel carries no web thread, so send_file trusts this marker in place of the thread match.
    ...memberAuth("waka-web", member, { webThreadId: webThreadId(memberId), evalWebChat: "1" }),
    allowToolStubs: true,
  };
};
