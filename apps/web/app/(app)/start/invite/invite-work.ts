import type { TranslationKey } from "@/lib/i18n";

/** What Waka does for parts of a team, each with the service it works in. */
export const WORK: { service: string; title: TranslationKey; team: TranslationKey }[] = [
  { service: "googleads", title: "startAds", team: "startAdsTeam" },
  { service: "hubspot", title: "startDeals", team: "startDealsTeam" },
  { service: "github", title: "startReviews", team: "startReviewsTeam" },
  { service: "googlecalendar", title: "startMeetings", team: "startMeetingsTeam" },
];
