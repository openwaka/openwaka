import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflow } from "./fixture";
import { id } from "../user-cases/fixture";
import { blobs, upload } from "../user-cases/storage";
import { mailbox } from "../user-cases/mail";
import { bounded, until } from "../slack/observe";
import { nodes } from "../slack/assertions";
import { turn } from "../everyday/fixture";
import { browser } from "./browser";

export default defineEval<typeof config>({
  description: "A late setup response and a foreign upload cannot cross a team switch.",
  tags: ["workflows-protocol", "workflows-core"],
  timeoutMs: 150_000,
  async test(t) {
    await workflow(t, async f => {
      const a = await f.member(), org = id(), web = await f.web(a);
      await f.sql(`INSERT INTO organization(id,name,slug,"replyLanguage","timeZone") VALUES ($1,'New team',$1,'en','UTC')`, org);
      const b = await f.web(await f.teammate(org, "admin", a.userId));
      await mailbox(f, a, "Orders");
      await f.teammate(a.orgId);
      const skill = "warehouse-check";
      await (await blobs(f)).objects().put(a.orgId + "/team/skills/" + skill + "/SKILL.md",
        Buffer.from("---\nname: " + skill + "\ndescription: Check warehouse\n---\nCheck stock."));
      const source = Buffer.from("private stock count");
      const file = { type: "file", ...await (await upload(web, source)).json() };
      for (const [label, caller] of [["foreign", b], ["owner", web]] as const) {
        const flow = await turn(caller, [], label + " attachment", [file]);
        const consumed = flow.observed.events.flatMap(e => e.type === "delivery.consumed" ? e.data.parts ?? [] : []);
        const files = nodes(consumed).filter(p => p.kind === "file");
        f.check(label === "foreign" ? !files.length && !JSON.stringify(consumed).includes(file.url) :
          files.length === 1 && files[0].size === source.length && files[0].filename === file.filename, label + " resolved parts");
      }
      const delay = f.gate(), order: string[] = [], commands = new Map<string, string[]>();
      let held = false;
      await browser(web, { setup: true, async intercept(_, url, next) {
        const res = await next();
        // A refresh of the previous team that lands after the switch gets an empty 404.
        if (!res.ok) return res;
        const owner = url.pathname.split("/")[3];
        if (url.pathname.endsWith("/skill-commands")) commands.set(owner, (await res.clone().json()).names);
        if (url.pathname.endsWith("/setup")) {
          const data = await res.clone().json();
          if (owner === a.orgId && !held) {
            held = true;
            f.check(data.tools && data.teammates, "populated setup held");
            await delay.hold(f.signal);
          }
          order.push(owner);
        }
        return res;
      } }, async ({ page, switchTeam, pick }) => {
        const input = page.locator("main form textarea"), steps = page.locator("aside li").getByText("Done", { exact: true });
        const choices = page.locator("#skill-suggestions");
        try {
          await bounded(delay.entered, "first setup held", f.signal);
          await input.fill("/warehouse");
          await choices.getByText("/" + skill).waitFor();
          await pick("private.txt");
          await page.locator("form li[data-status=ready]").waitFor();
          await switchTeam(b);
          await page.locator("aside li h2").first().waitFor();
          await until("fresh team commands", () => commands.has(org), f.signal);
          f.check(!await input.inputValue() && !await page.locator("form li[data-status]").count(), "new composer empty");
        } finally { delay.release(); }
        await until("late response", () => order.includes(a.orgId), f.signal);
        await page.waitForLoadState("networkidle");
        f.check(order[0] === org && order.at(-1) === a.orgId && await steps.count() === 0, "late setup cannot populate new team");
        await input.fill("/warehouse");
        f.check(!commands.get(org)?.includes(skill) && !await choices.count(), "new team has no old command");
        commands.delete(a.orgId);
        await switchTeam(web);
        await steps.nth(1).waitFor();
        await input.fill("/warehouse");
        // Setup and slash commands load independently. Wait for the new response and React commit.
        await until("owner commands refreshed", () => commands.has(a.orgId), f.signal);
        const suggestion = choices.getByText("/" + skill);
        const rendered = await suggestion.waitFor({ timeout: 5000 }).then(() => true, error => {
          if (error.name !== "TimeoutError") throw error;
          return false;
        });
        f.check(rendered && commands.get(a.orgId)?.includes(skill), "owner setup and skill return");
      });
    });
  },
});
