import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { mailbox } from "../user-cases/mail";
import { task } from "../user-cases/schedules";
import { seedDoc } from "../user-cases/storage";
import { everyday } from "./fixture";
import { direct, review } from "./parity";

export default defineEval<typeof config>({
  description: "Accounts, Docs and tasks change in chat only for their owner, after a card, and never from an outdated card.",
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

      const admin = await f.web(await f.teammate(owner.orgId, "admin")), sales = await mailbox(f, owner, "Sales inbox", true);
      await f.sql('UPDATE connection SET "allowExternalChannels"=true WHERE id=$1', sales.row);
      const isOpen = async () => (await f.sql<{ open: boolean }>('SELECT "allowExternalChannels" AS open FROM connection WHERE id=$1', sales.row))[0].open;
      const close = account({ action: "close_external_access", account: "Sales inbox" });
      const barred = await direct(other, close, "Member closes a team account to outsiders");
      f.check(/Only a team admin/.test(barred.text) && await isOpen(), "only an admin closes a team account");
      const closed = await review(admin, close, "Close team account", { shows: ["Sales inbox", "Allow in external channels", "On → Off"], untouched: isOpen });
      f.check(closed.status === "completed" && await isOpen(), "the account is closed after approval", false);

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
