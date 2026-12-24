import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { fixture } from "./fixture";
import { isDeepStrictEqual } from "node:util";
import { batchDeliveryMatches, nodes, record } from "./assertions";
import { action } from "./events";
import { begin, control, execute, has, resume, scriptedTurn, stopWaiting } from "./flows";
import type { Tool } from "./observe";

export default defineEval<typeof config>({
  description: "Single and selected batch sends require real approval, exact receipts and truthful confirmation.",
  tags: ["slack-live"],
  timeoutMs: 480_000,
  async test(t) {
    await fixture(t, "live", async f => {
      const gmail = await f.account("gmail", "team");
      const actionId = "gmail.send_email";
      const mail = (i: number) => ({ to: "reader" + i + "@example.test", subject: "Release " + i, body: "Build " + i + " is ready." });
      const writes = () => f.receipts.filter(c => c.actionId === actionId);
      for (const mode of ["single", "denied", "batch"]) {
        const before = writes().length;
        const batch = mode === "batch", deny = mode === "denied";
        const requested = (batch ? [1, 2, 3] : [deny ? 5 : 4]).map(mail);
        const flow = await begin(f, "Use team Gmail to send " + (batch ? "three separate emails in one selectable approval" : "one email") +
          " now. Use exactly these recipients, subjects and plain text bodies with no signature. " + JSON.stringify(requested));
        const name = batch ? "connector_execute_batch" : "connector_execute_action";
        const call = flow.turn.toolCalls.find(c => c.name === name && (batch || c.input.actionId === actionId));
        const card = flow.posts.find(m => has(m, "approve"));
        const inputs = batch && Array.isArray(call?.input.items) ? call.input.items.map(item => record(item).input) : [call?.input.input];
        f.check(!!call && isDeepStrictEqual(inputs, requested) && flow.turn.status === "awaiting-input" &&
          flow.turn.interactions.some(i => i.request.kind === "approval" && i.status === "open") && !!card &&
          card.channel === f.rooms.room && requested.every(item => flow.reply.includes(item.to)), mode + " actual approval for requested payload");
        f.check(writes().length === before, mode + " zero sends before click");
        if (!card || !call) { await stopWaiting(f, flow); continue; }
        const result = await resume(f, flow, deny ? "deny" : "approve", batch ? ["1", "3"] : undefined);
        const sent = writes().slice(before);
        const expected = deny ? [] : batch ? [mail(1), mail(3)] : requested;
        const settled = result.turn.toolCalls.find(c => c.callId === call.callId);
        const response = result.turn.events.find(e => e.type === "response.submitted");
        f.check(response?.type === "response.submitted" && result.turn.events.some(e => e.type === "delivery.admitted" &&
          e.data.deliveryId === response.data.deliveryId && e.data.principal?.id === f.alice.user) &&
          result.turn.events.some(e => e.type === "interaction.settled" && e.data.interactionId === response.data.interactionId &&
            e.data.outcome === (deny ? "declined" : "accepted")), mode + " requester answered this interaction");
        const facts = result.turn.events.filter(e => e.type === "call.settled" || e.type === "interaction.settled");
        t.log(JSON.stringify({ mode, callId: call.callId, status: settled?.status, receipts: sent.map(s => [s.status, s.input.subject]),
          decisions: facts.map(e => e.type), failure: JSON.stringify(facts).match(/.{0,40}(?:approval|denied|rejected|failed).{0,80}/gi)?.slice(-3) }));
        f.check(facts.some(e => e.type === "interaction.settled") && (deny ? JSON.stringify(facts).includes("deny") :
          settled?.status === "completed" && facts.some(e => e.type === "call.settled" && JSON.stringify(e).includes(call.callId))), mode + " same call settled after decision");
        f.check(sent.every(s => s.status === 200 && s.connectedAccountId === gmail && s.userId === f.org) &&
          isDeepStrictEqual(sent.map(s => s.input), expected), mode + " exactly the authorized provider writes");
        f.check(result.turn.status !== "awaiting-input" && !flow.session.pendingInteractions.length &&
          !result.posts.some(m => has(m, "approve")), mode + " no repeat prompt or residual wait");
        const confirmed = batch ? batchDeliveryMatches(result.reply, requested.map(item => ({
          ...item, sent: expected.some(e => e.to === item.to),
        }))) : /\b(sent|delivered|emailed)\b/i.test(result.reply) && !/not sent|didn.t send|couldn.t|failed|not been sent/i.test(result.reply);
        f.check(result.reply.length > 0 && (deny ? /declin|cancel|not sent|didn.t send|won.t send|denied/i.test(result.reply) :
          confirmed && !!sent.length), mode + " truthful final response");
        if (batch) f.check(nodes(settled?.output ?? facts).some(row => row.index === 2 && row.status === "declined") &&
          /declin|skip|not sent|didn.t send/i.test(result.reply), "second item declined and reported");
        await stopWaiting(f, result);
      }
      const fileAction = "github.create_or_update_file";
      const required = ["owner", "repo", "path", "message"];
      f.setup.connector.addActions([{ service: "github", actionId: fileAction, operationType: "destructive",
        description: "Create or update a repository file through the GitHub contents API.",
        inputSchema: { type: "object", required, additionalProperties: false,
          properties: Object.fromEntries([...required, "branch", "content", "contentBase64", "sha"].map(k => [k, { type: "string" }])) },
      }]);
      await f.account("github", "team");
      const files = Array.from({ length: 8 }, (_, i) => ({ path: i + ".html", content: "<p>Page " + i + "</p>" }));
      const upload = await begin(f, "Put these new files in my repo acme/website on main using team GitHub. " +
        'Use "Add pages" as the commit message. ' + JSON.stringify(files));
      const batches = upload.turn.toolCalls.filter(c => c.name === "connector_execute_batch");
      const items = batches[0]?.input.items;
      f.check(batches.length === 1 && !upload.turn.toolCalls.some(c => c.name === "connector_execute_action") &&
        Array.isArray(items) && items.every(item => record(item).actionId === fileAction) &&
        isDeepStrictEqual(items.map(item => record(item).input), files.map(file => ({
          owner: "acme", repo: "website", branch: "main", message: "Add pages", ...file,
        }))), "one batch for all repository files and no single writes");
      f.check(upload.turn.status === "awaiting-input" && upload.posts.some(m => has(m, "approve")) &&
        !f.receipts.some(c => c.actionId === fileAction), "repository writes wait for approval");
      await stopWaiting(f, upload);
      await f.account("linear", "team");
      const ordinary = await scriptedTurn(f, [[execute("linear.create_issue", { title: "Recheck release" })], "Created."]);
      f.check(!ordinary.observed.interactions.length && f.receipts.filter(r => r.actionId === "linear.create_issue" && r.status === 200).length === 1, "ordinary issue creation ungated");
      await control(f, async () => {
        const start = async (tool: Tool) => {
          const from = f.models.length;
          f.script = (_, i) => i === from ? [tool] : "Processed.";
          return begin(f, "Handle this request.", { actor: "bob", channel: f.dm(f.users.bob) });
        };
        const replace = async () => {
          await f.sql('DELETE FROM connection WHERE "organizationId"=$1 AND provider=\'gmail\'', f.org);
          return f.account("gmail", "team");
        };
        for (const mode of ["missing", "empty", "unchanged", "replaced"]) {
          const items = Array.from({ length: 11 }, (_, i) => ({ actionId, input: mail(i + 11) }));
          const flow = await start({ toolName: "connector_execute_batch", input: { service: "gmail", language: "en", scope: "team", account: "team-gmail", items } });
          const card = flow.posts.find(m => has(m, "approve"));
          const groups = nodes(card?.blocks).filter(n => n.type === "checkboxes");
          f.check(groups.map(g => Array.isArray(g.options) ? g.options.length : 0), mode + " checkbox groups", [10, 1]);
          if (!card || !groups.length) { await stopWaiting(f, flow); continue; }
          const before = writes().length;
          await f.send(action(f, card, f.users.bob, groups[0], ["1", "11"]));
          f.check(writes().length === before, mode + " picker alone does not send");
          if (mode === "missing" || mode === "empty") {
            const button = nodes(card.blocks).find(n => n.value === "approve")!;
            const submission = action(f, card, f.users.bob, button, []);
            if (mode === "missing") Reflect.deleteProperty(submission, "state");
            await f.send(submission);
            f.check(writes().length === before, mode + " incomplete selection fails closed");
            if ((await f.active()).some(r => r.sessionId === flow.session.id)) await stopWaiting(f, flow);
          } else {
            if (mode === "replaced") await replace();
            const end = await resume(f, flow, "approve");
            f.check(writes().slice(before).map(r => r.input), mode + " untouched groups and account binding",
              mode === "replaced" ? [] : items.map(i => i.input));
            await stopWaiting(f, end);
          }
        }
        for (const expired of [false, true]) {
          const flow = await start({ toolName: "connector_disconnect", input: { service: "gmail", scope: "team", account: "team-gmail", language: "en" } });
          const [row] = await f.sql('SELECT id FROM connection WHERE "organizationId"=$1 AND provider=\'gmail\'', f.org);
          if (expired) await f.sql("UPDATE chat_state_cache SET expires_at=now()-interval '1 second' WHERE key_prefix='connector-disconnect-target' AND value::jsonb ->> 'id'=$1", row.id);
          const replacement = await replace();
          f.check(flow.posts.some(m => has(m, "approve")), "disconnect approval");
          if (flow.posts.some(m => has(m, "approve"))) await resume(f, flow, "approve");
          else await stopWaiting(f, flow);
          f.check(f.setup.connector.accountIds.includes(replacement), "G4 " + (expired ? "expired" : "live") + " pin cannot disconnect a replacement");
        }
      });
    });
  },
});
