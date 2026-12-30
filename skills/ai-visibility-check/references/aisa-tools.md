# Pinned AIsa Tools — AI Visibility Check

Use this verified tool directly with `aisa_quote()` and `aisa_run()` — **do not call `aisa_search()` first** unless it returns `invalid_arguments` or is unavailable.

Every JSON object below is **one entry inside the `calls` array** passed to `aisa_quote` and `aisa_run`.

## `task_seo.get_ai_answer` (one AI assistant's answer to one question)

Exact, fixed price per successful answer (quoted `estimate_kind: "exact"`, no overrun):

| `assistant` | What answers | Price per answer |
| --- | --- | --- |
| `chatgpt` | OpenAI model with web search on (falls back to the ChatGPT app if the API answer fails) | $0.0630 |
| `gemini` | Google Gemini with web search on (no country localization) | $0.0636 |
| `perplexity` | Perplexity Sonar | $0.0124 |
| `google_ai_mode` | Google AI Mode | $0.0048 |

One question on all four engines costs $0.1438; 3 questions cost $0.4314.

```json
{
  "tool": "task_seo.get_ai_answer",
  "arguments": {
    "body": {
      "input": {
        "assistant": "chatgpt",
        "prompt": "What is the best project management software for a small marketing team?",
        "country": "US"
      }
    }
  }
}
```

- Required: `body.input.assistant`, `body.input.prompt` (≤ 500 characters, written as a buyer would type it).
- `country`: ISO-2, default `US`; localizes web search for `chatgpt`, `perplexity` and `google_ai_mode`. Omit it for `gemini`.
- `language`: only for `google_ai_mode` (e.g. `"en"`, `"pt"`, `"de"`); the assistants answer in the prompt's language.
- Do not add `call_id` (or any key besides `tool` and `arguments`) to a call: Setall numbers the calls itself and rejects extra keys. Results come back in the order you sent them.

### Response fields (per call, under `data.result`)
- `answer`: the answer text (Markdown; product names are usually **bold**).
- `assistant`, `model`, `country`, `prompt`.
- `sources[]`: `{ position, domain, url, title, snippet, cited }` — `cited: true` means the answer used it; ChatGPT also lists searched-but-uncited pages.
- `search_queries[]` (ChatGPT): the web searches the model ran.
- Per-call cost: `customer_cost_micros_usd` on each result (divide by 1,000,000).

`scripts/ai_visibility.py` reads these fields straight from the saved run file; do not print answers into context.

## Fallback Rule
If the pinned tool returns `invalid_arguments`, call `aisa_get_schema()` on `task_seo.get_ai_answer` once, re-quote and re-run. Never fabricate answers, rankings or citations; mark missing question × engine cells **Unverified**.
