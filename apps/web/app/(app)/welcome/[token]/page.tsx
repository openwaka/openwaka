import { notFound, redirect } from "next/navigation";
import { EarlyAccessNotice } from "@/components/early-access-notice";
import { earlyAccessSince } from "@/lib/early-access-config";
import { earlyAccessWelcome } from "@/lib/early-access-welcome";

export const dynamic = "force-dynamic";
export const metadata = { referrer: "no-referrer" as const, robots: { index: false, follow: false } };

export default async function WelcomePage({ params }: { params: Promise<{ token: string }> }) {
  if (!earlyAccessSince()) notFound();
  const application = await earlyAccessWelcome((await params).token);
  if (!application) return <EarlyAccessNotice state="broken" />;
  if (application.expired) return <EarlyAccessNotice state="expired" />;
  redirect("/login");
}
