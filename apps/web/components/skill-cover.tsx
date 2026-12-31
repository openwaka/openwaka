"use client";

import Image from "next/image";
import { cn } from "cn";

import type { SkillShowcaseCover } from "@/lib/skill-showcase";

/** A playbook's illustration. It is drawn in greys and one blue on white, so the dark theme turns light and dark around and keeps the hue. A skill without one shows none: nothing here is made up. */
export function SkillCover({ cover, compact = false, className }: { cover: SkillShowcaseCover; compact?: boolean; className?: string }) {
  return (
    <div className={cn("relative w-full overflow-hidden bg-card select-none", compact ? "aspect-[16/10]" : "aspect-[16/9]", className)}>
      <Image
        src={cover.src}
        alt={cover.alt}
        fill
        sizes={compact ? "(min-width: 768px) 320px, 100vw" : "(min-width: 768px) 460px, 100vw"}
        className="object-cover object-center transition-transform duration-200 group-hover:scale-[1.02] motion-reduce:transition-none motion-reduce:group-hover:scale-100 dark:invert-[.9] dark:hue-rotate-180"
      />
    </div>
  );
}
