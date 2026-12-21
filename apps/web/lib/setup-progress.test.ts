import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseSetupProgress, setupCard } from "./setup-progress";

describe("setup card", () => {
  const progress = { apps: ["slack", "whatsapp"], linked: [], tools: true, routine: false, teammates: true } as const;

  it("shows while no chat app is linked, counting the setup page's other steps", () => {
    assert.deepEqual(setupCard({ ...progress, apps: [...progress.apps], linked: [] }), { done: 2, total: 4 });
    assert.deepEqual(setupCard({ apps: ["telegram"], linked: [], tools: false, routine: false, teammates: false }), { done: 0, total: 4 });
  });

  it("goes away once a chat app is linked, or when the deployment offers none", () => {
    assert.equal(setupCard({ ...progress, apps: [...progress.apps], linked: ["whatsapp"] }), null);
    assert.equal(setupCard({ ...progress, apps: [...progress.apps], linked: ["slack"] }), null);
    assert.equal(setupCard({ ...progress, apps: [], linked: [] }), null);
  });

  it("reads the setup API body and drops apps it does not know", () => {
    assert.deepEqual(parseSetupProgress({ apps: ["slack", "fax"], linked: [], tools: true, routine: "yes", teammates: false }), {
      apps: ["slack"], linked: [], tools: true, routine: false, teammates: false,
    });
    assert.equal(parseSetupProgress({ error: "not_found" }), null);
  });
});
