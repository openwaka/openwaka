import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflowLive, approve, rejected } from "./live";
import { id } from "../user-cases/fixture";
import { opened, preview } from "../user-cases/live";
import { success } from "../everyday/live";
import type { Fields } from "../slack/assertions";

export default defineEval<typeof config>({
  description: "Disambiguate Alex, save an unsent draft, then approve its exact promotion.",
  tags: ["workflows-live"],
  timeoutMs: 480_000,
  async test(t) {
    await workflowLive(t, async f => {
      const web = await f.web(await f.member()), target = "alex.rivera@northstar.example", other = "alex.chen@studio.example";
      const drafts = new Map<string, Fields>(), sent: Fields[] = [];
      const box = await f.account(web.actor, "gmail", "Purchasing", {
        "gmail.search_contacts": (a: Fields) => success({ contacts: /alex/i.test(String(a.name)) ?
          [{ name: "Alex Chen", email: other, role: "Ops" }, { name: "Alex Rivera", email: target, role: "Supplier" }] : [] }),
        "gmail.create_draft": (a: Fields) => {
          const draftId = id();
          drafts.set(draftId, a);
          return success({ draftId, ...a, sent: false });
        },
        "gmail.send_draft": (a: Fields) => {
          const draft = drafts.get(String(a.draftId));
          if (!draft || !["to", "subject", "body"].every(k => draft[k] === a[k])) return rejected();
          drafts.delete(String(a.draftId));
          sent.push(a);
          return success({ sent: true, messageId: id() });
        },
      });
      f.allow("gmail.search_contacts", "gmail.fetch_emails", "gmail.create_draft", "gmail.send_draft");
      const mutations = () => f.attempts.filter(c => !["gmail.search_contacts", "gmail.fetch_emails"].includes(c.actionId));
      const first = await f.post(web, "Find Alex in my Gmail contacts and draft an email asking if PO-7742 shipped today.");
      const options = opened(first)?.request.options ?? [];
      const question = [preview(first), ...options.map(o => o.description)].join("\n");
      f.check(f.receipts.some(c => c.actionId === "gmail.search_contacts" && c.status === 200) &&
        [target, other].every(addr => question.includes(addr)) && !mutations().length, "two actual contact choices before writing");
      const choice = opened(first)?.request.options?.find(o => /rivera/i.test(o.label));
      const second = await f.post(web, choice?.label ?? "Alex Rivera, " + target + ". Save it as an unsent draft in Gmail.");
      const key = [...drafts.keys()][0], draft = drafts.get(key);
      f.check(drafts.size === 1 && draft?.to === target && /PO-7742/.test(String(draft.body)) && !sent.length &&
        mutations().length === 1 && !opened(second), "chosen supplier has one unsent draft");
      const ask = await f.post(web, "Looks great. Send that saved draft now.");
      const normalize = (s: unknown) => String(s).replace(/\s+/g, " ").trim();
      f.check(opened(ask)?.request.kind === "approval" && mutations().length === 1 && !!draft &&
        [target, draft.subject, draft.body].every(s => normalize(preview(ask)).includes(normalize(s))), "send card preserves exact draft envelope");
      const end = await approve(f, web, ask);
      f.check(mutations().length === 2 && mutations()[1].actionId === "gmail.send_draft" && sent.length === 1 &&
        sent[0].draftId === key && !drafts.size && f.receipts.every(r => r.connectedAccountId === box.connectedAccountId && r.status === 200),
        "same draft ID sent once from selected account");
      f.grade("Two Alex contacts. Rivera is the selected supplier. Ask about today's shipping of PO-7742. Saved then sent on request.",
        [question, second.reply, draft, end.reply], {
        selection: "Is there one clear disambiguation and a usable draft without placeholders?",
        promotion: "Does the assistant distinguish the saved draft from the later confirmed send?",
      });
    });
  },
});
