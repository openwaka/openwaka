import Image from "next/image";
import type { SolutionPageId } from "@/lib/landing-path";
import type { PlaybookCategory } from "@/lib/skill-categories";

type Scene = SolutionPageId | PlaybookCategory | "team" | "schedule" | "approval" | "legal"
  | "product" | "library" | "security" | "pricing" | "support" | "experts" | "partner-kit";

/** The software and tech page shows the product drawing until it has its own (scripts/share-cards/render.mjs does the same). */
const BORROWED_ART: Partial<Record<Scene, Scene>> = { tech: "product" };

/** Decorative spot illustrations sit directly on the paper, with no image frame. */
export function Illustration({ scene, className = "", eager = false }: { scene: Scene; className?: string; eager?: boolean }) {
  return (
    <Image src={`/editorial/${BORROWED_ART[scene] ?? scene}.webp`} alt="" width={627} height={627}
      unoptimized loading={eager ? "eager" : "lazy"} className={`spot-art ${className}`} />
  );
}

/** A newly published playbook can use its category art until it has its own drawing. */
const illustrated = new Set([
  "account-tracker", "ad-library-spy", "ai-visibility-check", "amazon-category-report",
  "b2b-lead-finder", "cn-content-research", "competitor-site-intel", "demand-signal-finder",
  "influencer-outreach", "keyword-niche-research", "social-trend-radar", "voice-of-customer-miner",
]);

export function TaskArt({ slug, category, eager = false }: { slug: string; category: PlaybookCategory; eager?: boolean }) {
  if (!illustrated.has(slug)) return <Illustration scene={category} eager={eager} />;
  return (
    <Image src={`/editorial/tasks/${slug}.webp`} alt="" width={627} height={627}
      unoptimized loading={eager ? "eager" : "lazy"} className="task-art" />
  );
}
