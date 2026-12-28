import { trackProductEvent } from "../analytics/product-client";
import { accessFailureReason } from "../analytics/access-reason";
import { fetchMeContext } from "@/lib/api/real-client";
import { authClient } from "@/lib/auth/client";
import { createOrganizationRetryingSlugCollision } from "@/lib/auth/org-slug";
import { resolvePostAuthDestination } from "@/lib/auth/post-auth-destination";
import { markFirstVisit } from "@/lib/first-visit";
import { browserTimeZone } from "@/lib/time-zone";
import type { TranslationKey } from "@/lib/i18n";

export type AfterSignIn = { ok: true; path: string } | { ok: false; errorKey: TranslationKey };

/**
 * Resolve the post-sign-in destination with resolvePostAuthDestination. Read the team list, create Default in the
 * browser's time zone if empty and the deployment accepts a new team, and call setActive when needed.
 * Return the path for the caller to open. /login and the Continue buttons on invite and join pages share this
 * function. Callers allow only one invocation at a time.
 */
export async function continueAfterSignIn(input: { next: string | null }): Promise<AfterSignIn> {
  try {
    const me = await fetchMeContext();
    if (me.status !== 200) return { ok: false, errorKey: "loginErrorOrganizations" };
    const organizations = (me.body.organizations ?? []).flatMap((org) =>
      org && typeof org.id === "string" ? [{ id: org.id }] : [],
    );
    const destination = resolvePostAuthDestination({
      next: input.next,
      organizations,
      // Not me.body.orgId: without an open team it names the first one the person joined.
      activeOrganizationId: organizations.length > 1 ? (await authClient.getSession()).data?.session.activeOrganizationId : null,
      // A deployment that already hosts its one team sends users without a team to /onboarding/org, which asks for an invitation.
      allowCreateTeam: me.body.canCreateTeam === true,
    });
    let activate = destination.activateOrganizationId;
    if (destination.createTeam) {
      const name = "Default";
      const timeZone = browserTimeZone();
      const created = await createOrganizationRetryingSlugCollision(
        (slug) => authClient.organization.create({ name, slug, ...(timeZone ? { timeZone } : {}) }),
        name,
      );
      if (created.error || !created.data?.id) {
        trackProductEvent("waka_team_creation_failed", { entry_point: "deep_link", reason: accessFailureReason(created.error) });
        return { ok: false, errorKey: "accountErrorCreateOrg" };
      }
      activate = created.data.id;
      markFirstVisit({ kind: "created" });
    }
    if (activate) {
      const active = await authClient.organization.setActive({ organizationId: activate });
      if (active.error) return { ok: false, errorKey: "accountErrorSwitch" };
    }
    return { ok: true, path: destination.path };
  } catch {
    return { ok: false, errorKey: "loginErrorOrganizations" };
  }
}
