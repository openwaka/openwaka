import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflow } from "./fixture";
import { browser } from "./browser";
import { upload } from "../user-cases/storage";
import { keys } from "./limits";
import { bounded, until } from "../slack/observe";

export default defineEval<typeof config>({
  description: "Interrupted uploads release slots, and rejected submissions preserve two independent drafts.",
  tags: ["workflows-protocol", "workflows-core"],
  timeoutMs: 150_000,
  async test(t) {
    await workflow(t, async f => {
      const { memberUploadPartsPrefix } = await import("../../lib/api/chat-upload");
      const actor = await f.member(), other = await f.member(), web = await f.web(actor), active = await f.web(other);
      const bytes = 7 * 1024 * 1024, part = Buffer.alloc(bytes / 2, 65);
      const staged = (who: typeof actor) => keys(f, memberUploadPartsPrefix(who.orgId, who.userId));
      const starts = [];
      for (let i = 0; i < 10; i++) starts.push((await upload(active, part, 0, 2)).status);
      f.check(starts.every(status => status === 200) && (await staged(other)).length === 10, "ten real active slots");
      f.check((await upload(active, part, 0, 2)).status, "eleventh active start blocked", 429);
      f.check((await upload(active, part.subarray(0, 8))).ok, "single part at capacity");
      const draft = await f.web(await f.member());
      const reject = f.gate(), acknowledged = new Set<string>(), interrupted: string[] = [], replacements: number[] = [];
      const submissions: { type: string; filename?: string; text?: string }[][] = [];
      let hold = f.gate();
      await browser(web, { async intercept(req, url, next) {
        if (url.pathname === "/eve/v1/web" && req.method() === "POST") {
          submissions.push(req.postDataJSON().messages.at(-1).parts);
          await reject.hold(f.signal);
          return new Response("Rejected", { status: 403 });
        }
        if (!url.pathname.endsWith("/uploads")) return next();
        const name = url.searchParams.get("name")!, key = url.searchParams.get("upload")!;
        if (name === "paused.txt" && url.searchParams.get("part") === "1") {
          interrupted.push(key);
          if (interrupted.length !== 1) await hold.hold(f.signal);
          return new Response(null, { status: 422 });
        }
        const response = await next();
        if (name === "paused.txt" && response.ok) acknowledged.add(key);
        if (name === "replacement.txt") replacements.push(response.status);
        return response;
      } }, async ({ page, pick, switchTeam, send }) => {
        const remove = (name: string) => page.getByRole("button", { name: "Remove " + name }).click();
        const chips = page.locator("form li[data-status]");
        await pick("paused.txt", bytes);
        await page.getByRole("button", { name: "Retry paused.txt" }).click();
        for (let i = 0; i < 9; i++) {
          if (i) await pick("paused.txt", bytes);
          try {
            await bounded(hold.entered, "second part before removal", f.signal);
            const current = interrupted.at(-1)!;
            f.check(acknowledged.has(current) && (await staged(actor)).some(k => k.endsWith("/" + current + "/0")),
              "part zero persisted " + i);
            await remove("paused.txt");
            await chips.waitFor({ state: "detached" });
          } finally { hold.release(); hold = f.gate(); }
        }
        f.check(interrupted.length === 10 && interrupted[0] === interrupted[1], "explicit retry reuses staged upload");
        // The page drops a removed file at once and releases its storage in the background.
        await until("removed files release staging", async () => (await staged(actor)).length === 0, f.signal);
        const abandoned = await staged(actor);
        f.t.log(JSON.stringify({ interrupted: interrupted.length, distinct: acknowledged.size, abandoned: abandoned.length }));
        f.check(abandoned.length, "removed files release staging", 0);
        await pick("replacement.txt", bytes);
        await page.locator("form li:is([data-status=ready],[data-status=error])").waitFor();
        f.check(replacements[0] === 200 && await chips.first().getAttribute("data-status") === "ready", "replacement multipart admitted");
        f.t.log(JSON.stringify({ replacementStatus: replacements[0] }));
        await remove("replacement.txt");
        await pick("tiny.txt");
        await page.locator("form li[data-status=ready]").waitFor();
        f.check((await staged(other)).length === 10, "single part and removal preserve unrelated uploads");
        await switchTeam(draft);
        await chips.waitFor({ state: "detached" });
        const files = Array.from({ length: 12 }, (_, i) => ({ name: "old-" + i + ".txt", mimeType: "text/plain", buffer: Buffer.from("row" + i) }));
        await page.locator('main input[type=file]').setInputFiles(files);
        await page.locator("form li[data-status=ready]").nth(9).waitFor();
        const button = page.getByRole("button", { name: "Send", exact: true });
        f.check(await button.isDisabled() && /2/.test(await page.locator("form [role=alert]").innerText()), "two skipped files require acknowledgement");
        await page.getByRole("button", { name: "Continue without skipped files" }).click();
        try {
          await send("First draft");
          await bounded(reject.entered, "unresolved first submission", f.signal);
          const sent = submissions[0];
          f.check(sent.filter(p => p.type === "file").map(p => p.filename), "first ten references only", files.slice(0, 10).map(file => file.name));
          await page.locator("main form textarea").fill("Newer draft");
          await pick("new.txt");
          await page.locator("form li[data-status=ready]").waitFor();
        } finally { reject.release(); }
        await page.getByText("The message wasn't sent. Try again.").waitFor();
        const current = await chips.allTextContents();
        f.check(await page.locator("main form textarea").inputValue() === "Newer draft" &&
          current.length === 1 && current[0].includes("new.txt"), "newer draft stays isolated");
        const visible = await page.locator("body").innerText();
        f.check(visible.includes("First draft") && files.slice(0, 10).every(file => visible.includes(file.name)), "earlier draft recoverable in full");
        f.check(submissions.length, "no automatic resubmission", 1);
      });
    });
  },
});
