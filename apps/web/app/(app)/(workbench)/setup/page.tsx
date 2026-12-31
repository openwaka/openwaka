import { Suspense } from "react";

import { SetupView } from "@/components/setup-view";
import { emailSenderFromEnv } from "@/lib/email";

export const dynamic = "force-dynamic";

export default async function SetupPage() {
  const emailInvites = Boolean(await emailSenderFromEnv());
  return (
    <Suspense>
      <SetupView emailInvites={emailInvites} />
    </Suspense>
  );
}
