import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import { readSlackChannels, updateSlackChannels } from "@/lib/api/real-client";

import {
  filterSlackChannels,
  normalizeChannelPolicy,
  openedPermissions,
  policyAfterSave,
  parseSlackChannelsResponse,
  type SlackChannelPolicy,
  type SlackChannelsResponse,
  type SlackManagedChannel,
} from "@/lib/slack-channels-view-model";
import { parseSlackConnection } from "@/lib/slack-connection-view";

const SAFE_POLICY: SlackChannelPolicy = {
  allowExternalPrompt: false,
  threadReplyMode: "preview",
  newPostsMode: "preview",
};

const SAMPLE_RESPONSE: SlackChannelsResponse = {
  workspaceName: "Acme Workspace",
  slackTeamId: "T01234567",
  allowExternalChannels: true,
  defaultAllowExternalPrompt: false,
  replyWithoutMention: true,
  channels: [
    {
      id: "C_EXT_1",
      name: "ext-partner-alpha",
      isPrivate: true,
      isExternal: true,
      policy: { ...SAFE_POLICY },
    },
    {
      id: "C_EXT_2",
      name: "ext-partner-beta",
      isPrivate: false,
      isExternal: true,
      policy: {
        allowExternalPrompt: true,
        threadReplyMode: "auto",
        newPostsMode: "preview",
      },
    },
    {
      id: "C_INT_1",
      name: "general",
      isPrivate: false,
      isExternal: false,
      policy: {
        allowExternalPrompt: false,
        threadReplyMode: "auto",
        newPostsMode: "auto",
      },
    },
  ],
};

describe("parseSlackChannelsResponse", () => {
  it("parses a valid channels payload and enforces the auto-lock invariant", () => {
    const parsed = parseSlackChannelsResponse({
      workspaceName: "Acme Workspace",
      slackTeamId: "T01234567",
      allowExternalChannels: true,
      defaultAllowExternalPrompt: true,
      channels: [
        {
          id: "C1",
          name: "ext-shared",
          isPrivate: true,
          isExternal: true,
          policy: {
            allowExternalPromptOverride: null,
            allowExternalPrompt: true,
            threadReplyMode: "preview",
            newPostsMode: "preview",
          },
        },
        {
          id: "C2",
          name: "engineering",
          isPrivate: false,
          isExternal: false,
          policy: {
            allowExternalPrompt: false,
            threadReplyMode: "auto",
            newPostsMode: "auto",
          },
        },
      ],
    });

    assert.ok(parsed);
    assert.equal(parsed.workspaceName, "Acme Workspace");
    assert.equal(parsed.defaultAllowExternalPrompt, true);
    assert.equal(parsed.channels.length, 2);
    assert.equal(parsed.channels[0]?.policy.threadReplyMode, "auto");
    assert.equal(parsed.channels[0]?.policy.allowExternalPromptOverride, null);
  });

  it("rejects malformed payloads", () => {
    assert.equal(parseSlackChannelsResponse(null), null);
    assert.equal(parseSlackChannelsResponse({ error: "forbidden" }), null);
    assert.equal(
      parseSlackChannelsResponse({
        workspaceName: "Acme",
        slackTeamId: "",
        allowExternalChannels: true,
        channels: [],
      }),
      null,
    );
    assert.equal(
      parseSlackChannelsResponse({
        workspaceName: "Acme",
        slackTeamId: "T1",
        allowExternalChannels: true,
        channels: [
          {
            id: "C1",
            name: "ext-bad",
            isPrivate: false,
            isExternal: true,
            policy: {
              allowExternalPrompt: false,
              threadReplyMode: "invalid",
              newPostsMode: "preview",
            },
          },
        ],
      }),
      null,
    );
    assert.equal(
      parseSlackChannelsResponse({
        workspaceName: "Acme",
        slackTeamId: "T1",
        allowExternalChannels: true,
        channels: [
          {
            id: "C1",
            name: "ext-invalid-posts",
            isPrivate: false,
            isExternal: true,
            policy: {
              allowExternalPrompt: false,
              threadReplyMode: "preview",
              newPostsMode: "invalid",
            },
          },
        ],
      }),
      null,
    );
  });
});

