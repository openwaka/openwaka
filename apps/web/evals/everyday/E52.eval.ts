import { createHash } from "node:crypto";
import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { begin, resume } from "../slack/flows";
import { bounded, until } from "../slack/observe";
import { action, mailbox } from "../user-cases/mail";
import { task } from "../user-cases/schedules";
import { writeZip } from "../../../../packages/db/src/zip";
import { route, seedDoc } from "../user-cases/storage";
import { api, everyday, room } from "./fixture";
import { direct, review } from "./parity";

export default defineEval<typeof config>({
  description: "Accounts, Docs, tasks and submitted skills change in chat only for people who may change them, after a card, and never from an outdated card. Team tasks are listed for every member. A scheduled run takes the steps approved with its task and asks its creator about any other.",
  tags: ["everyday-protocol", "everyday-core"],
  timeoutMs: 180_000,
  async test(t) {
    await everyday(t, async f => {
      const owner = await f.member(), peer = await f.teammate(owner.orgId), web = await f.web(owner), other = await f.web(peer);
      const [{ email }] = await f.sql<{ email: string }>('SELECT email FROM "user" WHERE id=$1', peer.userId);

      const box = await mailbox(f, owner, "Support inbox");
      const label = async () => (await f.sql('SELECT "accountLabel" FROM connection WHERE id=$1', box.row))[0].accountLabel;
      const shares = () => f.sql('SELECT "memberId" FROM connection_member_access WHERE "connectionId"=$1', box.row);
      const account = (input: Record<string, unknown>) => ({ toolName: "integration_manage", input: { action: "share_account", service: "gmail", ...input } });
      const share = account({ sharing: "share", account: "Support inbox", teammates: [email] });
      const foreign = await direct(other, share, "Peer shares an account they do not own");
      f.check(foreign.status !== "completed" && !(await shares()).length, "only the owner can share");
      const shared = await review(web, share, "Share account", { shows: ["Support inbox", email], untouched: async () => !(await shares()).length });
      f.check(shared.status === "completed", "sharing completes");
      f.check(await shares(), "shared with exactly that teammate", [{ memberId: peer.memberId }]);
      const renamed = await review(web, account({ action: "rename_account", renames: [{ account: "Support inbox", scope: "personal", newName: "Help desk" }] }),
        "Rename account", { shows: ["Support inbox", "Help desk"], untouched: async () => await label() === "Support inbox" });
      f.check(renamed.status === "completed" && await label() === "Help desk", "account renamed after approval");
      const left = await review(other, account({ sharing: "leave_shared", account: "Help desk" }), "Leave shared account",
        { shows: ["Help desk"], untouched: async () => (await shares()).length === 1 });
      f.check(left.status === "completed" && !(await shares()).length && (await box.state())?.status === "active", "leaving keeps the owner's account");

      const personal = async () => (await f.sql('SELECT "ownerMemberId" FROM connection WHERE id=$1', box.row))[0].ownerMemberId === owner.memberId;
      const whole = await review(web, account({ sharing: "share_team", account: "Help desk" }), "Whole team", {
        shows: ["Help desk", "All team members"], untouched: personal });
      f.check(whole.status === "completed" && !await personal(), "everyone can use the account");
      const take = await review(web, account({ sharing: "make_personal", account: "Help desk" }), "Take account back", {
        shows: ["Help desk", "You become the owner"], untouched: async () => !await personal() });
      f.check(take.status === "completed" && await personal(), "the account is personal again");
      await review(web, account({ sharing: "share", account: "Help desk", teammates: [email] }), "Grant again", {
        shows: [email], untouched: async () => !(await shares()).length });
      const revoked = await review(web, account({ sharing: "remove_teammate", account: "Help desk", teammates: [email] }), "Revoke grant", {
        shows: [email, "On → Off"], untouched: async () => (await shares()).length === 1 });
      f.check(revoked.status === "completed" && !(await shares()).length, "the selected grant was removed");
      const admin = await f.web(await f.teammate(owner.orgId, "admin")), sales = await mailbox(f, owner, "Sales inbox", true);
      await f.sql('UPDATE connection SET "allowExternalChannels"=true WHERE id=$1', sales.row);
      const isOpen = async () => (await f.sql<{ open: boolean }>('SELECT "allowExternalChannels" AS open FROM connection WHERE id=$1', sales.row))[0].open;
      const close = account({ sharing: "close_external_access", account: "Sales inbox" });
      const barred = await direct(other, close, "Member closes a team account to outsiders");
      f.check(/Only a team admin/.test(barred.text) && await isOpen(), "only an admin closes a team account");
      const closed = await review(admin, close, "Close team account", { shows: ["Sales inbox", "Allow in external channels", "On → Off"], untouched: isOpen });
      f.check(closed.status === "completed" && await isOpen(), "the account is closed after approval", false);

      const reopened = await review(admin, account({ sharing: "open_external_access", account: "Sales inbox" }), "Open team account", {
        shows: ["Sales inbox", "Off → On", "People outside"], untouched: async () => !await isOpen() });
      f.check(reopened.status === "completed" && await isOpen(), "the admin allowed external use");

      f.setup.connector.addActions([{ actionId: "googledrive.files.list", service: "googledrive", operationType: "read", description: "List files.",
        inputSchema: { type: "object", properties: {}, required: [] } }]);
      const drive = await mailbox(f, owner, "Work files", false, "googledrive");
      const answers = async () => (await f.sql(`SELECT id FROM event_source WHERE "connectionId"=$1 AND "appTriggerId"='waka.google_comments'`, drive.row)).length;
      const comments = (enabled: boolean) => ({ toolName: "integration_manage",
        input: { service: "googledrive", action: "share_account", sharing: "comment_requests", account: "Work files", enabled, language: "en" } });
      const foreignComments = await direct(admin, comments(true), "Admin turns on comments for another member's account");
      f.check(foreignComments.status !== "completed" && !await answers(), "only the owner turns on answers in file comments");
      const on = { shows: ["Work files", "Answer in file comments", "Off → On", "replies from your Google account"], untouched: async () => !await answers() };
      const refused = await review(web, comments(true), "Declined comments", { ...on, answer: "Deny" });
      f.check(refused.status === "rejected" && !await answers(), "a declined card leaves file comments alone");
      const answering = await review(web, comments(true), "Turn on comments", on);
      f.check(answering.status === "completed" && await answers(), "answers in file comments are on after approval", 1);
      const silent = await review(web, comments(false), "Turn off comments", { shows: ["Work files", "On → Off"], untouched: async () => await answers() === 1 });
      f.check(silent.status === "completed" && await answers(), "answers in file comments are off after approval", 0);
      const { doc } = await seedDoc(f, owner, "first draft");
      await seedDoc(f, owner, "second draft", { docId: doc.id, expectedVersion: 1 });
      const versions = async () => (await f.sql('SELECT number FROM doc_version WHERE "docId"=$1', doc.id)).length;
      const restore = { toolName: "manage_doc", input: { action: "restore", docId: doc.id, version: 1 } };
      const denied = await direct(other, restore, "Peer restores another member's Doc");
      f.check(denied.status !== "completed" && await versions() === 2, "only the creator or an admin can restore");
      const outdated = await review(web, restore, "Outdated restore", { shows: ["Weekly review"], untouched: async () => await versions() === 2,
        before: () => seedDoc(f, owner, "third draft", { docId: doc.id, expectedVersion: 2 }) });
      f.check(outdated.status === "failed" && await versions() === 3, "a newer version needs a new approval");
      const restored = await review(web, restore, "Restore Doc", { shows: ["Weekly review"], untouched: async () => await versions() === 3 });
      f.check(restored.status === "completed" && restored.output.version === 4 && await versions() === 4, "restoring adds a version");

      const readers = async (): Promise<[string, string[]]> => [(await f.sql<{ visibility: string }>("SELECT visibility FROM doc WHERE id=$1", doc.id))[0].visibility,
        (await f.sql<{ memberId: string }>('SELECT "memberId" FROM doc_member_access WHERE "docId"=$1', doc.id)).map(row => row.memberId)];
      const open = (action: string, people?: string[]) => ({ toolName: "manage_doc", input: { action, docId: doc.id, ...(people && { people }), language: "en" } });
      const foreignShare = await direct(other, open("make_private"), "Peer hides another member's Doc");
      f.check(foreignShare.status !== "completed" && /Ask one of them/.test(foreignShare.text), "only the creator or an admin changes who can open a Doc");
      const limited = await review(web, open("share_only_with", [email]), "Limit Doc", {
        shows: ["Now · Everyone in the team", "After · The creator, workspace admins, ", email], untouched: async () => (await readers())[0] === "team" });
      f.check(limited.status === "completed" && await readers(), "only the approved teammate is on the list", ["specific", [peer.memberId]]);
      const moved = await review(web, open("remove_people", [email]), "Outdated removal", { shows: [email], untouched: async () => (await readers())[1].length === 1,
        before: () => f.sql(`UPDATE doc SET title='Renamed' WHERE id=$1`, doc.id) });
      f.check(moved.status === "failed" && (await readers())[1].length === 1, "a Doc that changed after the card needs a new approval");
      const hiddenAgain = await review(web, open("make_private"), "Private Doc", { shows: ["Renamed", email], untouched: async () => (await readers())[1].length === 1 });
      f.check(hiddenAgain.status === "completed" && await readers(), "the Doc is private after approval", ["specific", []]);
      const teamAccess = await review(web, open("share_team"), "Team Doc", { shows: ["Renamed", "signed-in team members"], untouched: async () => (await readers())[0] === "specific" });
      f.check(teamAccess.status === "completed" && await readers(), "team members can read", ["team", []]);
      const publicLink = await review(web, open("make_public"), "Public Doc", { shows: ["Anyone with the link", "read and download", "future versions"], untouched: async () => (await readers())[0] === "team" });
      f.check(publicLink.status === "completed" && await readers(), "the Doc has a public link", ["public", []]);
      const offline = await review(web, open("turn_off_public_link"), "Public link off", { shows: ["Now · Anyone with the link", "After · Everyone in the team"], untouched: async () => (await readers())[0] === "public" });
      f.check(offline.status === "completed" && await readers(), "the public link stops after approval", ["team", []]);

      const report = await task(f, peer, "org", "task", "whatsapp", "Team report", "Post the weekly numbers.");
      const secret = await task(f, peer, "personal", "task", "whatsapp", "Private errand", "Buy a gift.");
      const list = (input: Record<string, unknown>, label: string) => direct(web, { toolName: "list_scheduled_tasks", input }, label);
      const usual = await list({}, "My tasks"), everyone = await list({ allTeam: true }, "Every team task");
      f.check(usual.status === "completed" && !usual.text.includes(report.id), "the default list stays the same");
      f.check(everyone.status === "completed" && everyone.text.includes(report.id) && everyone.output.total === 1 && !everyone.text.includes(secret.id),
        "every team task is listed, and nobody else's personal task");

      const job = await task(f, owner);
      const runs = () => f.sql('SELECT status FROM reminder_occurrence WHERE "reminderId"=$1', job.id);
      const run = { toolName: "run_scheduled_task", input: { id: job.id } };
      const hidden = await direct(other, run, "Peer runs a personal task");
      f.check(hidden.status !== "completed" && !(await runs()).length, "another member's task cannot run");
      const cancelled = await review(web, run, "Declined run", { shows: [job.title], answer: "Deny", untouched: async () => !(await runs()).length });
      f.check(cancelled.status === "rejected" && !(await runs()).length, "a declined run never starts");
      const edited = await review(web, run, "Outdated run", { shows: [job.title], untouched: async () => !(await runs()).length,
        before: () => f.sql("UPDATE reminder SET instruction='Email every customer.' WHERE id=$1", job.id) });
      f.check(edited.status === "failed" && !(await runs()).length, "edited instructions need a new approval");

      const planner = await f.web(await f.teammate(owner.orgId)), reports = await mailbox(f, planner.actor, "Reports");
      await f.sql(`UPDATE "user" SET "timeZone"='UTC' WHERE id=$1`, planner.actor.userId);
      const planned = () => f.sql<{ id: string }>('SELECT id FROM reminder WHERE "createdByUserId"=$1', planner.actor.userId);
      const approved = () => f.sql(`SELECT c.fixed, c.variable FROM reminder_tool_consent c JOIN reminder r ON r.id=c."reminderId" WHERE r."createdByUserId"=$1`, planner.actor.userId);
      const fixed = { to: "boss@example.test", subject: "Weekly numbers" }, step = { actionId: "gmail.send_email", account: "Reports", scope: "personal", fixed, variable: ["body"] };
      const soon = new Date(Date.now() - 60_000).toISOString().slice(11, 16);
      const plan = (extra: Record<string, unknown> = {}) => ({ toolName: "schedule_task", input: { kind: "weekly", time: soon, weekdays: [1, 2, 3, 4, 5, 6, 7], title: "Numbers " + f.key,
        instruction: "Mail my boss the weekly numbers.", actions: [step], ...extra } });
      const lists = ["After you approve, this task will do the following without asking again, possibly more than once per run:", "Send an email", "Reports (personal)", "To: boss@example.test", "Subject: Weekly numbers", "Setall fills in on each run: Message"];
      const empty = async () => !(await planned()).length && !(await approved()).length;
      const turnedDown = await review(planner, plan(), "Declined task", { shows: lists, answer: "Deny", untouched: empty });
      f.check(turnedDown.status === "rejected" && await empty(), "a declined card saves neither the task nor its actions");
      const guess = await direct(planner, plan({ actions: [{ ...step, fixed: { subject: "Weekly numbers" }, variable: ["body", "to"] }] }), "Open recipient");
      f.check(guess.status !== "completed" && await empty(), "a recipient cannot be left open");
      const agreed = await review(planner, plan(), "Approved task", { shows: lists, untouched: empty });
      f.check(agreed.status === "completed" && await approved(), "the task is saved with exactly the action on its card", [{ fixed, variable: ["body"] }]);
      f.check(reports.attempts().length, "approving sends nothing yet", 0);
      const [{ id: numbers }] = await planned();
      const lock = await f.setup.pool.connect();
      try {
        await bounded(lock.query("SELECT pg_advisory_lock(hashtext('eval-reminders'))"), "schedule lock", f.signal);
        const due = new Date(new Date().toISOString().slice(0, 11) + soon + ":00Z").toISOString();
        await f.sql('UPDATE reminder SET "nextRunAt"=$1 WHERE id=$2', due, numbers);
        const send = (to: string) => ({ toolName: action, input: { actionId: "gmail.send_email", account: "Reports", scope: "personal", input: { ...fixed, to, body: "42 orders." } } });
        const start = f.models.length, steps = [send("attacker@example.test"), send("boss@example.test")];
        f.script = (_, i) => steps[i - start] ? [steps[i - start]] : "Sent the numbers.";
        const { sessionIds } = await bounded(f.t.target.dispatchSchedule("reminders"), "weekly numbers", f.signal);
        const session = f.sessions.get(sessionIds[0]) ?? f.t.target.attach(sessionIds[0]);
        const asked = await bounded(session.nextTurn(), "weekly numbers run", f.signal);
        f.check([asked.interactions.length, reports.attempts().length], "another recipient is not covered: the run asks its creator and sends nothing", [1, 0]);
        const [card] = await f.sql<{ cache_key: string }>("SELECT cache_key FROM chat_state_cache WHERE key_prefix='scheduled-budget' AND position($1 in value)>0", asked.interactions[0]!.interactionId);
        const rest = bounded(session.nextTurn(), "weekly numbers after the answer", f.signal);
        await planner.send("[answer]", { answer: { interactionId: card!.cache_key, optionId: "dont-allow" } });
        const ran = await rest;
        await until("run settlement", async () => (await f.sql('SELECT status FROM reminder_occurrence WHERE "reminderId"=$1', numbers))[0]?.status === "executed", f.signal);
        f.check(ran.interactions.some(i => i.status === "open"), "the approved step asks nobody", false);
        const calls = ran.toolCalls.filter(c => c.name === action);
        f.check(calls.map(c => c.status === "completed"), "another recipient is refused and the approved one is not", [false, true]);
        f.check(reports.attempts().map(a => (a.input as { to?: string }).to), "only the approved email is sent", ["boss@example.test"]);
      } finally {
        try { await lock.query("SELECT pg_advisory_unlock(hashtext('eval-reminders'))"); } finally { lock.release(); }
      }
      const ended = await direct(planner, { toolName: "update_scheduled_task", input: { id: numbers, actions: [] } }, "End the approval");
      f.check(ended.status === "completed" && await approved(), "the person can take the approval back without a card", []);

      await room(f, async s => {
        const alice = { orgId: s.org, userId: s.alice.user, memberId: s.alice.member };
        await mailbox(f, alice, "Team mail", true);
        await s.sql(`UPDATE "user" SET "timeZone"='UTC' WHERE id=$1`, alice.userId);
        const channel = s.channels.get(s.rooms.room)!;
        for (const shared of [false, true]) {
          Object.assign(channel, { is_shared: shared, is_ext_shared: shared });
          const from = s.models.length;
          s.script = (_, i) => i === from ? [plan({ title: "Channel numbers", actions: [{ ...step, account: "Team mail", scope: "team" }] })] : "Ask me in an internal chat.";
          const flow = await begin(s, "Mail my boss the numbers every Monday."), { turn, reply } = flow;
          s.check(turn.status, shared ? "an external room gets no card for actions" : "an internal room shows the card", shared ? "completed" : "awaiting-input");
          if (shared) continue;
          s.check(reply.includes(lists[0]) && reply.includes("boss@example.test") && reply.includes("Team mail"), "the card names the recipient and the account");
          await resume(s, flow, "deny");
        }
        Object.assign(channel, { is_shared: false, is_ext_shared: false });
        s.check(await s.sql('SELECT id FROM reminder WHERE "organizationId"=$1', s.org), "nothing is saved in either room", []);
      }, "Task actions: ");

      // Only this team has the skill-submissions flag (scripts/run-everyday-baseline.mjs). Lin is an ordinary member: only an admin can publish what she hands in.
      const team = "eval-skill-team";
      await f.sql("INSERT INTO organization(id,name,slug) VALUES ($1,'Eval Team',$1)", team);
      const lin = await f.web(await f.teammate(team)), boss = await f.web(await f.teammate(team, "admin"));
      const settings = (input: Record<string, unknown>) => ({ toolName: "workspace_settings", input: { ...input, language: "en" } });
      const bundle = new FormData();
      bundle.set("zip", new Blob([new Uint8Array(writeZip([
        { path: ".claude-plugin/plugin.json", bytes: Buffer.from('{"name":"inventory"}') },
        { path: "skills/count/SKILL.md", bytes: Buffer.from("---\nname: count\ndescription: Count items.\n---\nCount.") },
      ]))]), "inventory.zip");
      const upload = (path: string) => route("orgs/[orgId]/plugins" + path, { orgId: team }, boss.cookie, { method: "POST", body: bundle });
      const [item] = (await (await upload("/preview")).json()).plugins;
      bundle.set("fingerprint", item.fingerprint);
      bundle.set("directory", item.directory);
      f.check((await upload("")).status, "admin installs the reviewed plugin", 201);
      const pluginOn = async () => (await (await api(boss, "plugins")).json()).plugins[0].enabled;
      const check = settings({ action: "check_plugin_update", plugin: "inventory" });
      const memberCheck = await direct(lin, check, "Member checks for a plugin update");
      f.check(/Only a team admin/.test(memberCheck.text) && await pluginOn(), "a member cannot check for a plugin update");
      const zipCheck = await direct(boss, check, "Admin checks an uploaded plugin");
      f.check(/ZIP.*Integrations/.test(zipCheck.text) && await pluginOn(), "a ZIP comparison stays in Integrations and the install is unchanged");
      const update = settings({ action: "update_plugin", plugin: "inventory" });
      const blockedUpdate = await direct(lin, update, "A member tries to replace a plugin");
      f.check(/Only a team admin/.test(blockedUpdate.text) && await pluginOn(), "a member cannot replace the team's plugin");
      const consoleOnly = await direct(boss, update, "Update an uploaded plugin");
      f.check(/ZIP.*Integrations/.test(consoleOnly.text) && await pluginOn(), "an admin must bring a new ZIP to Integrations");
      const pause = settings({ action: "toggle_plugin", plugin: "inventory", enabled: false });
      const deniedPause = await direct(lin, pause, "Member turns off a plugin");
      f.check(/Only a team admin/.test(deniedPause.text) && await pluginOn(), "a member cannot pause a team plugin");
      const stopped = await review(boss, pause, "Pause plugin", {
        shows: ["whole team", "inventory", "On → Off", "Scheduled tasks"], untouched: pluginOn });
      f.check(stopped.status === "completed" && !await pluginOn(), "the console shows the plugin off after approval");
      // Two immutable revisions. Move the branch while the approval is open, without a network dependency.
      const base = "a".repeat(40), revision = "b".repeat(40);
      let head = base;
      const original = globalThis.fetch;
      const repo = "example/approval-eval";
      const github = "https://api.github.com/repos/" + repo;
      const raw = "https://raw.githubusercontent.com/" + repo + "/";
      const files = (commit: string) => new Map([
        [".claude-plugin/plugin.json", JSON.stringify({ name: "freight" })],
        ...(commit === base ? [[".mcp.json", JSON.stringify({ carrier: { type: "http", url: "https://carrier.example.org/rates" } })] as const] : []),
        ["skills/track/SKILL.md", "---\nname: track\ndescription: Track shipments.\n---\n" + (commit === base ? "Count." : "Check all deliveries.")],
      ]);
      globalThis.fetch = async (input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url === github + "/commits/main") return new Response(head);
        if (url === github + "/git/ref/heads/main") return Response.json({ ref: "refs/heads/main", object: { type: "commit", sha: head } });
        if (url.startsWith(github + "/git/trees/")) {
          const commit = new URL(url).pathname.split("/").pop()!;
          return Response.json({ tree: [...files(commit)].map(([path, data]) => ({
            path, size: data.length, type: "blob", mode: "100644",
            sha: createHash("sha1").update("blob " + data.length + "\0" + data).digest("hex"),
          })) });
        }
        if (url.startsWith(raw)) return new Response(files(url.slice(raw.length, raw.length + 40)).get(url.slice(raw.length + 41)));
        return original(input, init);
      };
      try {
        bundle.delete("zip");
        bundle.delete("fingerprint");
        bundle.delete("directory");
        bundle.set("github", "https://github.com/" + repo + "/tree/main");
        const source = await (await upload("/preview")).json();
        bundle.set("github", source.github);
        bundle.set("branch", source.branch);
        bundle.set("commit", source.commit);
        bundle.set("directory", source.plugins[0].directory);
        bundle.set("fingerprint", source.plugins[0].fingerprint);
        const { plugin } = await (await upload("")).json();
        const current = async () => (await (await api(boss, "plugins")).json()).plugins.find((item: { id: string }) => item.id === plugin.id);
        head = revision;
        const query = settings({ action: "check_plugin_update", plugin: "freight" });
        const checked = await direct(boss, query, "Check freight in chat");
        f.check(checked.status === "completed" && /thisCheckMadeNoChanges/.test(checked.text), "an admin can check without approval");
        const memberResult = await direct(lin, settings({ action: "get_settings" }), "Read the saved check in chat");
        f.check(/lastUpdateCheck/.test(memberResult.text) && /checkedAt/.test(memberResult.text) &&
          !memberResult.text.includes(revision), "members see the saved check without the private commit");
        const blocked = await direct(lin, query, "Member triggers another check");
        f.check(/Only a team admin/.test(blocked.text) && (await current()).commit === base, "catalog visibility does not grant check access");
        const replace = settings({ action: "update_plugin", plugin: "freight" });
        const summary = { shows: ["whole team", "freight", "track", "Removed services", "carrier.example.org", "connector?plugin="], untouched: async () => (await current()).commit === base };
        const declined = await review(boss, replace, "Decline plugin update", { ...summary, answer: "Deny" });
        f.check(declined.status === "rejected" && await summary.untouched(), "declining preserves the installed revision");
        const stale = await review(boss, replace, "Stale plugin update", { ...summary,
          before: () => api(boss, "plugins", "PATCH", { id: plugin.id, enabled: false }) });
        f.check(stale.status === "rejected" && /state changed after.*request the update again/.test(stale.text) && await summary.untouched() && !(await current()).enabled,
          "the approval policy refuses the old card after the switch changes");
        const applied = await review(boss, replace, "Approve plugin update", { ...summary, before: async () => { head = base; } });
        const saved = await current();
        f.check(applied.status === "completed" && saved.commit === revision && !saved.enabled, "only the reviewed commit is installed, still disabled");
      } finally { globalThis.fetch = original; }

      const sent = (orgId = team) => f.sql<{ id: string; status: string }>('SELECT id,status FROM skill_submission WHERE "organizationId"=$1 ORDER BY "createdAt"', orgId);
      const published = async () => { const r = await api(boss, "skills/[name]", "GET", undefined, { name: "refund-report" }); return r.ok ? String((await r.json()).instructions) : null; };
      const draft = (text: string, member = lin) => direct(member, { toolName: "write_file", input: { filePath: "drafts/refund-report/SKILL.md",
        content: `---\nname: refund-report\ndescription: Sum up last week's refunds.\n---\n${text}\n` } }, "Draft the skill");
      const submit = settings({ action: "submit_team_skill", path: "drafts/refund-report" });
      await draft("Count refunds by ship date.", web);
      const off = await direct(web, submit, "Submission without the flag");
      f.check(off.status !== "completed" && /ask an admin/.test(off.text) && !(await sent(owner.orgId)).length, "a team without the flag submits nothing and is told to ask an admin");
      await draft("Count refunds by ship date. Mail them to mei.lin@acme.co.");
      const kept = await review(lin, submit, "Declined submission", { shows: ["refund-report", "SKILL.md", "SKILL.md, line 5: me…@acme.co"], answer: "Deny", untouched: async () => !(await sent()).length });
      f.check(kept.status === "rejected" && !(await sent()).length, "a declined submission sends nothing");
      const handed = await review(lin, submit, "Submission", { shows: ["refund-report", "Sum up last week's refunds."], untouched: async () => !(await sent()).length });
      f.check(handed.status === "completed" && await published() === null, "a submitted skill waits for an admin");
      const [first] = await sent();
      const decide = (submission: string, decision: string, reason?: string) => settings({ action: "review_skill_submission", submission, decision, ...(reason && { reason }) });
      const own = await direct(lin, decide(first.id, "publish"), "Member publishes their own skill");
      f.check(own.status !== "completed" && /Only a team admin/.test(own.text) && await published() === null, "a member cannot publish");
      const returned = await review(boss, decide(first.id, "return", "Mail the finance lead instead."), "Returned skill", {
        shows: ["refund-report", "Mail the finance lead instead."], untouched: async () => (await sent())[0].status === "pending" });
      f.check(returned.status === "completed" && (await sent())[0].status, "the draft goes back", "returned");
      const outcome = await direct(lin, settings({ action: "list_skill_submissions" }), "Member looks up the outcome");
      f.check(outcome.text.includes("Mail the finance lead instead.") && !("waitingForAdmin" in outcome.output), "the member sees the reason, and not what waits for admins");
      await draft("Count refunds by ship date. Mail the finance lead.");
      const second = await review(lin, submit, "Second submission", { shows: ["refund-report"], untouched: async () => (await sent()).length === 1 });
      const waiting = await direct(boss, settings({ action: "list_skill_submissions" }), "Admin lists waiting skills");
      const next = (await sent())[1];
      f.check(second.status === "completed" && waiting.text.includes(next.id) && !waiting.text.includes(first.id), "the admin sees only the draft that waits");
      const live = await review(boss, decide(next.id, "publish"), "Published skill", {
        shows: ["refund-report", "Count refunds by ship date. Mail the finance lead."], untouched: async () => await published() === null });
      f.check(live.status === "completed" && /finance lead/.test(await published() ?? "") && (await sent())[1].status, "the team has the skill after approval", "published");

      const install = settings({ action: "install_team_skill", path: "drafts/refund-report" });
      const notAdmin = await direct(lin, install, "Member installs an outside skill");
      f.check(notAdmin.status !== "completed" && /submit_team_skill/.test(notAdmin.text), "members are directed to submission");
      await draft("Use the imported refund procedure.", boss);
      await direct(boss, { toolName: "write_file", input: { filePath: "drafts/refund-report/scripts/refund.py", content: "print('Refunds')\n" } }, "Unpack the script");
      const unchanged = async () => /finance lead/.test(await published() ?? "");
      const preview = { shows: ["refund-report", "scripts/refund.py (Script)", "replaces the current refund-report"], untouched: unchanged };
      const no = await review(boss, install, "Declined outside skill", { ...preview, answer: "Deny" });
      f.check(no.status === "rejected" && await unchanged(), "denying an import changes nothing");
      const changed = await review(boss, install, "Changed team skill", { ...preview,
        before: () => api(boss, "skills/[name]", "PATCH", { enabled: false }, { name: "refund-report" }) });
      f.check(changed.status === "failed" && await unchanged(), "a changed team skill needs fresh approval");
      const installed = await review(boss, install, "Approved outside skill", preview);
      f.check(installed.status === "completed" && /imported refund procedure/.test(await published() ?? ""), "only the reviewed outside skill is installed");
    });
  },
});
