import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { mailbox } from "../user-cases/mail";
import { task } from "../user-cases/schedules";
import { seedDoc } from "../user-cases/storage";
import { everyday } from "./fixture";
import { direct, review } from "./parity";

export default defineEval<typeof config>({
  description: "Accounts, Docs and tasks change in chat only for their owner, after a card, and never from an outdated card. Team tasks are listed for every member.",
  tags: ["everyday-protocol", "everyday-core"],
  timeoutMs: 120_000,
  async test(t) {
    await everyday(t, async f => {
      const owner = await f.member(), peer = await f.teammate(owner.orgId), web = await f.web(owner), other = await f.web(peer);
      const [{ email }] = await f.sql<{ email: string }>('SELECT email FROM "user" WHERE id=$1', peer.userId);

      const box = await mailbox(f, owner, "Support inbox");
      const label = async () => (await f.sql('SELECT "accountLabel" FROM connection WHERE id=$1', box.row))[0].accountLabel;
      const shares = () => f.sql('SELECT "memberId" FROM connection_member_access WHERE "connectionId"=$1', box.row);
      const account = (input: Record<string, unknown>) => ({ toolName: "connector_manage_account", input: { service: "gmail", ...input } });
      const share = account({ action: "share", account: "Support inbox", teammates: [email] });
      const foreign = await direct(other, share, "Peer shares an account they do not own");
      f.check(foreign.status !== "completed" && !(await shares()).length, "only the owner can share");
      const shared = await review(web, share, "Share account", { shows: ["Support inbox", email], untouched: async () => !(await shares()).length });
      f.check(shared.status === "completed", "sharing completes");
      f.check(await shares(), "shared with exactly that teammate", [{ memberId: peer.memberId }]);
      const renamed = await review(web, account({ action: "rename", renames: [{ account: "Support inbox", scope: "personal", newName: "Help desk" }] }),
        "Rename account", { shows: ["Support inbox", "Help desk"], untouched: async () => await label() === "Support inbox" });
      f.check(renamed.status === "completed" && await label() === "Help desk", "account renamed after approval");
      const left = await review(other, account({ action: "leave_shared", account: "Help desk" }), "Leave shared account",
        { shows: ["Help desk"], untouched: async () => (await shares()).length === 1 });
      f.check(left.status === "completed" && !(await shares()).length && (await box.state())?.status === "active", "leaving keeps the owner's account");

      const personal = async () => (await f.sql('SELECT "ownerMemberId" FROM connection WHERE id=$1', box.row))[0].ownerMemberId === owner.memberId;
      const whole = await review(web, account({ action: "share_team", account: "Help desk" }), "Whole team", {
        shows: ["Help desk", "All team members"], untouched: personal });
      f.check(whole.status === "completed" && !await personal(), "everyone can use the account");
      const take = await review(web, account({ action: "make_personal", account: "Help desk" }), "Take account back", {
        shows: ["Help desk", "You become the owner"], untouched: async () => !await personal() });
      f.check(take.status === "completed" && await personal(), "the account is personal again");
      await review(web, account({ action: "share", account: "Help desk", teammates: [email] }), "Grant again", {
        shows: [email], untouched: async () => !(await shares()).length });
      const revoked = await review(web, account({ action: "remove_teammate", account: "Help desk", teammates: [email] }), "Revoke grant", {
        shows: [email, "On → Off"], untouched: async () => (await shares()).length === 1 });
      f.check(revoked.status === "completed" && !(await shares()).length, "the selected grant was removed");
      const admin = await f.web(await f.teammate(owner.orgId, "admin")), sales = await mailbox(f, owner, "Sales inbox", true);
      await f.sql('UPDATE connection SET "allowExternalChannels"=true WHERE id=$1', sales.row);
      const isOpen = async () => (await f.sql<{ open: boolean }>('SELECT "allowExternalChannels" AS open FROM connection WHERE id=$1', sales.row))[0].open;
      const close = account({ action: "close_external_access", account: "Sales inbox" });
      const barred = await direct(other, close, "Member closes a team account to outsiders");
      f.check(/Only a team admin/.test(barred.text) && await isOpen(), "only an admin closes a team account");
      const closed = await review(admin, close, "Close team account", { shows: ["Sales inbox", "Allow in external channels", "On → Off"], untouched: isOpen });
      f.check(closed.status === "completed" && await isOpen(), "the account is closed after approval", false);

      const reopened = await review(admin, account({ action: "open_external_access", account: "Sales inbox" }), "Open team account", {
        shows: ["Sales inbox", "Off → On", "People outside"], untouched: async () => !await isOpen() });
      f.check(reopened.status === "completed" && await isOpen(), "the admin allowed external use");

      f.setup.connector.addActions([{ actionId: "googledrive.files.list", service: "googledrive", operationType: "read", description: "List files.",
        inputSchema: { type: "object", properties: {}, required: [] } }]);
      const drive = await mailbox(f, owner, "Work files", false, "googledrive");
      const answers = async () => (await f.sql(`SELECT id FROM event_source WHERE "connectionId"=$1 AND "appTriggerId"='waka.google_comments'`, drive.row)).length;
      const comments = (enabled: boolean) => ({ toolName: "connector_manage_account",
        input: { service: "googledrive", action: "comment_requests", account: "Work files", enabled, language: "en" } });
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
    });
  },
});
