import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

import { LocaleProvider } from "@/lib/i18n";
import { GoalRoute } from "./goal-parts";

/** The lines of a plan with `count` steps, the first `done` of them finished. */
const lines = (count: number, done: number, ended = false) => renderToStaticMarkup(
  <LocaleProvider initialLocale="en">
    <GoalRoute steps={Array.from({ length: count }, (_, index) => ({ step: `Step ${index + 1}`, done: index < done }))} ended={ended} tick="Checks tomorrow" end="All booked" />
  </LocaleProvider>,
).split("</li>").map((line) => line.replace(/<span class="sr-only">.*?<\/span>|<[^>]+>/g, "")).filter(Boolean);

test("a long plan folds its far ends, but never a single step", () => {
  assert.deepEqual(lines(12, 6), ["5 earlier steps done", "Step 6", "Step 7", "Checks tomorrow", "Step 8", "Step 9", "3 more steps", "All booked"]);
  assert.deepEqual(lines(7, 2), ["Step 1", "Step 2", "Step 3", "Checks tomorrow", "Step 4", "Step 5", "2 more steps", "All booked"]);
  assert.deepEqual(lines(8, 4), ["3 earlier steps done", "Step 4", "Step 5", "Checks tomorrow", "Step 6", "Step 7", "Step 8", "All booked"]);
});

test("a goal whose steps are all done still says when it goes on, until it ends", () => {
  assert.deepEqual(lines(2, 2), ["Step 1", "Step 2", "Checks tomorrow", "All booked"]);
  assert.deepEqual(lines(8, 8), ["7 earlier steps done", "Step 8", "Checks tomorrow", "All booked"]);
  assert.deepEqual(lines(2, 2, true), ["Step 1", "Step 2", "All booked"]);
});
