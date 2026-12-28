import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { LocaleProvider } from "@/lib/i18n";
import { ChatQueue } from "./chat-queue";

const file = { type: "file", url: "/file", filename: "plan.txt", mediaType: "text/plain" } as const;
const items = [{ id: "draft", text: "", createdAt: 1, files: [file, file] }];

test("the paused tray retains file-only messages and allows manual sending after Stop", () => {
  const html = renderToStaticMarkup(
    <LocaleProvider initialLocale="zh">
      <ChatQueue items={items} paused canSend canEdit onAction={() => {}} />
    </LocaleProvider>,
  );
  assert.match(html, /队列已暂停/);
  assert.match(html, /plan\.txt/);
  assert.match(html, /<\/svg>2<\/span>/);
  assert.match(html, /立即发送/);
  assert.doesNotMatch(html, / disabled=/);
});

test("a prompt blocks immediate sending and an occupied composer blocks editing but still allows removal", () => {
  const html = renderToStaticMarkup(
    <LocaleProvider initialLocale="en">
      <ChatQueue items={items} paused={false} canSend={false} canEdit={false} onAction={() => {}} />
    </LocaleProvider>,
  );
  assert.match(html, /<button[^>]* disabled="">Send now/);
  assert.match(html, /aria-label="Edit"[^>]* disabled=""/);
  assert.match(html, /aria-label="Remove"/);
  assert.equal(html.match(/ disabled=""/g)?.length, 2);
});
