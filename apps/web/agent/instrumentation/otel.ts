import { disableInstrumentation } from "eve/instrumentation";
import { otel } from "eve/instrumentation/otel";
import { agentTraceConfig, captureTurn } from "../lib/agent-trace";

const config = agentTraceConfig(process.env);
export default config ? otel({
  resource: { "deployment.environment.name": config.environment, ...(config.release && { "service.version": config.release }) },
  tracePolicy: captureTurn,
}) : disableInstrumentation();
