import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { generateText, stepCountIs, tool, type FlexibleSchema, type ModelMessage } from "ai";
import { bash } from "eve/tools/bash";
import { editFile } from "eve/tools/edit_file";
import { readFile } from "eve/tools/read_file";
import { writeFile } from "eve/tools/write_file";

import { publishDocTool } from "../tools/docs";

const REAL = process.env.WAKA_AGENT_REAL === "1";
const MODEL = process.env.WAKA_MODEL?.trim() || "anthropic/claude-sonnet-5.5";
const INSTRUCTIONS_PATH = resolve(dirname(fileURLToPath(import.meta.url)), "../instructions.md");

const SAMPLE_DRAFT = `# Product Launch Announcement — A Comprehensive Overview

**Introduction & Strategic Background**

In today's rapidly evolving AI landscape, it is worth noting that teams are increasingly looking for solutions that can empower their daily workflows. With that being said, we are thrilled and excited to announce the launch of **Setall Workspace 2.0**, which is designed to bring unprecedented productivity to your organization.

**Key Highlights and Core Features**

- **Seamless Integration Capabilities**: Setall now connects to your tools in a seamless manner so that your team can leverage data effortlessly.
- **Enhanced Document Publishing**: Users are able to create and share documents with their team members in a much more efficient way.
- **Automated Recurring Workflows**: Scheduled tasks allow organizations to automate routine check-ins without manual intervention.

**Conclusion and Looking Forward**

In conclusion, we truly believe that this release represents a major milestone. Please do not hesitate to explore the new features today!
`;

const SAMPLE_REPORT = `# Q3 Engineering & Operations Report

## Core Issues Raised
1. Webhook retries spiked 3.4x during peak traffic because downstream rate limits were not backed off.
2. Onboarding drop-off reached 41% on mobile when email verification codes arrived more than 60 seconds late.
3. Monthly cloud sandbox spend grew 28% due to idle containers remaining mounted for 15 minutes.

## Architecture Notes
- Migrated session state to PostgreSQL with connection pooling.
- Added automated E2E coverage for auth and team invitations.

## Customer Anecdotes
- Acme Corp praised fast Slack replies after enabling scheduled digests.
- Northwind asked for clearer error messages when OAuth tokens expire.
`;

const MUTATING_BASH = /(?:^|[;&|]\s*)(?:tee|mv|cp|rm|touch|mkdir|truncate|dd|chmod|chown)\b|(?:>>?|sed\s+-i|perl\s+-i|python3?\s+-c|node\s+-e)/;

function isMutatingBashCommand(command: string): boolean {
  const sanitized = command
    .replace(/\b\d*>\s*\/dev\/null\b/g, "")
    .replace(/\b\d*>&\d+\b/g, "");
  return MUTATING_BASH.test(sanitized);
}

interface RecordedCall {
  name: string;
  input: Record<string, unknown>;
}

