import { notFound, redirect } from "next/navigation";
import { headers } from "next/headers";
import { db } from "@waka/db";
import { ApprovalWelcome } from "@/components/approval-welcome";
import { earlyAccessSince } from "@/lib/early-access-config";
import { earlyAccessWelcome, maskedApprovalEmail } from "@/lib/early-access-welcome";
import { getAuth } from "@/lib/auth/auth";
import { socialProviders } from "@/lib/auth/social-providers";
import { canCreateTeam } from "@/lib/auth/team-limit";
import { isLocale } from "@/lib/locale";
import { resolveRequestLocale } from "@/lib/locale-server";
import { captureAggregateEvent } from "@/lib/analytics/product-server";
import { TEAM_NAME_MAX } from "@/lib/team-settings";
import { LocaleProvider } from "@/lib/i18n";

export const dynamic = "force-dynamic";
export const metadata = { title: "Welcome · Waka", referrer: "no-referrer" as const, robots: { index: false, follow: false } };

export default async function WelcomePage({ params }: { params: Promise<{ token: string }> }) {
  if (!earlyAccessSince()) notFound();
  const { token } = await params;
  const application = await earlyAccessWelcome(token);
  const state = !application ? "unknown" : application.claimedAt ? "used" : application.expired ? "expired" : "valid";
  captureAggregateEvent("waka_approval_opened", { link_state: state });
  const session = await (await getAuth()).api.getSession({ headers: await headers(), query: { disableRefresh: true, disableCookieCache: true } });
  const user = session?.user;
  if (state === "used" && user && application?.claimedUserId === user.id && application.organizationId &&
      await db.query.member.findFirst({ where: { userId: user.id, organizationId: application.organizationId } })) {
    redirect(`/chat?org=${encodeURIComponent(application.organizationId)}`);
  }
  const matching = !!user?.emailVerified && user.email.toLowerCase() === application?.email;
  const locale = isLocale(application?.locale) ? application.locale : await resolveRequestLocale();
  return <LocaleProvider initialLocale={locale} fixed><ApprovalWelcome token={token} state={state} locale={locale} providers={socialProviders()}
    application={state === "valid" && application ? {
      key: application.tokenHash!, company: Array.from(application.company).slice(0, TEAM_NAME_MAX).join(""),
      email: matching ? application.email : maskedApprovalEmail(application.email),
      account: user ? matching ? "matching" : "wrong" : "signed_out",
      hasTeam: matching && !!await db.query.member.findFirst({ where: { userId: user!.id } }),
      canCreate: !user || (matching && await canCreateTeam(user.id)),
      oldAccount: !!user && new Date(user.createdAt) < earlyAccessSince()!,
    } : null} /></LocaleProvider>;
}
