import assert from "node:assert/strict";
import { test } from "node:test";

import { BUILTIN_SKILLS } from "@waka/db";
import { aisa } from "../skills/aisa";
import { aisaTools } from "../tools/aisa";
import { aisaLookupSummary } from "./aisa-approval-copy";

test("aisaLookupSummary splits camelCase generation tool names and extracts prompt or content text", () => {
  assert.equal(
    aisaLookupSummary({
      tool: "createImageGeneration",
      arguments: { body: { model: "wan2.7-image", prompt: "Cozy coffee shop at night with warm lights" } },
    }),
    "Create image generation — Cozy coffee shop at night with warm lights",
  );

  assert.equal(
    aisaLookupSummary({
      tool: "createVideoGeneration",
      arguments: {
        body: {
          model: "wan2.7-t2v",
          content: [
            { type: "image_url", image_url: { url: "https://example.test/ref.png" } },
            { type: "text", text: "Ocean waves rolling onto shore at sunset" },
          ],
        },
      },
    }),
    "Create video generation — Ocean waves rolling onto shore at sunset",
  );

  assert.equal(
    aisaLookupSummary({
      tool: "dataforseo_labs.google.domain_organic_keywords.live",
      arguments: { body: [{ target: "example.test", location_name: "United States" }] },
    }),
    "Organic keywords — example.test · United States",
  );
});

test("AIsa tool and skill definitions advertise image and video generation", () => {
  const tools = aisaTools({ NODE_ENV: "test", AISA_API_KEY: "test-key" });
  assert.ok(tools);
  assert.match(tools.aisa_search.description ?? "", /image.*video generation/i);

  const builtin = BUILTIN_SKILLS.find((skill) => skill.name === "aisa");
  assert.ok(builtin);
  assert.match(builtin.description, /images? and videos?/i);

  assert.match(aisa.content, /createImageGeneration/);
  assert.match(aisa.content, /createVideoGeneration/);
  assert.match(aisa.content, /retrieveVideoGeneration/);
});
