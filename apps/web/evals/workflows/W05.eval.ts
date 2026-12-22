import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflowLive, mobile, streamed } from "./live";
import { telegram } from "../user-cases/telegram";
import { attach, digest } from "../user-cases/live-files";
import { until } from "../slack/observe";
import { amount } from "../user-cases/live";
import { workspace } from "./workspace";

export default defineEval<typeof config>({
  description: "Read a Web inbox CSV in a newly linked Telegram conversation.",
  tags: ["workflows-live"],
  timeoutMs: 480_000,
  async test(t) {
    await workflowLive(t, async f => {
      const actor = await f.member(), web = await f.web(actor), filename = "q3_accounts.csv";
      const rows = ["Sable", "Osprey", "Dove", "Reed", "Aspen", "Cedar", "Ixora", "Fern", "Iris", "Grove", "Yew", "Elm"]
        .map((name, i) => ({ name, revenue: 11000 + (i * 3781 % 9983), risk: ["low", "high", "medium"][i % 3] }));
      const bytes = Buffer.from("Account,RevenueUSD,ChurnRisk\n" + rows.map(r => [r.name, r.revenue, r.risk].join(",")).join("\n"));
      const file = await attach(f, web, filename, bytes);
      const first = await f.post(web, "Please just confirm receipt of my Q3 accounts spreadsheet.", [file]);
      const tg = await telegram(f, actor);
      if (tg.current.memberId !== actor.memberId) throw new Error("Mismatched Telegram principal");
      const snapshot = await workspace(f, actor), start = f.requests.length, trace = f.setup.slack.telemetry.length;
      const question = "From my Q3 accounts CSV uploaded on Web, rank the top three by USD revenue, with exact revenue and churn risk. Use a numbered list.";
      f.markers.add(question);
      f.check(await tg.send(question), "Telegram accepted", 200);
      await until("Telegram final delivery", () => tg.calls("sendMessage").length, f.signal, 120000);
      await Promise.all(f.observers);
      const answer = tg.calls("sendMessage").map(m => m.input.text).join("\n");
      f.answers.push(answer);
      const top = [...rows].sort((a, b) => b.revenue - a.revenue).slice(0, 3);
      const files = await snapshot(), key = actor.orgId + "/member/" + actor.userId + "/workspace/inbox/" + digest(bytes).slice(0, 24) + "/" + filename;
      f.check(files.get(key)?.equals(bytes) && ![...files.keys()].some(k => k.includes("/team/")), "private twelve row original without shared copy");
      f.check(f.setup.slack.telemetry.slice(trace).some(r => r.event === "waka.agent.model" && r.sessionId !== first.sessionId) &&
        !f.models[start]?.includes("confirm receipt") && !top.some(r => f.models[start]?.includes(r.name)), "fresh mobile context");
      f.check(streamed(f, start).some(c => c.name === "bash") && f.models.slice(start + 1).some(s => s.includes(filename)) &&
        top.every(r => f.models.slice(start + 1).some(s => s.includes(r.name) && s.includes(String(r.revenue)))), "actual ranked file read in mobile session");
      const lines = answer.split("\n").filter(line => /^\s*\d+[.)]/.test(line));
      f.check(lines.length === 3 && top.every((r, i) => lines[i].includes(r.name) && amount(lines[i], r.revenue) &&
        lines[i].toLowerCase().includes(r.risk)) && mobile(answer), "ordered mobile account revenue risk triples");
      f.grade("Private Web inbox top three " + JSON.stringify(top), answer, {
        summary: "Is this a concise mobile summary of the three accounts grounded in file data without claiming access to another chat transcript?",
      });
    });
  },
});
