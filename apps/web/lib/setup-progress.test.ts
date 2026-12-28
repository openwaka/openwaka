import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { openDuringSetup, parseSetupProgress, setupCard, setupSteps, type SetupProgress } from "./setup-progress";
import { parseTeamsConnection, teamsLoginError, teamsSetupStage } from "./teams-connection-view";
import { newRewards, parseStarterRewards, rewardTotals, type StarterReward } from "./starter-rewards";

const progress: SetupProgress = { apps: ["slack", "whatsapp"], linked: [], tools: false, teammates: false, tried: false, rewards: null };

describe("setup steps", () => {
  it("wants the team's chat app first, which a member's own app does not replace", () => {
    assert.deepEqual(setupSteps({ ...progress, linked: ["whatsapp"] }), [false, false, false]);
    assert.deepEqual(setupSteps({ ...progress, linked: ["slack"], tools: true, teammates: true }), [true, true, true]);
  });

  it("takes either team chat app where the team is offered both", () => {
    const both: SetupProgress = { ...progress, apps: ["slack", "teams", "whatsapp"] };
    assert.deepEqual(setupSteps({ ...both, linked: ["teams"] }), [true, false, false]);
    assert.deepEqual(setupSteps({ ...both, linked: ["whatsapp"] }), [false, false, false]);
  });

  it("takes any linked app on a deployment without a team chat app", () => {
    assert.deepEqual(setupSteps({ ...progress, apps: ["whatsapp", "telegram"], linked: ["telegram"] }), [true, false, false]);
  });

  it("keeps setup, settings and checkout open", () => {
    for (const path of ["/setup", "/channels", "/channels/slack", "/connector", "/connector/gmail", "/team", "/account", "/billing", "/checkout"]) {
      assert.equal(openDuringSetup(path), true, path);
    }
    for (const path of ["/chat", "/reminders", "/pages", "/skills", "/skills/report", "/members", "/teammates"]) {
      assert.equal(openDuringSetup(path), false, path);
    }
  });
});

describe("setup card", () => {
  it("shows until every step is done, with the credits still to unlock", () => {
    const rewards = [
      { stage: "signup" as const, credits: 1_000, unlockedAt: "2026-12-22T00:00:00.000Z" },
      { stage: "slack" as const, credits: 4_000, unlockedAt: null },
      { stage: "team" as const, credits: 4_000, unlockedAt: null },
    ];
    assert.deepEqual(setupCard(progress), { done: 0, total: 3, locked: 0 });
    assert.deepEqual(setupCard({ ...progress, rewards }), { done: 0, total: 3, locked: 8_000 });
    assert.deepEqual(setupCard({ ...progress, linked: ["slack"], tools: true }), { done: 2, total: 3, locked: 0 });
    assert.equal(setupCard({ ...progress, linked: ["slack"], tools: true, teammates: true }), null);
  });

  it("stays away when the deployment offers no chat app", () => {
    assert.equal(setupCard({ ...progress, apps: [] }), null);
  });

  it("reads the setup API body and drops apps it does not know", () => {
    assert.deepEqual(parseSetupProgress({ apps: ["slack", "fax"], linked: [], tools: true, teammates: "yes", tried: true, rewards: null }), {
      apps: ["slack"], linked: [], tools: true, teammates: false, tried: true, rewards: null,
    });
    assert.equal(parseSetupProgress({ error: "not_found" }), null);
  });
});

describe("Teams setup", () => {
  it("moves on with the server's state, and only an admin can connect", () => {
    const connection = { connected: false, installed: false, canManage: true };
    assert.equal(teamsSetupStage(connection), "connect");
    assert.equal(teamsSetupStage({ ...connection, canManage: false }), "ask");
    assert.equal(teamsSetupStage({ ...connection, connected: true }), "install");
    assert.equal(teamsSetupStage({ connected: true, installed: false, canManage: false }), "install");
    assert.equal(teamsSetupStage({ ...connection, connected: true, installed: true }), "installed");
  });

  it("does not claim an installation the server did not report", () => {
    const body = { configured: true, connected: true, canManage: true, connectedAt: null, connectionId: null, tenantId: null, createdBy: null };
    assert.equal(parseTeamsConnection(body)?.installed, false);
    assert.equal(teamsLoginError("connected"), undefined);
    assert.equal(teamsLoginError("conflict"), "teamsConflict");
    assert.equal(teamsLoginError("tenant_not_allowed"), "teamsTenantNotAllowed");
  });
});

describe("starter rewards", () => {
  const now = Date.parse("2026-12-22T12:00:00Z");
  const rewards: StarterReward[] = [
    { stage: "signup", credits: 1_000, unlockedAt: "2026-12-22T11:00:00.000Z" },
    { stage: "slack", credits: 4_000, unlockedAt: "2026-12-22T11:30:00.000Z" },
    { stage: "chat_app", credits: 1_000, unlockedAt: "2026-12-01T00:00:00.000Z" },
    { stage: "team", credits: 4_000, unlockedAt: null },
  ];

  it("adds up what is unlocked and what is left", () => {
    assert.deepEqual(rewardTotals(rewards), { total: 10_000, unlocked: 6_000, locked: 4_000 });
  });

  it("announces a recent unlock once, never the sign-up credits, an old one or a locked one", () => {
    assert.deepEqual(newRewards(rewards, [], now).map(({ stage }) => stage), ["slack"]);
    assert.deepEqual(newRewards(rewards, ["slack"], now), []);
  });

  it("reads the API value and drops stages it does not know", () => {
    assert.deepEqual(parseStarterRewards([...rewards, { stage: "bonus", credits: 5 }, { stage: "team" }, null]), rewards);
    assert.equal(parseStarterRewards(null), null);
  });
});
