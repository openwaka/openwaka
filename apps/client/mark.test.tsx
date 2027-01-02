import { expect, open, test } from "nsh/test";

const LINES = ["done", "working", "needs", "problem", "paused"];

test("draws a line of its own for every mood, and a screen reader hears the mood only where the page names it", async () => {
  const app = await open("./mark.fixture.tsx");
  expect(app.accessibility("role:image[Setall]")?.name).toBe("Setall");
  for (const mood of LINES) {
    await app.press(`id:${mood}`);
    expect(LINES.filter((line) => app.count(`id:line-${line}`))).toEqual([mood]);
    expect(app.count(`role:image[Now ${mood}]`)).toBe(mood === "done" ? 0 : 1);
  }
  await app.press("id:done");
  expect(app.count("role:image")).toBe(1);
});

test("writes its line without any work of the app, and not at all for a person who wants less motion", async () => {
  const work: number[] = [];
  for (const reducedMotion of [false, true]) {
    const app = await open("./mark.fixture.tsx", { clock: {}, reducedMotion });
    const before = app.workCounts().ops;
    await app.press("id:working");
    const { ops } = app.workCounts();
    work.push(ops - before);
    await app.clock!.runFor(10_000);
    expect(app.workCounts().ops).toBe(ops);
  }
  // An animation takes orders of its own to begin.
  expect(work[1]!).toBeLessThan(work[0]!);
});
