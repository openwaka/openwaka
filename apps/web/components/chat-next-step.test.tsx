import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { LocaleProvider } from "@/lib/i18n";
import { NextStepSend, NextStepSuggestion, answeredMessage, suggestionKey } from "./chat-next-step";

const key = (name: string, held = {}) => suggestionKey({ key: name, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, ...held });

test("accepted suggestions count only on admission, once, with edits and never after clearing", () => {
  const send = new NextStepSend();
  for (const text of ["Compare the invoices", "Compare only overdue invoices"]) {
    send.accept("Compare the invoices");
    send.change(text);
    assert.equal(send.confirm("unsubmitted"), undefined);
    send.submit("m1", text);
    send.change(""); // Sending clears the box without discarding the pending attribution.
    assert.equal(send.confirm("another message"), undefined);
    assert.equal(send.confirm("m1"), text !== "Compare the invoices");
    assert.equal(send.confirm("m1"), undefined);
    send.submit("m2", text);
    assert.equal(send.confirm("m2"), undefined);
  }
  for (const empty of ["", "  "]) {
    send.accept("Compare the invoices");
    send.change(empty);
    send.change("Compare the invoices");
    send.submit("cleared", "Compare the invoices");
    assert.equal(send.confirm("cleared"), undefined);
  }
  send.accept("Compare the invoices");
  assert.equal(new NextStepSend().confirm("left the page"), undefined);
  send.submit("queued", "Compare the invoices");
  send.restore("queued");
  send.change("Compare only overdue invoices");
  send.submit("edited queue", "Compare only overdue invoices");
  assert.equal(send.confirm("queued"), undefined);
  assert.equal(send.confirm("edited queue"), true);
  send.restore("edited queue");
  send.submit("repeat", "Compare only overdue invoices");
  assert.equal(send.confirm("repeat"), undefined);
});

test("Tab takes the suggestion and Escape drops it, but Shift+Tab, shortcuts, Enter and letters keep their meaning", () => {
  assert.equal(key("Tab"), "accept");
  assert.equal(key("Escape"), "dismiss");
  for (const held of ["shiftKey", "altKey", "ctrlKey", "metaKey"]) assert.equal(key("Tab", { [held]: true }), null, held);
  for (const name of ["Enter", "a", "ArrowRight", "Process"]) assert.equal(key(name), null, name);
});

test("only a reply that came while the page was open can have a suggestion, under the same message before and after it is saved", () => {
  const loaded = new Set(["reply:m1:session:turn"]);
  const after = (id: string, streamed?: string) => answeredMessage([{ id: "m2", role: "user" }, { id, role: "assistant" }], loaded, streamed);
  assert.equal(after("live", "live"), "m2", "streamed here");
  assert.equal(after("reply:m2:session:turn", "live"), "m2", "read in the history");
  assert.equal(after("reply:m1:session:turn"), null, "it was there on load");
  for (const id of ["live", "run-1", "skill-review:1", "reply::session:turn"]) assert.equal(after(id), null, id);
  assert.equal(answeredMessage([], loaded), null);
  assert.equal(answeredMessage([{ id: "live", role: "assistant" }, { id: "m3", role: "user" }], loaded, "live"), null, "the member wrote again");
});

test("the suggestion is plain text with a key hint, out of the Tab order", () => {
  const html = renderToStaticMarkup(
    <LocaleProvider initialLocale="zh">
      <NextStepSuggestion text={"<b>把它们</b> [整理](x) 成表格"} onTap={() => {}} />
    </LocaleProvider>,
  );
  assert.match(html, /<span aria-hidden="true"[^>]*>&lt;b&gt;把它们&lt;\/b&gt; \[整理\]\(x\) 成表格<\/span><kbd aria-hidden="true"[^>]*>Tab<\/kbd>/);
  assert.match(html, /<button[^>]* tabindex="-1" aria-label="填入建议"/);
});
