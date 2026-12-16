import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { ChannelLogo } from "@/components/brand-icons";
import { UnconfiguredChannelCard } from "@/components/channel-card";
import {
  DiscordChannelEditForm,
  DiscordChannelsWorkspace,
  applyDiscordExternalPromptChange,
  applyDiscordScopeChange,
  buildDiscordConfirmBullets,
  formatDiscordRoleNames,
  toggleDiscordAllowedRole,
} from "@/components/discord-channels-view";
import { updateDiscordChannels } from "@/lib/api/real-client";
import {
  applyPatchResponse,
  buildDraftPolicies,
  computePendingPatch,
  isPermissiveDelta,
  parseDiscordChannelsPatchResponse,
  type DiscordChannelPolicy,
  type DiscordChannelsResponse,
} from "@/lib/discord-channels-view-model";
import { discordResultNotice } from "@/lib/discord-connection-view";
import { DICTIONARY, LocaleProvider, type TranslationKey } from "@/lib/i18n";
import { LOCALES } from "@/lib/locale";

const GUILD_ID = "100000000000000001";
const CH_GENERAL = "100000000000000011";
const CH_FEEDBACK = "100000000000000012";
const CH_BETA = "100000000000000013";
const CH_ENG = "100000000000000014";
const ROLE_BETA = "200000000000000001";
const ROLE_VIP = "200000000000000002";

const EXTERNAL_SAFE: DiscordChannelPolicy = {
  channelScope: "external",
  allowExternalPrompt: false,
  allowedRoleIds: null,
  threadReplyMode: "preview",
  newPostsMode: "preview",
};

const EXTERNAL_ANYONE: DiscordChannelPolicy = {
  channelScope: "external",
  allowExternalPrompt: true,
  allowedRoleIds: null,
  threadReplyMode: "auto",
  newPostsMode: "preview",
};

const EXTERNAL_BETA: DiscordChannelPolicy = {
  channelScope: "external",
  allowExternalPrompt: true,
  allowedRoleIds: [ROLE_BETA],
  threadReplyMode: "auto",
  newPostsMode: "preview",
};

const INTERNAL_DEFAULT: DiscordChannelPolicy = {
  channelScope: "internal",
  allowExternalPrompt: false,
  allowedRoleIds: null,
  threadReplyMode: "auto",
  newPostsMode: "auto",
};

const SAMPLE_DATA: DiscordChannelsResponse = {
  guildId: GUILD_ID,
  guildName: "Acme Community",
  allowExternalChannels: true,
  roles: [
    { id: ROLE_BETA, name: "Beta" },
    { id: ROLE_VIP, name: "VIP" },
  ],
  channels: [
    { id: CH_GENERAL, name: "general", detectedScope: "external", policy: EXTERNAL_SAFE },
    { id: CH_FEEDBACK, name: "product-feedback", detectedScope: "external", policy: EXTERNAL_ANYONE },
    { id: CH_BETA, name: "beta-testers", detectedScope: "external", policy: EXTERNAL_BETA },
    { id: CH_ENG, name: "eng-internal", detectedScope: "internal", policy: INTERNAL_DEFAULT },
  ],
};

function renderEn(node: React.ReactNode) {
  return renderToStaticMarkup(<LocaleProvider initialLocale="en">{node}</LocaleProvider>);
}

function makeTranslator() {
  return (key: TranslationKey, vars?: Record<string, string | number>) => {
    let text: string = DICTIONARY.en[key];
    if (vars) {
      for (const [name, value] of Object.entries(vars)) {
        text = text.replace(`{${name}}`, String(value));
      }
    }
    return text;
  };
}

const realFetch = globalThis.fetch;

