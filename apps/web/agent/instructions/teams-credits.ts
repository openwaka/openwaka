import { defineDynamic, defineInstructions } from "eve/instructions";

import { teamsCreditsGuidance } from "../lib/teams-credits";

export default defineDynamic(ctx => {
  const content = ctx.session.auth.current?.authenticator === "waka-teams" && teamsCreditsGuidance();
  return content ? defineInstructions({ content }) : null;
});
