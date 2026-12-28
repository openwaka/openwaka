"use client";

import { cn } from "cn";
import { createContext, useContext, useState } from "react";

/** Only signed-in workbench pages provide pictures; public surfaces keep initials. */
export const MemberPhotos = createContext<ReadonlyMap<string, string | null>>(new Map());

/** Pick a solid avatar color by ID so a member has the same color throughout the app. */
const PERSON_COLORS = ["#1F8F63", "#7C5CFF", "#D9480F", "#0E7C66", "#C2410C", "#3370FF"] as const;

function hashIndex(seed: string, size: number): number {
  let hash = 2166136261;
  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % size;
}

function personInitial(label: string): string {
  const first = Array.from(label.trim())[0];
  return first ? first.toLocaleUpperCase() : "?";
}

/** Solid circular avatar with white initials. Set its size via className (default 30px). */
export function PersonAvatar({ id, label, personId = id, className }: { id: string; label: string; personId?: string; className?: string }) {
  const image = useContext(MemberPhotos).get(personId);
  const [failed, setFailed] = useState<string | null>(null);
  const source = image && /^\/api\/members\/[^/?#]+\/photo\?v=[a-f0-9]{64}$/.test(image) && failed !== image ? image : null;
  return (
    <span
      aria-hidden
      className={cn(
        "relative flex size-[30px] shrink-0 items-center justify-center overflow-hidden rounded-full text-[13px] font-semibold leading-none text-white",
        className,
      )}
      style={{ backgroundColor: PERSON_COLORS[hashIndex(id || label, PERSON_COLORS.length)] }}
    >
      {personInitial(label)}
      {source ? (
        // Authenticated, already resized image; never send it to an image optimizer.
        // eslint-disable-next-line @next/next/no-img-element
        <img key={source} src={source} alt="" className="absolute inset-0 size-full object-cover" onError={() => setFailed(source)} />
      ) : null}
    </span>
  );
}