describe("normalizeChannelPolicy", () => {
  it("forces threadReplyMode to auto when allowExternalPrompt is true", () => {
    const normalized = normalizeChannelPolicy({
      allowExternalPrompt: true,
      threadReplyMode: "preview",
      newPostsMode: "preview",
    });
    assert.deepEqual(normalized, {
      allowExternalPrompt: true,
      threadReplyMode: "auto",
      newPostsMode: "preview",
    });
  });

  it("preserves preview mode and conservatively collapses mismatched legacy rows when allowExternalPrompt is false", () => {
    assert.deepEqual(normalizeChannelPolicy(SAFE_POLICY), SAFE_POLICY);
    assert.deepEqual(
      normalizeChannelPolicy({ allowExternalPrompt: false, threadReplyMode: "auto", newPostsMode: "preview" }),
      SAFE_POLICY,
    );
    assert.deepEqual(
      normalizeChannelPolicy({ allowExternalPrompt: false, threadReplyMode: "preview", newPostsMode: "auto" }),
      SAFE_POLICY,
    );
    assert.deepEqual(
      normalizeChannelPolicy({ allowExternalPrompt: false, threadReplyMode: "auto", newPostsMode: "auto" }),
      { allowExternalPrompt: false, threadReplyMode: "auto", newPostsMode: "auto" },
    );
  });
});

describe("openedPermissions", () => {
  const open: SlackChannelPolicy = { allowExternalPrompt: true, threadReplyMode: "auto", newPostsMode: "auto" };

  it("names only what the choice opens", () => {
    // Members-only channels share one posting mode, so switching to auto opens both fields together.
    assert.deepEqual(openedPermissions(SAFE_POLICY, { threadReplyMode: "auto", newPostsMode: "auto" }), ["threadReplyMode", "newPostsMode"]);
    assert.deepEqual(openedPermissions(SAFE_POLICY, { threadReplyMode: "auto" }), ["threadReplyMode", "newPostsMode"]);
    assert.deepEqual(openedPermissions(SAFE_POLICY, { newPostsMode: "auto" }), ["threadReplyMode", "newPostsMode"]);
    // When external prompts are already on, newPostsMode opens independently without touching threadReplyMode.
    assert.deepEqual(
      openedPermissions({ allowExternalPrompt: true, threadReplyMode: "auto", newPostsMode: "preview" }, { newPostsMode: "auto" }),
      ["newPostsMode"],
    );
  });

  it("names the direct replies that come with external prompts, unless they were on", () => {
    assert.deepEqual(openedPermissions(SAFE_POLICY, { allowExternalPrompt: true }), ["allowExternalPrompt", "threadReplyMode"]);
    assert.deepEqual(openedPermissions({ ...SAFE_POLICY, threadReplyMode: "auto", newPostsMode: "auto" }, { allowExternalPrompt: true }), ["allowExternalPrompt"]);
  });

  it("is empty when the choice narrows, repeats what is saved or is another setting", () => {
    for (const change of [{ allowExternalPrompt: false }, { newPostsMode: "preview" as const }, { newPostsMode: "auto" as const }]) {
      assert.deepEqual(openedPermissions(open, change), []);
    }
    assert.deepEqual(openedPermissions(SAFE_POLICY, { defaultModel: "google/gemini-4-neon" }), []);
    assert.deepEqual(openedPermissions(SAFE_POLICY, { replyWithoutMention: true }), []);
  });
});

describe("filterSlackChannels", () => {
  it("filters by external vs all tabs", () => {
    assert.deepEqual(
      filterSlackChannels(SAMPLE_RESPONSE.channels, "", "external").map((ch) => ch.id),
      ["C_EXT_1", "C_EXT_2"],
    );
    assert.deepEqual(
      filterSlackChannels(SAMPLE_RESPONSE.channels, "", "all").map((ch) => ch.id),
      ["C_EXT_1", "C_EXT_2", "C_INT_1"],
    );
  });

  it("filters case-insensitively by channel name query", () => {
    assert.deepEqual(
      filterSlackChannels(SAMPLE_RESPONSE.channels, "  BETA ", "external").map((ch) => ch.id),
      ["C_EXT_2"],
    );
    assert.deepEqual(
      filterSlackChannels(SAMPLE_RESPONSE.channels, "GEN", "all").map((ch) => ch.id),
      ["C_INT_1"],
    );
    assert.deepEqual(
      filterSlackChannels(SAMPLE_RESPONSE.channels, "GEN", "external").map((ch) => ch.id),
      [],
    );
  });
});

