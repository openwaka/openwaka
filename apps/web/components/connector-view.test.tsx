import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const componentsDir = path.dirname(fileURLToPath(import.meta.url));

describe("ConnectorView category list scroll layout", () => {
  it("keeps the filter column sticky on desktop and bounds the category list height with internal scroll", () => {
    const source = fs.readFileSync(path.join(componentsDir, "connector-view.tsx"), "utf8");
    assert.match(source, /md:sticky md:top-6/);
    assert.match(source, /data-testid="connector-category-list"/);
    assert.match(source, /max-h-\[min\(420px,calc\(100dvh-280px\)\)\]/);
    assert.match(source, /max-md:max-h-\[320px\]/);
    assert.match(source, /overflow-x-hidden overflow-y-auto overscroll-contain/);
    assert.match(source, /min-h-\[36px\] shrink-0/);
    assert.match(source, /from-card via-card\/85 to-transparent/);
    assert.match(source, /el\.scrollTop \+= activeRect\.bottom - elRect\.bottom/);
    assert.doesNotMatch(source, /active\.scrollIntoView/);
  });
});
