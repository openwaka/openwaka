import type { Department } from "@/lib/departments";
import type { TranslationKey } from "@/lib/i18n";

/** What Waka does for parts of a team, each with the service it works in. */
export const WORK: { service: string; title: TranslationKey; department: Department }[] = [
  { service: "googleads", title: "startAds", department: "marketing" },
  { service: "hubspot", title: "startDeals", department: "sales" },
  { service: "github", title: "startReviews", department: "engineering" },
  { service: "googlecalendar", title: "startMeetings", department: "operations" },
];
