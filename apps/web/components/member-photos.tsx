"use client";

import { useMemo } from "react";

import { MemberPhotos } from "./person-avatar";
import { authClient } from "@/lib/auth/client";
import { orgResources, useOrgResource } from "@/lib/org-data";
import type { OrgMember } from "@/lib/api/team-api";

/** Share one directory lookup across all avatars, including places whose API only carries a person's id. */
export function MemberPhotoProvider({ orgId, children }: { orgId: string | null; children: React.ReactNode }) {
  const { data: session } = authClient.useSession();
  const { data } = useOrgResource(orgId ? orgResources.members(orgId) : null);
  const members = data?.members as OrgMember[] | undefined;
  const user = session?.user;
  const photos = useMemo(() => {
    const map = new Map<string, string | null>();
    for (const member of members ?? []) {
      // The session refetches right after a save, so the member's own picture comes from there.
      const image = member.userId === user?.id ? user.image ?? null : member.user.image;
      for (const id of [member.userId, member.id, member.user.email]) map.set(id, image);
    }
    if (user) for (const id of [user.id, user.email]) map.set(id, user.image ?? null);
    return map;
  }, [members, user]);
  return <MemberPhotos.Provider value={photos}>{children}</MemberPhotos.Provider>;
}
