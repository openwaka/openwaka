import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createTeamHref, DELETE_ACCOUNT_SECTION, loginHref, resolvePostAuthDestination, sanitizeNextPath } from "./post-auth-destination";

describe("sanitizeNextPath", () => {
  it("keeps same-origin paths and drops open redirects", () => {
    assert.equal(sanitizeNextPath("/channels"), "/channels");
    assert.equal(sanitizeNextPath("/reminders"), "/reminders");
    assert.equal(sanitizeNextPath("/channels?tab=1"), "/channels?tab=1");
    assert.equal(sanitizeNextPath("  /account  "), "/account");
    assert.equal(sanitizeNextPath("/"), "/");

    assert.equal(sanitizeNextPath(null), null);
    assert.equal(sanitizeNextPath(undefined), null);
    assert.equal(sanitizeNextPath(""), null);
    assert.equal(sanitizeNextPath("   "), null);
    assert.equal(sanitizeNextPath("https://evil.example"), null);
    assert.equal(sanitizeNextPath("http://evil.example/channels"), null);
    assert.equal(sanitizeNextPath("//evil.example"), null);
    assert.equal(sanitizeNextPath("///evil.example"), null);
    assert.equal(sanitizeNextPath("/\\evil.example"), null);
    assert.equal(sanitizeNextPath("\\\\evil.example"), null);
    assert.equal(sanitizeNextPath("/reminders?next=https://evil.example"), null);
    assert.equal(sanitizeNextPath("/%2f%2fevil.example"), null);
    assert.equal(sanitizeNextPath("/%2F%2Fevil.example"), null);
    assert.equal(sanitizeNextPath("/%255Cevil.example"), null);
    assert.equal(sanitizeNextPath("/channels bar"), null);
    assert.equal(sanitizeNextPath("/\nevil"), null);
    assert.equal(sanitizeNextPath("/\tevil"), null);
    assert.equal(sanitizeNextPath("javascript:alert(1)"), null);
    assert.equal(sanitizeNextPath("/login"), null);
    assert.equal(sanitizeNextPath("/login/"), null);
    assert.equal(sanitizeNextPath("/login?next=/channels"), null);
    assert.equal(sanitizeNextPath("/login/extra"), null);
    assert.equal(sanitizeNextPath("/x?next=https://evil.example"), null);
    assert.equal(sanitizeNextPath("/channels%20bar"), null);
    assert.equal(sanitizeNextPath("/channels%0Abar?prompt=ok"), null);
    assert.equal(sanitizeNextPath("/chat%"), null);
  });

  it("keeps a prompt with encoded spaces, line breaks and percent signs", () => {
    for (const prompt of ["Plan my week", "Line one\nLine two", "Costs are up 100% now", "整理 本周 销售", "50%25 off + tax"]) {
      const next = `/chat?prompt=${encodeURIComponent(prompt)}`;
      assert.equal(sanitizeNextPath(next), next, prompt);
      const signIn = new URL(loginHref(next), "https://waka.example");
      assert.equal(sanitizeNextPath(signIn.searchParams.get("next")), next, prompt);
      assert.equal(resolvePostAuthDestination({ next, organizations: [{ id: "org-1" }] }).path, next, prompt);
    }
  });

  it("still finds another site in the query next to a percent sign or a malformed escape", () => {
    for (const site of ["https%3A%2F%2Fevil.example", "https%253A%252F%252Fevil.example", "%5C%5Cevil.example", "%255Cevil.example"]) {
      for (const extra of ["", "&prompt=up%20100%25%20now", "%FF", "&prompt=100%"]) {
        assert.equal(sanitizeNextPath(`/chat?next=${site}${extra}`), null, site + extra);
      }
    }
    assert.equal(sanitizeNextPath("/chat#https%3A%2F%2Fevil.example"), null);
  });
});

