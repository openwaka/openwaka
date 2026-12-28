"use client";

import { MemberPhotos } from "./person-avatar";
import { authClient } from "@/lib/auth/client";
import { orgResources, useOrgResource } from "@/lib/org-data";
import type { OrgMember } from "@/lib/api/team-api";

/** Share one directory lookup across all avatars, including places whose API only carries a person's id. */
export function MemberPhotoProvider({ orgId, children }: { orgId: string | null; children: React.ReactNode }) {
  const { data: session } = authClient.useSession();
  const { data } = useOrgResource(orgId ? orgResources.members(orgId) : null);
  const photos = new Map<string, string | null>();
  for (const member of (data?.members ?? []) as OrgMember[]) {
    for (const id of [member.userId, member.id, member.user.email]) photos.set(id, member.user.image);
  }
  // Session refetch after saving updates the account menu immediately, even before the directory refreshes.
  if (session?.user) {
    photos.set(session.user.id, session.user.image ?? null);
    photos.set(session.user.email, session.user.image ?? null);
    for (const member of (data?.members ?? []) as OrgMember[]) {
      if (member.userId === session.user.id) photos.set(member.id, session.user.image ?? null);
    }
  }
  return <MemberPhotos.Provider value={photos}>{children}</MemberPhotos.Provider>;
}