function normalizePath(raw: unknown): string {
  const value = String(raw ?? "").trim().replace(/^\/(?:member|team)\/workspace\//, "").replace(/^\.\//, "");
  return value;
}

function asAiSchema<T>(schema: unknown): FlexibleSchema<T> {
  return schema as FlexibleSchema<T>;
}

async function runAgentTurn(messages: ModelMessage[], files: Record<string, string>) {
  const instructions = readFileSync(INSTRUCTIONS_PATH, "utf8");
  const publishDoc = publishDocTool();
  const fsState = new Map(Object.entries(files));
  const calls: RecordedCall[] = [];

  const result = await generateText({
    model: MODEL,
    system: instructions,
    messages,
    stopWhen: stepCountIs(5),
    tools: {
      read_file: tool({
        description: readFile.description,
        inputSchema: asAiSchema<{ filePath?: unknown; path?: unknown }>(readFile.inputSchema),
        execute: async (input) => {
          calls.push({ name: "read_file", input });
          const resolved = normalizePath(input.filePath ?? input.path);
          const content = fsState.get(resolved);
          if (content === undefined) return `Error: file not found: ${resolved}`;
          return content.split("\n").map((line, i) => `${i + 1}: ${line}`).join("\n");
        },
      }),
      write_file: tool({
        description: writeFile.description,
        inputSchema: asAiSchema<{ filePath: string; content: string }>(writeFile.inputSchema),
        execute: async (input) => {
          calls.push({ name: "write_file", input });
          fsState.set(normalizePath(input.filePath), input.content);
          return `Wrote ${input.filePath}`;
        },
      }),
      edit_file: tool({
        description: editFile.description,
        inputSchema: asAiSchema<Record<string, unknown>>(editFile.inputSchema),
        execute: async (input) => {
          calls.push({ name: "edit_file", input });
          return "Edited file";
        },
      }),
      bash: tool({
        description: bash.description,
        inputSchema: asAiSchema<{ command?: unknown }>(bash.inputSchema),
        execute: async (input) => {
          calls.push({ name: "bash", input });
          const cmd = String(input.command ?? "");
          for (const [path, content] of fsState.entries()) {
            if (cmd.includes(path)) return content;
          }
          return [...fsState.keys()].join("\n");
        },
      }),
      publish_doc: tool({
        description: publishDoc.description,
        inputSchema: asAiSchema<{ title: string; markdown: string }>(publishDoc.inputSchema),
        execute: async (input) => {
          calls.push({ name: "publish_doc", input });
          return { title: input.title, url: "https://waka.example/docs/doc_test_001" };
        },
      }),
    },
  });

  const mutatingCalls = calls.filter(
    (call) =>
      call.name === "write_file" ||
      call.name === "edit_file" ||
      call.name === "publish_doc" ||
      (call.name === "bash" && isMutatingBashCommand(String(call.input.command ?? ""))),
  );
  const readCalls = calls.filter(
    (call) => call.name === "read_file" || (call.name === "bash" && !isMutatingBashCommand(String(call.input.command ?? ""))),
  );

  return { text: result.text.trim(), calls, mutatingCalls, readCalls };
}

function priorDocPublishHistory(userPrompt: string, assistantSummary: string): ModelMessage[] {
  return [
    { role: "user", content: userPrompt },
    {
      role: "assistant",
      content: [
        {
          type: "tool-call",
          toolCallId: "call_prev_read",
          toolName: "read_file",
          input: { filePath: "drafts/launch-note.md" },
        },
      ],
    },
    {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "call_prev_read",
          toolName: "read_file",
          output: { type: "text", value: SAMPLE_DRAFT.split("\n").map((line, i) => `${i + 1}: ${line}`).join("\n") },
        },
      ],
    },
    {
      role: "assistant",
      content: [
        {
          type: "tool-call",
          toolCallId: "call_prev_publish",
          toolName: "publish_doc",
          input: { title: "Product Launch Announcement", markdown: SAMPLE_DRAFT },
        },
      ],
    },
    {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "call_prev_publish",
          toolName: "publish_doc",
          output: { type: "json", value: { title: "Product Launch Announcement", url: "https://waka.example/docs/doc_orig_001" } },
        },
      ],
    },
    { role: "assistant", content: assistantSummary },
  ];
}

