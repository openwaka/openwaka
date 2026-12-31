import { disableInstrumentation } from "eve/instrumentation";
import { agentRuns } from "eve/instrumentation/otel";

import { agentRunsPolicy } from "../lib/agent-runs";

// Eve's default without this file: export on Vercel previews and production only.
export default ["preview", "production"].includes(process.env.VERCEL_ENV ?? "")
  ? agentRuns({ exportPolicy: agentRunsPolicy() })
  : disableInstrumentation();
