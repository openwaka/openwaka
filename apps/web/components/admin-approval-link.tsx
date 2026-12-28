"use client";

import { Check, Copy } from "lucide-react";

import { Button } from "@/components/ui/button";
import { trackProductEvent } from "@/lib/analytics/product-client";
import { useLocale } from "@/lib/i18n";
import type { AdminApproval } from "@/lib/microsoft-approval";
import { useCopy } from "@/lib/use-copy";

/** What to do when Microsoft asks for an administrator's approval. Microsoft does not tell Waka that it asked. */
export function AdminApprovalLink({ approval, surface, organizationId }: {
  approval: AdminApproval;
  surface: "console" | "chat";
  organizationId?: string | null;
}) {
  const { t } = useLocale();
  const { copied, copy } = useCopy();
  const { url } = approval;
  return (
    <div className="space-y-3 text-left">
      <p className="text-2sm leading-relaxed text-muted-foreground">{t(url ? "adminApprovalHint" : "adminApprovalConnectFirst")}</p>
      {url ? (
        <Button type="button" variant="outline" size="sm" onClick={async () => {
          if (await copy(url, "link")) trackProductEvent("waka_admin_approval_interacted", { surface, action: "link_copied", org_id: organizationId });
        }}>
          {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
          <span aria-live="polite">{t(copied ? "adminApprovalCopied" : "adminApprovalCopy")}</span>
        </Button>
      ) : null}
    </div>
  );
}
