import assert from "node:assert/strict";
import { test } from "node:test";
import { poolSlots } from "./pool-slots";

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

test("pool slots cap concurrent holders, hand slots to waiters, and give up after the wait", async () => {
  const run = poolSlots(2, 50);
  let active = 0;
  let peak = 0;
  const hold = (ms: number) => run(async () => {
    active++;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, ms));
    active--;
    return ms;
  });
  const results = await Promise.all([hold(20), hold(20), hold(20), hold(20)]);
  assert.equal(peak, 2);
  assert.deepEqual(results, [{ value: 20 }, { value: 20 }, { value: 20 }, { value: 20 }]);

  // A caller that cannot get a slot within the wait gets null and runs nothing.
  const blockers = [hold(200), hold(200)];
  await tick();
  let ran = false;
  assert.equal(await run(async () => { ran = true; }), null);
  assert.equal(ran, false);
  await Promise.all(blockers);
  assert.deepEqual(await run(async () => "free"), { value: "free" });
});

test("nested calls reuse the caller's slot instead of waiting for another", async () => {
  const run = poolSlots(1, 20);
  const outer = await run(async () => (await run(async () => "inner"))?.value);
  assert.deepEqual(outer, { value: "inner" });
});

test("a throwing holder frees its slot", async () => {
  const run = poolSlots(1, 20);
  await assert.rejects(run(async () => { throw new Error("boom"); }), /boom/);
  assert.deepEqual(await run(async () => 1), { value: 1 });
});