describe("policyAfterSave", () => {
  const [channel] = SAMPLE_RESPONSE.channels as [SlackManagedChannel];
  const response = (policy: Partial<SlackChannelPolicy>) => ({ policies: { [channel.id]: { defaultModel: null, replyWithoutMention: null, ...SAFE_POLICY, ...policy } } });

  it("takes only the saved field from a response, so a slow one cannot undo a newer choice", () => {
    // Posting mode was saved as auto while the model's response was still on its way.
    const newer = { ...channel, policy: { ...SAFE_POLICY, threadReplyMode: "auto" as const, newPostsMode: "auto" as const } };
    assert.deepEqual(policyAfterSave(newer, { defaultModel: "a/b" }, response({ defaultModel: "a/b" })),
      { ...SAFE_POLICY, threadReplyMode: "auto", newPostsMode: "auto", defaultModel: "a/b" });
    // Thread replies was saved first and answers after external prompts went on, which keeps replies direct.
    const external = { ...channel, policy: { ...SAFE_POLICY, allowExternalPrompt: true, threadReplyMode: "auto" as const } };
    assert.equal(policyAfterSave(external, { threadReplyMode: "preview" }, response({})).threadReplyMode, "auto");
  });

  it("applies the direct replies that come with external prompts", () => {
    assert.deepEqual(policyAfterSave(channel, { allowExternalPrompt: true }, response({ allowExternalPrompt: true, threadReplyMode: "auto" })),
      { allowExternalPrompt: true, threadReplyMode: "auto", newPostsMode: "preview" });
  });

  it("keeps the saved value, which is null once a reply choice follows the switch for all channels", () => {
    assert.equal(policyAfterSave(channel, { replyWithoutMention: true }, response({})).replyWithoutMention, null);
    assert.equal(policyAfterSave(channel, { replyWithoutMention: true }, {}).replyWithoutMention, true, "a response without the channel keeps the choice");
  });
});

describe("parseSlackConnection external permission fields", () => {
  it("defaults omitted flags and parses explicit booleans", () => {
    const base = {
      configured: true,
      connected: true,
      workspaceName: "Acme",
      connectedAt: "2026-12-01T10:00:00.000Z",
      canManage: true,
      installUrl: null,
      openUrl: null,
    };

    const omitted = parseSlackConnection(base);
    assert.equal(omitted?.externalPermissionsEnabled, false);
    assert.equal(omitted?.allowExternalChannels, true);

    const explicit = parseSlackConnection({
      ...base,
      externalPermissionsEnabled: true,
      allowExternalChannels: false,
    });
    assert.equal(explicit?.externalPermissionsEnabled, true);
    assert.equal(explicit?.allowExternalChannels, false);
  });
});

describe("Slack channels client endpoints", () => {
  const realFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it("calls GET and PATCH /api/orgs/{orgId}/channels/slack/channels", async () => {
    const calls: Array<{ url: string; method: string; body?: string }> = [];
    globalThis.fetch = async (input, init) => {
      calls.push({
        url: String(input),
        method: init?.method ?? "GET",
        body: typeof init?.body === "string" ? init.body : undefined,
      });
      return Response.json({ allowExternalChannels: true, policies: {} });
    };

    await readSlackChannels("org/1");
    await updateSlackChannels("org/1", {
      allowExternalChannels: false,
      updates: [
        {
          channelId: "C_EXT_1",
          allowExternalPrompt: true,
          threadReplyMode: "auto",
          newPostsMode: "preview",
        },
      ],
    });

    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0], {
      url: "/api/orgs/org%2F1/channels/slack/channels",
      method: "GET",
      body: undefined,
    });
    assert.equal(calls[1]?.url, "/api/orgs/org%2F1/channels/slack/channels");
    assert.equal(calls[1]?.method, "PATCH");
    assert.deepEqual(JSON.parse(calls[1]?.body ?? "{}"), {
      allowExternalChannels: false,
      updates: [
        {
          channelId: "C_EXT_1",
          allowExternalPrompt: true,
          threadReplyMode: "auto",
          newPostsMode: "preview",
        },
      ],
    });
  });
});

it("reads each channel's own reply setting and defaults workspace replyWithoutMention to true", () => {
  const internal = (id: string, replyWithoutMention: boolean | null) =>
    ({ id, name: id, isPrivate: false, isExternal: false, policy: { ...SAFE_POLICY, replyWithoutMention } });
  const parsed = parseSlackChannelsResponse({ ...SAMPLE_RESPONSE, channels: [SAMPLE_RESPONSE.channels[0], internal("CFOLLOWS", null), internal("COFF", false)] });
  assert.equal(parsed?.replyWithoutMention, true);
  assert.deepEqual(parsed?.channels.map(channel => channel.policy.replyWithoutMention ?? null), [null, null, false]);
});
