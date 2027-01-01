// A fake AI Gateway for browser tests that need whole replies without a real model.
import { createServer } from "node:http";
import { once } from "node:events";

const modelId = "anthropic/claude-sonnet-5.5";
const INTRO = "Hi Ada, I'm Setall, your team's AI coworker. Ask me anything, or give me something to do.";

const sse = (part) => `data: ${JSON.stringify(part)}\n\n`;
const usage = { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } };
const finish = (unified = "stop") => sse({ type: "finish", finishReason: { unified }, providerMetadata: { gateway: { cost: "0.00008" } }, usage });
const words = (text) => sse({ type: "text-delta", id: "r", delta: text });
const reply = (text) => sse({ type: "text-start", id: "r" }) + words(text) + sse({ type: "text-end", id: "r" }) + finish();

/**
 * `answers` has the reply to each message that contains its key, in two parts. Anything else is repeated. `tool` may name a
 * call to make first instead. What the test holds gets its first words at once and the rest when the test releases it.
 * What the test breaks is an error until the test mends it.
 */
export async function startGateway(answers, tool = () => null, observe) {
  const holds = new Map(), broken = new Set();
  const server = createServer(async (req, res) => {
    if (req.url === "/v1/models/catalog") {
      return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        models: [{ slug: modelId, providers: [{ provider: "anthropic", providerModelId: "claude-sonnet-5.5", contextWindowTokens: 200_000 }] }], providerAliases: {},
      }));
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (req.method !== "POST" || !req.url.endsWith("/language-model")) return res.writeHead(404).end();
    const request = JSON.parse(Buffer.concat(chunks).toString());
    observe?.(request);
    const { prompt } = request;
    const asked = prompt.findLastIndex((message) => message.role === "user");
    const said = (prompt[asked]?.content ?? []).filter((part) => part.type === "text").map((part) => part.text).join("\n");
    if ([...broken].some((key) => said.includes(key))) {
      return res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: "Broken by the test", type: "invalid_request_error" } }));
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    if (said.includes("opened web chat")) return res.end(reply(INTRO));
    const call = JSON.stringify(prompt.slice(asked)).includes("tool-result") ? null : tool(said);
    if (call) return res.end(sse({ type: "tool-call", toolCallId: "call", toolName: call.name, input: JSON.stringify(call.input) }) + finish("tool-calls"));
    const [key, [first, rest]] = Object.entries(answers).find(([question]) => said.includes(question)) ?? [said, ["", `You said: ${said}`]];
    const held = holds.get(key);
    if (!held) return res.end(reply(first + rest));
    res.write(sse({ type: "text-start", id: "r" }) + (first ? words(first) : ""));
    await held.promise;
    res.end(words(rest) + sse({ type: "text-end", id: "r" }) + finish());
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    env: { WAKA_E2E_GATEWAY_ORIGIN: `http://127.0.0.1:${server.address().port}`, WAKA_MODEL: modelId, AI_GATEWAY_API_KEY: "test-gateway-key", WAKA_E2E_BASE_SANDBOX: "1" },
    hold: (key) => { holds.set(key, Promise.withResolvers()); },
    break: (key) => { broken.add(key); },
    mend: (key) => { broken.delete(key); },
    release: (key) => { holds.get(key).resolve(); holds.delete(key); },
    async stop() {
      for (const { resolve } of holds.values()) resolve();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
