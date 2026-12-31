"use client";

import { Check, Copy } from "lucide-react";

import { Button } from "@/components/ui/button";
import { isOrgAdminRole } from "@/lib/api/org-role";
import { useLocale } from "@/lib/i18n";
import { listText } from "@/lib/locale";
import type { MemberRow } from "@/lib/members-data";
import { orgResources, useOrgResource } from "@/lib/org-data";
import { withOrg } from "@/lib/org-link";
import { useCopy } from "@/lib/use-copy";

const MAX_NAMES = 3;

/** "a team admin (Ana or Bo)", for a sentence that sends a member to an admin. Pass no team when the reader needs no admin. */
export function useTeamAdmin(orgId: string | null | undefined): string {
  const { t, locale } = useLocale();
  const { data } = useOrgResource(orgId ? orgResources.members(orgId) : null);
  const names = ((data?.members ?? []) as MemberRow[]).filter(({ role }) => isOrgAdminRole(role))
    .slice(0, MAX_NAMES).map(({ user }) => user.name || user.email);
  if (!names.length) return t("askAdmin");
  return t("askAdminNamed", { names: listText(names, locale, "disjunction") });
}

/** Copies the address of the page an admin has to open, by default this one. It names the team, which the admin may not have open. */
export function CopyAdminLink({ orgId, path }: { orgId: string; path?: string }) {
  const { t } = useLocale();
  const { copied, copy } = useCopy();
  return (
    <Button type="button" variant="outline" size="sm" onClick={() => {
      const { origin, pathname, search } = window.location;
      void copy(origin + withOrg(path ?? pathname + search, orgId), "link");
    }}>
      {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
      <span aria-live="polite">{t(copied ? "telegramLinkCopied" : "telegramCopyLink")}</span>
    </Button>
  );
}
