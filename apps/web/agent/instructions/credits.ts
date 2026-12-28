import { defineDynamic, defineInstructions } from "eve/instructions";

import { creditsGuidance } from "../lib/teams-credits";

export default defineDynamic(ctx => {
  const content = creditsGuidance(ctx.session.auth.current?.authenticator === "waka-teams");
  return content ? defineInstructions({ content }) : null;
});
