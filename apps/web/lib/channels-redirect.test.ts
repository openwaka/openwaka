import assert from "node:assert/strict";
import { test } from "node:test";

import BotsPage from "@/app/(app)/(workbench)/bots/page";

test("/bots permanently redirects to /channels and preserves query parameters", async () => {
  const cases: [Record<string, string | string[] | undefined>, string][] = [
    [{}, "/channels"],
    [{ connect: "whatsapp" }, "/channels?connect=whatsapp"],
    [{ slack: "connected", tab: "team" }, "/channels?slack=connected&tab=team"],
    [{ tag: ["a+b", "x & y", ""], missing: undefined }, "/channels?tag=a%2Bb&tag=x+%26+y&tag="],
  ];
  for (const [params, destination] of cases) {
    await assert.rejects(BotsPage({ searchParams: Promise.resolve(params) }), {
      digest: `NEXT_REDIRECT;replace;${destination};308;`,
    });
  }
});
