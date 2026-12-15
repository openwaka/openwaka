import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { cn } from "cn";

const componentsDir = path.dirname(fileURLToPath(import.meta.url));

function readComponent(name: string) {
  return fs.readFileSync(path.join(componentsDir, name), "utf8");
}

describe("AccountMenu and OrgSwitcher scroll layout", () => {
  it("bounds AccountMenu height to --available-height with collisionPadding and z-50", () => {
    const source = readComponent("account-menu.tsx");
    assert.match(source, /collisionPadding=\{8\}/);
    assert.match(source, /z-50/);
    assert.match(source, /max-h-\(--available-height\)/);
    assert.match(source, /overflow-y-auto/);
  });

  it("overrides popup overflow cleanly when OrgSwitcher uses an inner scroll container", () => {
    const merged = cn(
      "max-h-(--available-height) overflow-y-auto overscroll-contain rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-overlay outline-none",
      "flex w-[var(--anchor-width)] min-w-56 flex-col overflow-hidden",
    );
    const tokens = merged.split(/\s+/);
    assert.ok(tokens.includes("max-h-(--available-height)"));
    assert.ok(tokens.includes("overflow-hidden"));
    assert.equal(tokens.includes("overflow-y-auto"), false);

    const switcher = readComponent("org-switcher.tsx");
    assert.match(switcher, /data-testid="org-switcher-list"/);
    assert.match(switcher, /min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain/);
    assert.match(switcher, /<div className="shrink-0">/);
  });
});
