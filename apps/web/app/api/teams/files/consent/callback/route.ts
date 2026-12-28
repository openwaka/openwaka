import { completeTeamsFileConsent } from "@/lib/api/teams-file-consent";

export function GET(request: Request) {
  return completeTeamsFileConsent(request);
}
