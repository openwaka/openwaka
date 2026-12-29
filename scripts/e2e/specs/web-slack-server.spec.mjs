import { startFakeSlack } from "../fake-slack.mjs";
import { test } from "../harness.mjs";

test("Slack invitations and automation destinations enforce session ownership over HTTP", async t => {
  const admin = await t.user("Admin"), team = await t.team(admin, "Reports");
  const member = await t.member(admin, team, "Member"), outsider = await t.user("Outsider");
  const teamId = "TSERVER", posts = [];
  const person = (id, email, extra = {}) => ({ id, team_id: teamId, name: id, is_email_confirmed: true, is_restricted: false,
    profile: { real_name: id, email }, ...extra });
  const people = [person("UADMIN", admin.email), person("UMEMBER", member.email), person("UNEW", "new@example.test"),
    person("UGUEST", "guest@example.test", { is_restricted: true }), person("UBOT", "bot@example.test", { is_bot: true })];
  const room = { id: "CINTERNAL", name: "reports", is_channel: true, is_member: true, is_private: false,
    is_shared: false, is_ext_shared: false, num_members: 3 };
  const fake = await startFakeSlack({ teamId, handleRequest: async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const fields = new URLSearchParams(body), method = req.url.split("/").at(-1);
    const json = value => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value));
    if (method === "users.list") return json({ ok: true, members: people });
    if (method === "users.lookupByEmail") return json({ ok: true, user: people.find(p => p.profile.email === fields.get("email")) });
    if (method === "users.info") return json({ ok: true, user: people.find(p => p.id === fields.get("user")) });
    if (method === "conversations.list") return json({ ok: true, channels: [room] });
    if (method === "conversations.info") return json({ ok: true, channel: room });
    if (method === "conversations.members") return json({ ok: true, members: ["UADMIN", "UMEMBER", "UNEW"] });
    if (method === "conversations.open") return json({ ok: true, channel: { id: "DOWNER" } });
    if (method === "chat.postMessage") {
      posts.push({ to: fields.get("channel"), text: fields.get("markdown_text") ?? fields.get("text") });
      return json({ ok: true, channel: fields.get("channel"), ts: posts.length + ".1" });
    }
    return json({ ok: false, error: "unknown_method" });
  } });
  let web;
  try {
    web = await t.stack.startWeb("slack-server", fake.env);
    const root = `/api/orgs/${team.id}`, slack = root + "/channels/slack";
    const request = (who, path, method = "GET", body) => fetch(web.url + path, {
      method, redirect: "manual", headers: { cookie: who.cookie, origin: web.url, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const install = await request(admin, slack + "/install");
    t.assert.equal(install.status, 302);
    const consent = await (await fetch(install.headers.get("location"))).text();
    const callback = consent.match(/href="([^"]+)">Allow/)[1].replaceAll("&amp;", "&");
    const pending = install.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
    const accepted = await fetch(callback, { redirect: "manual", headers: { cookie: admin.cookie + "; " + pending } });
    t.assert.equal(accepted.status, 302);
    const list = await request(admin, slack + "/people");
    t.assert.equal(list.status, 200);
    const directory = await list.json();
    t.assert.deepEqual(directory.people.map(p => p.id).sort(), ["UMEMBER", "UNEW"]);
    for (const method of ["GET", "POST"]) {
      const body = method === "POST" ? { ids: ["UNEW"] } : undefined;
      t.assert.equal((await request(member, slack + "/people", method, body)).status, 403);
      const foreign = await request(outsider, slack + "/people", method, body);
      const missing = await request(outsider, "/api/orgs/missing-team/channels/slack/people", method, body);
      t.assert.equal(foreign.status, 404);
      t.assert.equal(missing.status, 404);
      t.assert.deepEqual(await foreign.json(), await missing.json());
    }
    const concurrent = await Promise.all([1, 2].map(() => request(admin, slack + "/people", "POST", { ids: ["UNEW"] })));
    const results = await Promise.all(concurrent.map(async response => {
      t.assert.equal(response.status, 200); return response.json();
    }));
    t.assert.equal(results.flatMap(r => r.sent).length, 1);
    t.assert.equal(posts.filter(p => p.to === "UNEW").length, 1);
    const task = { title: "Sales report", instruction: "Report sales.", platform: "slack",
      schedule: { kind: "weekly", time: "09:00", weekdays: [1, 2, 3, 4, 5] } };
    const dm = await request(member, root + "/reminders", "POST", { ...task, firstResult: "Sales are up." });
    const dmBody = await dm.json();
    t.assert.equal(dm.status, 201, JSON.stringify(dmBody));
    t.assert.equal(dmBody.firstResultSent, true);
    t.assert.deepEqual([dmBody.reminder.visibility, dmBody.reminder.chatType], ["personal", "p2p"]);
    t.assert.ok(posts.some(p => p.to === "DOWNER" && p.text === "Sales are up."));
    const channel = await request(member, root + "/reminders", "POST", { ...task, channelId: room.id });
    const channelBody = await channel.json();
    t.assert.equal(channel.status, 201, JSON.stringify(channelBody));
    t.assert.deepEqual([channelBody.reminder.visibility, channelBody.reminder.chatType], ["org", "group"]);
    const disconnect = await request(admin, slack, "DELETE");
    t.assert.equal(disconnect.status, 200);
    const rows = await t.query('SELECT * FROM chat_state_cache WHERE key_prefix=$1 AND cache_key LIKE $2',
      ["openwaka:slack-invitation", team.id + ":%"]);
    t.assert.equal(rows.length, 0);
  } finally {
    await web?.stop();
    await fake.close();
  }
}, { timeout: 240_000 });
