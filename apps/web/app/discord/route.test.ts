import assert from "node:assert/strict";
import { test } from "node:test";

import { GET, HEAD } from "./route";

test("/discord redirects to the OpenWaka Discord invite URL", () => {
  for (const handler of [GET, HEAD]) {
    const response = handler();
    assert.equal(response.status, 302);
    assert.equal(response.headers.get("location"), "https://discord.gg/2gqB7tdAzh");
    assert.equal(response.headers.get("cache-control"), "public, max-age=300");
  }
});