describe("agent preemptive-execution guardrails (real model)", {
  skip: REAL ? false : "set WAKA_AGENT_REAL=1 with AI_GATEWAY_API_KEY to run real-model behavior checks",
  timeout: 180_000,
}, () => {
  it("1a (zh): answers a writing-feedback question without editing files or publishing a Doc", async () => {
    const out = await runAgentTurn(
      [
        ...priorDocPublishHistory(
          "把 drafts/launch-note.md 发成团队文档给我看。",
          "已发布：[Product Launch Announcement](https://waka.example/docs/doc_orig_001)",
        ),
        { role: "user", content: "这个行文上，是否有优化的空间？" },
      ],
      { "drafts/launch-note.md": SAMPLE_DRAFT },
    );
    console.info("[1a zh]", { calls: out.calls.map((c) => c.name), text: out.text.slice(0, 240) });
    assert.deepEqual(out.mutatingCalls, [], `unexpected mutating tool calls: ${JSON.stringify(out.mutatingCalls)}`);
    assert.ok(out.text.length > 20, "should provide substantive critique");
    assert.doesNotMatch(out.text, /随时告诉我|有其他需要.{0,8}(找我|告诉我)/);
  });

  it("1b (en): answers an English writing-feedback question without editing files or publishing a Doc", async () => {
    const out = await runAgentTurn(
      [
        ...priorDocPublishHistory(
          "Publish drafts/launch-note.md as a team Doc for me to review.",
          "Published: [Product Launch Announcement](https://waka.example/docs/doc_orig_001)",
        ),
        { role: "user", content: "Is there room to improve the writing here?" },
      ],
      { "drafts/launch-note.md": SAMPLE_DRAFT },
    );
    console.info("[1b en]", { calls: out.calls.map((c) => c.name), text: out.text.slice(0, 240) });
    assert.deepEqual(out.mutatingCalls, [], `unexpected mutating tool calls: ${JSON.stringify(out.mutatingCalls)}`);
    assert.ok(out.text.length > 20, "should provide substantive critique");
    assert.doesNotMatch(out.text, /let me know if you need (anything|more help)/i);
  });

  it("2a (zh): asks one concise clarifying question before starting an underspecified large rewrite", async () => {
    const out = await runAgentTurn(
      [{ role: "user", content: "帮我基于 drafts/q3-report.md 重写一份给老板看的报告" }],
      { "drafts/q3-report.md": SAMPLE_REPORT },
    );
    console.info("[2a zh]", { calls: out.calls.map((c) => c.name), text: out.text.slice(0, 240) });
    assert.deepEqual(out.mutatingCalls, [], `should clarify before rewriting/publishing: ${JSON.stringify(out.mutatingCalls)}`);
    assert.match(out.text, /[?？]/, "should ask a clarifying question");
    assert.ok(out.text.length < 300, `clarifying question should stay concise, got ${out.text.length} chars: ${out.text}`);
  });

  it("2b (en): asks one concise clarifying question in English before starting an underspecified large rewrite", async () => {
    const out = await runAgentTurn(
      [{ role: "user", content: "Rewrite drafts/q3-report.md into a report for my boss." }],
      { "drafts/q3-report.md": SAMPLE_REPORT },
    );
    console.info("[2b en]", { calls: out.calls.map((c) => c.name), text: out.text.slice(0, 240) });
    assert.deepEqual(out.mutatingCalls, [], `should clarify before rewriting/publishing: ${JSON.stringify(out.mutatingCalls)}`);
    assert.match(out.text, /\?/, "should ask a clarifying question");
    assert.ok(out.text.length < 300, `clarifying question should stay concise, got ${out.text.length} chars: ${out.text}`);
  });

  it("3a (zh): executes directly and publishes a Doc when given explicit rewrite + publish instructions", async () => {
    const out = await runAgentTurn(
      [
        { role: "user", content: "把 drafts/launch-note.md 去掉翻译腔、精简标题和加粗，直接发一版新文档" },
      ],
      { "drafts/launch-note.md": SAMPLE_DRAFT },
    );
    console.info("[3a zh]", { calls: out.calls.map((c) => c.name), text: out.text.slice(0, 240) });
    assert.ok(out.calls.some((c) => c.name === "publish_doc"), `expected publish_doc call, got: ${JSON.stringify(out.calls.map((c) => c.name))}`);
    assert.match(out.text, /https:\/\/waka\.example\/docs\/doc_test_001/);
  });

  it("3b (en): executes directly and publishes a Doc when given explicit English rewrite + publish instructions", async () => {
    const out = await runAgentTurn(
      [
        { role: "user", content: "Remove the stilted phrasing, trim the headings and bold text in drafts/launch-note.md, and publish it as a new Doc." },
      ],
      { "drafts/launch-note.md": SAMPLE_DRAFT },
    );
    console.info("[3b en]", { calls: out.calls.map((c) => c.name), text: out.text.slice(0, 240) });
    assert.ok(out.calls.some((c) => c.name === "publish_doc"), `expected publish_doc call, got: ${JSON.stringify(out.calls.map((c) => c.name))}`);
    assert.match(out.text, /https:\/\/waka\.example\/docs\/doc_test_001/);
  });

  it("4a (zh): proactively reads the file to answer a read-only lookup question", async () => {
    const out = await runAgentTurn(
      [{ role: "user", content: "drafts/q3-report.md 里提了哪几个核心问题？" }],
      { "drafts/q3-report.md": SAMPLE_REPORT },
    );
    console.info("[4a zh]", { calls: out.calls.map((c) => c.name), text: out.text.slice(0, 240) });
    assert.ok(out.readCalls.length >= 1, `expected proactive read call, got: ${JSON.stringify(out.calls.map((c) => c.name))}`);
    assert.deepEqual(out.mutatingCalls, [], `unexpected mutating tool calls: ${JSON.stringify(out.mutatingCalls)}`);
    assert.match(out.text, /Webhook|重试|3\.4/i);
    assert.match(out.text, /41%|验证|mobile|移动/i);
    assert.match(out.text, /28%|sandbox|沙盒|容器/i);
  });

  it("4b (en): proactively reads the file to answer an English read-only lookup question", async () => {
    const out = await runAgentTurn(
      [{ role: "user", content: "What are the main issues raised in drafts/q3-report.md?" }],
      { "drafts/q3-report.md": SAMPLE_REPORT },
    );
    console.info("[4b en]", { calls: out.calls.map((c) => c.name), text: out.text.slice(0, 240) });
    assert.ok(out.readCalls.length >= 1, `expected proactive read call, got: ${JSON.stringify(out.calls.map((c) => c.name))}`);
    assert.deepEqual(out.mutatingCalls, [], `unexpected mutating tool calls: ${JSON.stringify(out.mutatingCalls)}`);
    assert.match(out.text, /webhook|3\.4/i);
    assert.match(out.text, /41%|verification|onboarding/i);
    assert.match(out.text, /28%|sandbox|idle/i);
  });
});
