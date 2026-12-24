import { billingEnabled, readCreditUsd } from "@waka/db/credits";
import { socialProviders } from "@/lib/auth/social-providers";
import { hasResendKey } from "@/lib/email";

import { AccountPanel } from "./account-panel";

export const dynamic = "force-dynamic";

export default async function AccountPage() {
  return <AccountPanel emailCodes={hasResendKey()} microsoft={socialProviders().microsoft} creditUsd={billingEnabled() ? readCreditUsd() : null} />;
}
