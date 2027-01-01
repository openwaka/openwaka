import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { begin, has, preview, resume, scriptedTurn } from "../slack/flows";
import { bounded, until } from "../slack/observe";
import { id } from "../user-cases/fixture";
import { blobs } from "../user-cases/storage";
import { telegram } from "../user-cases/telegram";
import { api, everyday, room, turn } from "./fixture";
import { direct, managed, MANAGEMENT, review, scheduledTools } from "./parity";

export default defineEval<typeof config>({
  description: "Team settings change in chat only after an admin approves the exact current plan, and only in internal chats.",
  tags: ["everyday-protocol", "everyday-core"],
  timeoutMs: 180_000,
  async test(t) {
    await everyday(t, async f => {
      const member = await f.member(), org = member.orgId;
      const admin = await f.web(await f.teammate(org, "admin")), web = await f.web(member);
      const team = async () => (await f.sql<{ name: string; timeZone: string | null }>('SELECT name,"timeZone" FROM organization WHERE id=$1', org))[0];
      const invited = () => f.sql('SELECT email,role FROM invitation WHERE "organizationId"=$1 ORDER BY email', org);
      const settings = (input: Record<string, unknown>) => ({ toolName: "workspace_settings", input });
      const { name } = await team();

      const read = await direct(web, settings({ action: "get_settings" }), "Member reads team settings");
      f.check(read.output.name === name && read.output.isAdmin === false, "member reads current settings");
      const refused = await direct(web, settings({ action: "update_org", name: "Taken over" }), "Member renames the team");
      f.check(refused.status !== "completed" && /Only a team admin/.test(refused.text) && (await team()).name === name, "member cannot change the team");
      const own = await direct(web, { toolName: "user_settings", input: { action: "update", timeZone: "Asia/Singapore" } }, "Member changes their own time zone");
      const zones = await f.sql('SELECT id,"timeZone" FROM "user" WHERE id IN ($1,$2)', member.userId, admin.actor.userId);
      f.check(own.status === "completed" && zones.every(u => (u.timeZone === "Asia/Singapore") === (u.id === member.userId)), "own setting applies only to the requester");

      const storage = await blobs(f);
      await storage.objects().put(org + "/team/skills/weekly-brief/SKILL.md", Buffer.from("---\nname: weekly-brief\ndescription: Weekly brief.\n---\nPrepare a weekly report."));
      const skill = () => api(admin, "skills/[name]", "GET", undefined, { name: "weekly-brief" }).then(r => r.json());
      const disabled = await review(admin, settings({ action: "toggle_team_skill", skill: "weekly-brief", enabled: false }), "Team skill", {
        shows: ["weekly-brief", "On → Off"], untouched: async () => (await skill()).enabled === true });
      f.check(disabled.status === "completed" && (await skill()).enabled === false, "team skill is off");
      const tgId = id();
      await f.sql('INSERT INTO telegram_binding ("memberId","telegramUserId","boundAt") VALUES ($1,$2,now())', member.memberId, tgId);
      const linked = async () => !!(await f.sql('SELECT 1 FROM telegram_binding WHERE "memberId"=$1', member.memberId)).length;
      const unlink = await review(web, settings({ action: "disconnect_chat_app", app: "telegram" }), "Disconnect Telegram", {
        shows: ["Telegram", "On → Off", "results from your automations no longer arrive there", "a new conversation starts"], untouched: linked });
      f.check(unlink.status === "completed" && !await linked(), "a member can unlink their own chat");
      const preference = "Put decisions first.";
      const note = await direct(web, { toolName: "user_settings", input: { action: "remember_context", preference } }, "Save my report preference");
      const mine = await (await api(web, "personal-context")).json();
      const theirs = await (await api(admin, "personal-context")).json();
      f.check(note.status === "completed" && note.output.saved === true && !note.text.includes(preference) &&
        mine.instructions === "- " + preference && !theirs.instructions, "private context is saved only for the speaker");
      // Providers cache the conversation behind the system prompt, so a saved note must not change it.
      const system = (prompt: string) => JSON.stringify((JSON.parse(prompt) as { role: string }[]).filter(m => m.role === "system"));
      const cached = system(f.models.at(-1)!), next = await turn(web, [], "Draft the weekly report");
      f.check(f.models.at(-1)!.includes(preference) && next.open.length === 0, "the next turn knows the new note");
      f.check(system(f.models.at(-1)!) === cached, "a saved note leaves the cached system prompt unchanged");

      // The member and the admin each have a conversation with the same ID.
      const job = id().replaceAll("-", "").slice(0, 24), chat = await f.web(member, job), theirChat = await f.web(admin.actor, job);
      for (const one of [chat, theirChat]) await turn(one, [], "Compare the offers", [], { job: { title: "Offers" } });
      const keep = (conversation: Record<string, unknown>) => ({ toolName: "user_settings", input: { action: "change_conversation", conversation } });
      const found = async (one: typeof chat, archived: boolean) => {
        const list = await api(one, "jobs", "GET", undefined, {}, archived ? "?archived=1" : "");
        return (await list.json() as { mine: { id: string; title: string; state: string; pinnedAt: string | null }[] }).mine.find(item => item.id === job);
      };
      // The answer is written a moment after the turn ends. Until then the last message is the person's or a card.
      const answered = (one: typeof chat) => until("Setall's answer", async () => JSON.stringify((await one.history()).messages.at(-1)).includes("Done."), f.signal);
      const archived = await direct(chat, keep({ archived: true }), "Archive this conversation");
      await answered(chat);
      f.check(archived.status === "completed" && !!await found(chat, true) && !await found(chat, false),
        "a conversation archived in chat stays archived after Setall's answer");
      f.check(!!await found(theirChat, false), "a colleague's conversation with the same ID stays in their list");
      const kept = await direct(chat, keep({ title: "Office chairs", pinned: true }), "Rename and pin this conversation");
      await answered(chat);
      const back = await found(chat, false);
      f.check([kept.output.previousTitle, back?.title, !!back?.pinnedAt], "Setall's next answer brings it back, renamed and pinned", ["Offers", "Office chairs", true]);
      const main = await direct(web, keep({ archived: true }), "Archive the main chat");
      f.check(main.status !== "completed" && /main chat/.test(main.text), "the main chat cannot be archived");
      const { session: both } = await theirChat.park([keep({ archived: true }), settings({ action: "update_org", name: "Paper Kite" })], "Archive this and rename the team");
      // The conversation is marked as waiting a moment after the card is written.
      await until("the open card", async () => (await found(theirChat, false))?.state === "asks", f.signal);
      f.check(!await found(theirChat, true), "a card in the same turn keeps the conversation in the list");
      await theirChat.send("Deny");
      await bounded(both.nextTurn(), "Answered card", f.signal);
      await answered(theirChat);
      f.check(!!await found(theirChat, true) && (await team()).name === name, "it is archived once the card is answered");

      const rename = settings({ action: "update_org", name: "Paper Kite" });
      const unchanged = async () => (await team()).name === name;
      const declined = await review(admin, rename, "Declined rename", { shows: [name, "Paper Kite"], answer: "Deny", untouched: unchanged });
      f.check(declined.status === "rejected" && await unchanged(), "a declined card changes nothing");
      const stale = await review(admin, rename, "Stale rename", { shows: [name, "Paper Kite"], untouched: unchanged,
        before: () => f.sql("UPDATE organization SET name='Harbor' WHERE id=$1", org) });
      f.check(stale.status === "failed" && (await team()).name === "Harbor", "a change after the card needs a new approval");
      const saved = await review(admin, rename, "Approved rename", { shows: ["Harbor", "Paper Kite"], untouched: async () => (await team()).name === "Harbor" });
      f.check(saved.status === "completed" && (await team()).name === "Paper Kite", "the approved name is saved");

      const routine = async () => (await f.sql<{ status: string }>("SELECT status FROM proactive_routine_state WHERE \"organizationId\"=$1 AND kind='workflow_discovery'", org))[0]?.status ?? null;
      const cover = async () => (await f.sql<{ coverOutOfOffice: boolean }>('SELECT "coverOutOfOffice" FROM organization WHERE id=$1', org))[0].coverOutOfOffice;
      const started = await review(admin, settings({ action: "toggle_system_routine", routine: "workflow_discovery", enabled: true }), "Started routine", { shows: ["Workflow Discovery"], untouched: async () => await routine() === null });
      f.check(started.status === "completed" && await routine() === "active", "a routine starts only after approval");
      const covered = await review(admin, settings({ action: "update_org", coverOutOfOffice: true }), "Out-of-office cover", { shows: ["out-of-office"], untouched: async () => !await cover() });
      f.check(covered.status === "completed" && await cover(), "cover turns on after approval");
      const browser = async () => (await f.sql<{ cloudBrowserEnabled: boolean }>('SELECT "cloudBrowserEnabled" FROM organization WHERE id=$1', org))[0].cloudBrowserEnabled;
      const websites = settings({ action: "update_org", cloudBrowserEnabled: true });
      const tried = await direct(web, websites, "Member turns on the cloud browser");
      f.check(tried.status !== "completed" && /Only a team admin/.test(tried.text) && !await browser(), "member cannot turn on the cloud browser");
      const opened = await review(admin, websites, "Cloud browser", { shows: ["Use websites in a cloud browser", "Off → On"], untouched: async () => !await browser() });
      f.check(opened.status === "completed" && await browser(), "the cloud browser turns on after approval");

      const inbox = f.setup.userCases.email, before = inbox.cursor(), address = id() + "@example.test";
      const invite = await review(admin, settings({ action: "invite_members", emails: [address] }), "Invitation", {
        shows: [address, "Paper Kite", "Member"], untouched: async () => !(await invited()).length && inbox.cursor() === before });
      f.check(invite.status === "completed" && inbox.cursor() === before + 1, "one invitation email after approval");
      f.check(await invited(), "invited as an ordinary member", [{ email: address, role: "member" }]);

      const listing = await direct(admin, settings({ action: "list_invitations" }), "Pending invitations");
      f.check(JSON.stringify(listing.output.invitations).includes(address), "an admin sees who was invited in a private chat");
      const again = await review(admin, settings({ action: "resend_invitations", emails: [address] }), "Invitation sent again", {
        shows: [address, "Paper Kite"], untouched: async () => inbox.cursor() === before + 1 });
      f.check(again.status === "completed" && inbox.cursor() === before + 2, "one more email after approval");
      const revoked = await review(admin, settings({ action: "revoke_invitations", emails: [address] }), "Revoked invitation", {
        shows: [address], untouched: async () => (await invited()).length === 1 });
      f.check(revoked.status === "completed" && await f.sql('SELECT status FROM invitation WHERE "organizationId"=$1', org), "the invitation is revoked", [{ status: "canceled" }]);

      const token = id(), profile = async () => (await f.sql('SELECT "wakaName",logo,"inviteToken" FROM organization WHERE id=$1', org))[0];
      await f.sql('UPDATE organization SET logo=$2,"inviteToken"=$3 WHERE id=$1', org, "data:image/png;base64,AAAA", token);
      const named = await review(admin, settings({ action: "update_org", wakaName: "Momo", logo: null }), "Setall's name and the team picture", {
        shows: ["Setall → Momo", "Team picture"], untouched: async () => !(await profile()).wakaName });
      f.check(named.status === "completed" && await profile(), "both are saved after approval", { wakaName: "Momo", logo: null, inviteToken: token });
      const unlinked = await review(admin, settings({ action: "turn_off_invite_link" }), "Invite link", {
        shows: ["Invite link", "On → Off"], untouched: async () => (await profile()).inviteToken === token });
      f.check(unlinked.status === "completed" && (await profile()).inviteToken === null && !f.models.some(prompt => prompt.includes(token)),
        "the link is off and never reached the model");

      const custom = id(), customApi = async () => (await f.sql('SELECT name,enabled,"allowExternalChannels" FROM custom_api WHERE id=$1', custom))[0];
      await f.sql(`INSERT INTO custom_api (id,"organizationId",name,slug,"baseUrl","allowedMethods","authType","authMeta","allowExternalChannels")
        VALUES ($1,$2,'Order desk','order-desk','https://api.example.test','["GET"]','bearer','{}',true)`, custom, org);
      const paused = await review(admin, settings({ action: "manage_custom_api", api: "Order desk", enabled: false, allowExternalChannels: false }), "Custom API", {
        shows: ["Order desk", "Allow in external channels", "On → Off"], untouched: async () => (await customApi()).enabled === true });
      f.check(paused.status === "completed" && await customApi(), "the API is off and closed", { name: "Order desk", enabled: false, allowExternalChannels: false });
      const method = await review(admin, settings({ action: "manage_custom_api", api: "Order desk", permission: { actionId: "GET", mode: "ask" } }), "API method", {
        shows: ["Order desk", "GET", "Auto", "Ask"], untouched: async () => !(await f.sql('SELECT mode FROM service_tool_policy WHERE source=\'custom_api\' AND "targetId"=$1', custom)).length });
      f.check(method.status === "completed" && method.output.mode === "ask", "GET now asks");

      const reopen = await review(admin, settings({ action: "manage_custom_api", api: "Order desk", allowExternalChannels: true }), "Open API", {
        shows: ["Order desk", "Off → On", "People outside"], untouched: async () => !(await customApi()).allowExternalChannels });
      f.check(reopen.status === "completed" && (await customApi()).allowExternalChannels, "API allows external use");
      const server = id();
      await f.sql(`INSERT INTO mcp_server (id,"organizationId",name,url,"updatedAt") VALUES ($1,$2,'Orders','https://example.test/mcp',now())`, server, org);
      const external = async () => (await f.sql('SELECT "allowExternalChannels" FROM mcp_server WHERE id=$1', server))[0].allowExternalChannels;
      const exposed = await review(admin, settings({ action: "manage_mcp_server", server: "Orders", allowExternalChannels: true }), "Open MCP", {
        shows: ["Orders", "Off → On", "People outside"], untouched: async () => !await external() });
      f.check(exposed.status === "completed" && await external(), "MCP allows external use");
      const link = id();
      await f.sql('INSERT INTO teams_connection (id,"organizationId","teamsTenantId") VALUES ($1,$2,$3)', link, org, id());
      const listed = () => f.sql("SELECT email,access FROM teams_access_entry WHERE connection_id=$1 ORDER BY email", link);
      const people = (teamsAccess: string | null) => settings({ action: "set_teams_access", emails: ["ana@example.test"], teamsAccess });
      const outsider = await direct(web, people("allow"), "Member limits Teams access");
      f.check(outsider.status !== "completed" && /Only a team admin/.test(outsider.text), "member cannot limit Teams access");
      const limited = await review(admin, people("allow"), "Teams access", {
        shows: ["ana@example.test", "Allowed", "only allowed people"], untouched: async () => !(await listed()).length });
      f.check(limited.status === "completed" && await listed(), "the approved person is on the Teams list", [{ email: "ana@example.test", access: "allow" }]);
      const emptied = await direct(admin, people(null), "Admin empties the Teams list");
      f.check(emptied.status !== "completed" && (await listed()).length === 1, "opening Teams to everyone stays in the console");
      for (const input of [{ action: "disconnect_chat_app", app: "teams" }, { action: "disconnect_chat_app", app: "slack" }, { action: "set_teams_setting", teamsSetting: "allowAutoJoin", enabled: false }]) {
        const kept = await direct(admin, settings(input), "Admin tries " + input.action);
        f.check(kept.status !== "completed" && (await listed()).length === 1, "disconnecting the team's apps and the Teams switches stay in the console");
      }

      f.check(managed(await scheduledTools(admin.actor)), "scheduled runs get no management tools", []);
      await room(f, async s => {
        await scriptedTurn(s, ["Ready."]);
        s.check(managed(s.models.at(-1)!.tools), "internal room offers every management tool", MANAGEMENT);
        // In one thread, each speaker's notes join the history and the cached prefix in front of it stays the same.
        const say = async (actor: "alice" | "bob", thread?: string, note?: string) => {
          const from = s.models.length;
          s.script = (_, i) => note && i === from ? [{ toolName: "user_settings", input: { action: "remember_context", preference: note } }] : "Done.";
          const { root, session } = await begin(s, "Draft the launch update.", { actor, thread });
          return { root, session, input: s.models.at(-1)!.input, tools: s.models.at(-1)!.tools };
        };
        const own = { alice: "Alice wants tables.", bob: "Bob wants bullets." };
        const noted = await say("alice", undefined, own.alice);
        await say("bob", noted.root, own.bob);
        const turns = [await say("alice", noted.root), await say("bob", noted.root), await say("alice", noted.root)];
        const newest = (input: string) => input.lastIndexOf(own.alice) > input.lastIndexOf(own.bob) ? "alice" : "bob";
        s.check(turns.every(turn => turn.session.id === noted.session.id), "both speakers share one conversation");
        s.check(turns.map(turn => newest(turn.input)), "the newest notes are the current speaker's", ["alice", "bob", "alice"]);
        s.check(turns.every(turn => system(turn.input) === system(turns[0].input) && JSON.stringify(turn.tools) === JSON.stringify(turns[0].tools)),
          "a new speaker leaves the cached system prompt and tools unchanged");
        // The conversation continues when the channel is shared with another company. The last member's notes stay behind.
        const channel = s.channels.get(s.rooms.room)!;
        Object.assign(channel, { is_shared: true, is_ext_shared: true });
        const external = await say("alice", noted.root);
        s.check(external.session.id === noted.session.id && external.input.lastIndexOf("No private notes apply") > external.input.lastIndexOf(own.alice) &&
          external.input.includes(own.alice), "an external audience ends the use of earlier notes");
        Object.assign(channel, { is_shared: false, is_ext_shared: false });
        const start = s.models.length;
        await preview(s, "The sample is ready.");
        s.check(s.models.length > start && s.models.slice(start).every(m => !managed(m.tools).length), "Slack Connect offers none");
        const before = s.models.length;
        s.script = (_, i) => i === before ? [settings({ action: "toggle_managed_skill", skill: "brand-kit", enabled: false })] : "Ask an admin.";
        const attempt = await begin(s, "Turn off the brand kit skill for everyone.");
        s.check(attempt.turn.status === "completed" && attempt.turn.toolCalls.some(c => c.name === "workspace_settings" && c.status !== "completed"),
          "a Slack member gets no card for a team change");

        const slack = (input: Record<string, unknown>) => ({ toolName: "update_slack_channel_settings", input: { language: "en", ...input } });
        const inChannel = async (label: string, input: Record<string, unknown>, shows: string[], saved: () => Promise<boolean>) => {
          const from = s.models.length;
          s.script = (_, i) => i === from ? [slack(input)] : "Saved.";
          const flow = await begin(s, label, { actor: "bob" });
          s.check(flow.posts.some(m => has(m, "approve")) && shows.every(text => flow.reply.includes(text)) && !await saved(), label + " waits for approval in the channel");
          await resume(s, flow, "approve");
          s.check(await saved(), label + " is saved after approval");
        };
        const model = "anthropic/claude-sonnet-5.6"; // The only model the offline server can select.
        await inChannel("Use Sonnet in this channel.", { defaultModel: model }, ["#room", "Claude Sonnet 5.6"], async () =>
          (await s.sql("SELECT default_model AS model FROM slack_channel_policy WHERE organization_id=$1 AND slack_channel_id=$2", s.org, s.rooms.room))[0]?.model === model);
        const outside = async () => (await s.sql("SELECT allow_external_prompt, thread_reply_mode FROM slack_channel_policy WHERE organization_id=$1 AND slack_channel_id=$2", s.org, s.rooms.connect))[0];
        await inChannel("Let outside people ask Setall in #connect.", { channel: "connect", externalPeopleCanAsk: true },
          ["#connect", "team's credits", "tools enabled for external channels", "publicly", "without review"], async () => {
            const row = await outside();
            return row?.allow_external_prompt === true && row.thread_reply_mode === "auto";
          });
        const paused = async () => (await s.sql('SELECT allow_external_channels AS allowed FROM slack_connection WHERE "organizationId"=$1', s.org))[0]?.allowed === false;
        await inChannel("Pause external Slack channels.", { externalChannelsAllowed: false }, ["all external Slack channels", "On → Off"], paused);
        await inChannel("Resume external Slack channels.", { externalChannelsAllowed: true }, ["every external channel", "Off → On"], async () => !await paused());
        const defaultExt = async () => (await s.sql('SELECT default_allow_external_prompt AS on FROM slack_connection WHERE "organizationId"=$1', s.org))[0]?.on === true;
        await inChannel("Allow external people to ask by default in all external channels.", { externalPeopleCanAskInAllExternalChannels: true },
          ["Allow external people to ask by default", "Off → On", "team's credits"], defaultExt);
        await inChannel("Turn off default external asking in external channels.", { externalPeopleCanAskInAllExternalChannels: false },
          ["Allow external people to ask by default", "On → Off"], async () => !await defaultExt());
        const asked = s.models.length;
        s.script = (_, i) => i === asked ? [settings({ action: "list_invitations" })] : "Listed the pending invitations.";
        const listed = await begin(s, "Who has not accepted our invitation yet?", { actor: "bob" });
        s.check(listed.turn.toolCalls.some(c => c.name === "workspace_settings" && c.status === "completed"), "an admin can list pending invitations in a verified internal channel");

        // The same team's admin manages Slack channels from web chat and from Telegram.
        const boss = { orgId: s.org, userId: s.bob.user, memberId: s.bob.member }, desk = await f.web(boss);
        const launch = "C" + id().replaceAll("-", "").slice(0, 10).toUpperCase();
        s.channels.set(launch, { ...channel, id: launch, name: "launch", is_member: false });
        const joins = () => s.count("conversations.join");
        const join = slack({ channel: "launch", join: true });
        const kept = await review(desk, join, "Declined join", { shows: ["#launch"], answer: "Deny", untouched: async () => !joins() });
        s.check(kept.status === "rejected" && !joins(), "a declined join changes nothing");
        const joined = await review(desk, join, "Approved join", { shows: ["#launch", "can read messages there"], untouched: async () => !joins() });
        s.check(joined.status === "completed" && joins() === 1 && s.channels.get(launch)!.is_member === true, "Setall joins the approved public channel once");
        const replies = async () => (await f.sql("SELECT reply_without_mention FROM slack_channel_policy WHERE organization_id=$1 AND slack_channel_id=$2", s.org, launch))[0]?.reply_without_mention;
        const tg = await telegram(f, boss), first = f.models.length;
        f.script = (_, i) => i === first ? [slack({ channel: "launch", replyWithoutMention: false })] : "Done.";
        await tg.send("Only answer in #launch when mentioned. " + f.key);
        const card = () => tg.calls("sendMessage").find(c => c.input.reply_markup?.inline_keyboard);
        await until("Telegram card", async () => !!card(), f.signal);
        const [approve] = card()!.input.reply_markup!.inline_keyboard.flat();
        s.check(/#launch[\s\S]*On → Off/.test(card()!.input.text) && (await replies()) !== false, "the Telegram card shows the opt-out change first");
        await tg.click(approve.callback_data, card()!.id);
        await until("Telegram reply", async () => tg.calls("sendMessage").some(c => c.input.text.includes("Done.")), f.signal);
        s.check((await replies()) === false, "an admin changes a Slack channel from Telegram");
      });
    });
  },
});