describe("resolvePostAuthDestination", () => {
  const one = [{ id: "org-1" }];
  const two = [{ id: "org-1" }, { id: "org-2" }];

  it("keeps the Slack install target through sign-in, team creation and team selection", () => {
    const next = "/channels?install=slack";
    assert.equal(sanitizeNextPath(next), next);
    assert.equal(loginHref(next), "/login?next=%2Fchannels%3Finstall%3Dslack");
    assert.equal(sanitizeNextPath(next + "&next=https%253A%252F%252Fevil.example"), null);
    for (const allowCreateTeam of [true, false]) {
      assert.deepEqual(resolvePostAuthDestination({ next, organizations: [], allowCreateTeam }), {
        path: "/onboarding/org?next=%2Fchannels%3Finstall%3Dslack", activateOrganizationId: null, createTeam: false,
      });
    }
    assert.deepEqual(resolvePostAuthDestination({ next, organizations: one }), {
      path: next, activateOrganizationId: "org-1", createTeam: false,
    });
    assert.deepEqual(resolvePostAuthDestination({ next, organizations: two }), {
      path: "/orgs?next=%2Fchannels%3Finstall%3Dslack", activateOrganizationId: null, createTeam: false,
    });
  });

  it("creates no team on the way back to the Setall app", () => {
    const next = "/native-sign-in?challenge=c&state=s";
    for (const allowCreateTeam of [true, false]) {
      assert.deepEqual(resolvePostAuthDestination({ next, organizations: [], allowCreateTeam }), { path: next, activateOrganizationId: null, createTeam: false });
    }
  });

  it("keeps the team that sign-in already opened", () => {
    const resolve = (activeOrganizationId: string | null, next: string | null = null) =>
      resolvePostAuthDestination({ next, organizations: two, activeOrganizationId }).path;
    assert.equal(resolve("org-2"), "/chat");
    assert.equal(resolve(null), "/orgs");
    assert.equal(resolve("org-they-left"), "/orgs");
    // Slack is added to a team the person picks, whichever is open.
    assert.equal(resolve("org-2", "/channels?install=slack"), "/orgs?next=%2Fchannels%3Finstall%3Dslack");
  });

  it("carries the page someone was opening to team creation", () => {
    const next = "/reminders?template=weekly&view=calendar";
    assert.equal(new URL(createTeamHref(next), "https://waka.example").searchParams.get("next"), next);
  });

  it("lets a safe next win over the organization count", () => {
    assert.deepEqual(resolvePostAuthDestination({ next: "/channels", organizations: two }), {
      path: "/channels",
      activateOrganizationId: null,
      createTeam: false,
    });
    assert.deepEqual(resolvePostAuthDestination({ next: "/account", organizations: one }), {
      path: "/account",
      activateOrganizationId: null,
      createTeam: false,
    });
  });

  it("creates a team first when there is none, then follows a workbench next", () => {
    assert.deepEqual(resolvePostAuthDestination({ next: "/channels", organizations: [] }), {
      path: "/channels",
      activateOrganizationId: null,
      createTeam: true,
    });
    assert.deepEqual(resolvePostAuthDestination({ next: "/reminders?view=calendar", organizations: [] }), {
      path: "/reminders?view=calendar",
      activateOrganizationId: null,
      createTeam: true,
    });
  });

  it("does not create a team when next joins or creates one, or needs none", () => {
    // Profile opens without a team, so nobody gets one on the way to deleting their account.
    for (const next of ["/invite/inv-1", "/join/tok_abc?x=1", "/onboarding/org", "/account", DELETE_ACCOUNT_SECTION]) {
      assert.deepEqual(resolvePostAuthDestination({ next, organizations: [] }), {
        path: next,
        activateOrganizationId: null,
        createTeam: false,
      }, next);
    }
    assert.equal(resolvePostAuthDestination({ next: DELETE_ACCOUNT_SECTION, organizations: [], allowCreateTeam: false }).path, DELETE_ACCOUNT_SECTION);
    // Only these prefixes qualify. Lookalike paths still trigger team creation.
    assert.equal(resolvePostAuthDestination({ next: "/invitee", organizations: [] }).createTeam, true);
    assert.equal(resolvePostAuthDestination({ next: "/join", organizations: [] }).createTeam, true);
    // Users who already have a team can follow invitation links normally.
    assert.deepEqual(resolvePostAuthDestination({ next: "/invite/inv-1", organizations: one }), {
      path: "/invite/inv-1",
      activateOrganizationId: null,
      createTeam: false,
    });
  });

  it("ignores open redirects and applies the organization rule", () => {
    assert.deepEqual(resolvePostAuthDestination({ next: "https://evil.example", organizations: [] }), {
      path: "/onboarding/org",
      activateOrganizationId: null,
      createTeam: false,
    });
    assert.deepEqual(resolvePostAuthDestination({ next: "//evil.example", organizations: one }), {
      path: "/chat",
      activateOrganizationId: "org-1",
      createTeam: false,
    });
    assert.deepEqual(resolvePostAuthDestination({ next: "/%2f%2fevil.example", organizations: two }), {
      path: "/orgs",
      activateOrganizationId: null,
      createTeam: false,
    });
    assert.deepEqual(resolvePostAuthDestination({ next: "/login", organizations: two }), {
      path: "/orgs",
      activateOrganizationId: null,
      createTeam: false,
    });
  });

  it("asks a new user to name their team, activates one, and lets many choose", () => {
    // A plain sign-in, or one headed for the console home, opens team creation instead of making a Default team.
    for (const next of [null, "/chat"]) {
      assert.deepEqual(resolvePostAuthDestination({ next, organizations: [] }), {
        path: "/onboarding/org",
        activateOrganizationId: null,
        createTeam: false,
      }, String(next));
    }
    assert.deepEqual(resolvePostAuthDestination({ next: "  ", organizations: one }), {
      path: "/chat",
      activateOrganizationId: "org-1",
      createTeam: false,
    });
    assert.deepEqual(resolvePostAuthDestination({ next: undefined, organizations: two }), {
      path: "/orgs",
      activateOrganizationId: null,
      createTeam: false,
    });
  });

  it("never silently creates a Default team when allowCreateTeam is false", () => {
    assert.deepEqual(resolvePostAuthDestination({ next: null, organizations: [], allowCreateTeam: false }), {
      path: "/onboarding/org",
      activateOrganizationId: null,
      createTeam: false,
    });
    assert.deepEqual(resolvePostAuthDestination({ next: "/channels", organizations: [], allowCreateTeam: false }), {
      path: "/onboarding/org",
      activateOrganizationId: null,
      createTeam: false,
    });
    assert.deepEqual(resolvePostAuthDestination({ next: "/join/tok_1", organizations: [], allowCreateTeam: false }), {
      path: "/join/tok_1",
      activateOrganizationId: null,
      createTeam: false,
    });
  });

  it("builds the login return url", () => {
    assert.equal(loginHref("/reminders"), "/login?next=%2Freminders");
  });
});
