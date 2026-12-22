import { billingEnabled, readCreditUsd } from "@waka/db/credits";
import { hasResendKey } from "@/lib/email";

import { AccountPanel } from "./account-panel";

export const dynamic = "force-dynamic";

export default async function AccountPage() {
  return <AccountPanel emailCodes={hasResendKey()} creditUsd={billingEnabled() ? readCreditUsd() : null} />;
}