describe("DiscordChannelsView", () => {
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it("renders channels, filters External vs All tabs, resolves role names, and shows paused master switch", () => {
    const drafts = buildDraftPolicies(SAMPLE_DATA.channels);

    const externalHtml = renderEn(
      <DiscordChannelsWorkspace
        data={SAMPLE_DATA}
        draftToggle={true}
        draftPolicies={drafts}
        tab="external"
        query=""
        saving={false}
        onToggleMaster={() => {}}
        onTabChange={() => {}}
        onQueryChange={() => {}}
        onEditChannel={() => {}}
      />,
    );

    assert.match(externalHtml, /Allow Waka in external channels/);
    assert.match(externalHtml, /External \(3\)/);
    assert.match(externalHtml, /All \(4\)/);
    assert.match(externalHtml, /general/);
    assert.match(externalHtml, /product-feedback/);
    assert.match(externalHtml, /beta-testers/);
    assert.doesNotMatch(externalHtml, /eng-internal/);
    assert.match(externalHtml, /Members only/);
    assert.match(externalHtml, /Anyone in channel/);
    assert.match(externalHtml, /Role: @Beta/);
    assert.match(externalHtml, /Preview in DM first/);
    assert.match(externalHtml, /Send directly/);

    const allHtml = renderEn(
      <DiscordChannelsWorkspace
        data={SAMPLE_DATA}
        draftToggle={false}
        draftPolicies={drafts}
        tab="all"
        query=""
        saving={false}
        onToggleMaster={() => {}}
        onTabChange={() => {}}
        onQueryChange={() => {}}
        onEditChannel={() => {}}
      />,
    );

    assert.match(allHtml, /eng-internal/);
    assert.match(allHtml, /Private \/ Internal/);
    assert.match(allHtml, /External channels are paused/);

    const filteredHtml = renderEn(
      <DiscordChannelsWorkspace
        data={SAMPLE_DATA}
        draftToggle={true}
        draftPolicies={drafts}
        tab="all"
        query="beta"
        saving={false}
        onToggleMaster={() => {}}
        onTabChange={() => {}}
        onQueryChange={() => {}}
        onEditChannel={() => {}}
      />,
    );

    assert.match(filteredHtml, /beta-testers/);
    assert.doesNotMatch(filteredHtml, /general/);
    assert.doesNotMatch(filteredHtml, /eng-internal/);
  });

  it("enforces allowExternalPrompt -> threadReplyMode=auto lock and manages role filters cleanly", () => {
    const enabled = applyDiscordExternalPromptChange(EXTERNAL_SAFE, true);
    assert.equal(enabled.allowExternalPrompt, true);
    assert.equal(enabled.threadReplyMode, "auto");
    assert.equal(enabled.allowedRoleIds, null);

    const betaOnly = toggleDiscordAllowedRole(enabled, ROLE_BETA);
    assert.deepEqual(betaOnly.allowedRoleIds, [ROLE_BETA]);
    const bothRoles = toggleDiscordAllowedRole(betaOnly, ROLE_VIP);
    assert.deepEqual(bothRoles.allowedRoleIds, [ROLE_BETA, ROLE_VIP]);
    assert.equal(formatDiscordRoleNames(bothRoles.allowedRoleIds!, SAMPLE_DATA.roles), "@Beta, @VIP");

    // Unchecking the last selected role resets cleanly to null (Everyone in channel), never [].
    const backToEveryone = toggleDiscordAllowedRole(betaOnly, ROLE_BETA);
    assert.equal(backToEveryone.allowedRoleIds, null);

    // Turning off allowExternalPrompt clears allowedRoleIds.
    const disabled = applyDiscordExternalPromptChange(bothRoles, false);
    assert.equal(disabled.allowExternalPrompt, false);
    assert.equal(disabled.allowedRoleIds, null);

    // Switching internal -> external applies safe DM preview defaults.
    assert.deepEqual(applyDiscordScopeChange(INTERNAL_DEFAULT, "external"), EXTERNAL_SAFE);
    assert.deepEqual(applyDiscordScopeChange(EXTERNAL_BETA, "internal"), INTERNAL_DEFAULT);

    // Rendered Edit dialog form disables Preview in DM first and displays role checklist when external prompts are enabled.
    const formHtml = renderEn(
      <DiscordChannelEditForm
        channel={SAMPLE_DATA.channels[0]!}
        draft={betaOnly}
        roles={SAMPLE_DATA.roles}
        onChange={() => {}}
      />,
    );
    assert.match(formHtml, /Thread replies are locked to Send directly/);
    assert.match(formHtml, /disabled=""/);
    assert.match(formHtml, /Everyone in channel/);
    assert.match(formHtml, /@Beta/);
    assert.match(formHtml, /@VIP/);
  });

  it("triggers risky confirmation details on permissive deltas and skips them on restrictive changes", () => {
    const t = makeTranslator();

    // Permissive: enabling external prompts with role restriction + auto thread replies.
    assert.equal(isPermissiveDelta(EXTERNAL_SAFE, EXTERNAL_BETA), true);
    const betaBullets = buildDiscordConfirmBullets(EXTERNAL_SAFE, EXTERNAL_BETA, SAMPLE_DATA.roles, t);
    assert.equal(betaBullets.length, 2);
    assert.match(betaBullets[0]!, /@Beta/);
    assert.match(betaBullets[1]!, /Thread replies post directly/);

    // Permissive: broadening role restriction to everyone.
    assert.equal(isPermissiveDelta(EXTERNAL_BETA, EXTERNAL_ANYONE), true);
    const anyoneBullets = buildDiscordConfirmBullets(EXTERNAL_BETA, EXTERNAL_ANYONE, SAMPLE_DATA.roles, t);
    assert.equal(anyoneBullets.length, 1);
    assert.match(anyoneBullets[0]!, /Anyone in this channel/);

    // Permissive: reclassifying an external channel as internal.
    assert.equal(isPermissiveDelta(EXTERNAL_SAFE, INTERNAL_DEFAULT), true);
    const internalBullets = buildDiscordConfirmBullets(EXTERNAL_SAFE, INTERNAL_DEFAULT, SAMPLE_DATA.roles, t);
    assert.equal(internalBullets.length, 1);
    assert.match(internalBullets[0]!, /internal/i);

    // Restrictive: narrowing from everyone to @Beta or switching internal -> external needs no confirmation.
    assert.equal(isPermissiveDelta(EXTERNAL_ANYONE, EXTERNAL_BETA), false);
    assert.equal(isPermissiveDelta(INTERNAL_DEFAULT, EXTERNAL_SAFE), false);
  });

  it("computes and saves PATCH payloads cleanly and clears pending changes on success", async () => {
    const drafts = buildDraftPolicies(SAMPLE_DATA.channels);
    drafts[CH_GENERAL] = applyDiscordExternalPromptChange(drafts[CH_GENERAL]!, true);
    drafts[CH_GENERAL] = toggleDiscordAllowedRole(drafts[CH_GENERAL]!, ROLE_VIP);

    const { changeCount, payload } = computePendingPatch(SAMPLE_DATA, false, drafts);
    assert.equal(changeCount, 2);
    assert.deepEqual(payload, {
      allowExternalChannels: false,
      updates: [
        {
          channelId: CH_GENERAL,
          channelScope: "external",
          allowExternalPrompt: true,
          allowedRoleIds: [ROLE_VIP],
          threadReplyMode: "auto",
          newPostsMode: "preview",
        },
      ],
    });

    const requests: Array<{ url: string; method: string; body: unknown }> = [];
    globalThis.fetch = async (input, init) => {
      requests.push({
        url: String(input),
        method: init?.method ?? "GET",
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      return Response.json({
        allowExternalChannels: false,
        policies: {
          [CH_GENERAL]: drafts[CH_GENERAL],
        },
      });
    };

    const res = await updateDiscordChannels("org_team", payload);
    assert.equal(res.status, 200);
    assert.deepEqual(requests, [
      {
        url: "/api/orgs/org_team/channels/discord/channels",
        method: "PATCH",
        body: payload,
      },
    ]);

    const parsedPatch = parseDiscordChannelsPatchResponse(res.body);
    assert.ok(parsedPatch);
    const updatedBaseline = applyPatchResponse(SAMPLE_DATA, parsedPatch);
    assert.equal(updatedBaseline.allowExternalChannels, false);
    assert.equal(computePendingPatch(updatedBaseline, false, buildDraftPolicies(updatedBaseline.channels)).changeCount, 0);
  });

  it("renders Discord brand icon, unconfigured setup link, and resolves all OAuth result notices across 4 locales", () => {
    const logoHtml = renderEn(<ChannelLogo id="discord" className="size-6" />);
    assert.match(logoHtml, /#5865F2/);

    const unconfiguredHtml = renderEn(
      <UnconfiguredChannelCard id="discord" admin={true} setupHint={DICTIONARY.en.discordSetupAdmin} />,
    );
    assert.match(unconfiguredHtml, /Discord/);
    assert.match(unconfiguredHtml, /self-host-on-vercel\.md#discord/);

    for (const code of [
      "connected",
      "linked",
      "denied",
      "invalid_state",
      "forbidden",
      "guild_taken",
      "user_taken",
      "exchange_failed",
      "not_configured",
    ]) {
      const notice = discordResultNotice(code);
      assert.ok(notice, code);
      for (const locale of LOCALES) {
        assert.ok(DICTIONARY[locale][notice.key]?.trim(), `${locale}.${notice.key}`);
      }
    }
  });
});
