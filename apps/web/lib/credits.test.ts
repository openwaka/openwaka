import assert from "node:assert/strict";
import { it } from "node:test";
import { MICROS_PER_USD, readCreditMarkup, readCreditUsd } from "@waka/db/credits";

import { creditInputMicros, creditUsagePercent, formatCredits } from "./credits";

it("rounds balances down and spend to nearest, while showing positive sub-credit amounts", () => {
  const price = readCreditUsd({});
  assert.equal(formatCredits("0", "en", price), "0");
  assert.equal(formatCredits("2499", "en", price), "<1");
  assert.equal(formatCredits("3749", "en", price, { markup: "1", rounding: "nearest" }), "1");
  assert.equal(formatCredits("3750", "en", price), "1");
  assert.equal(formatCredits("3750", "en", price, { markup: "1", rounding: "nearest" }), "2");
  assert.equal(formatCredits("1", "en", price, { markup: "1.25", rounding: "nearest" }), "<1");
  assert.equal(formatCredits("75000", "en", price, { rounding: "ceil" }), "30");
  assert.equal(formatCredits("75001", "en", price, { rounding: "ceil" }), "31");
  assert.equal(formatCredits("25000001", "pt-BR", price), "10.000");
  assert.equal(formatCredits("9007199254740993", "en", "0.000001"), "9,007,199,254,740,993");
  assert.equal(formatCredits(3_000, "en", price, { markup: "1.25", rounding: "nearest" }), "2");
});

it("changes only display output with the price and preserves unedited money in inputs", () => {
  const micros = "25003001";
  const standard = readCreditUsd({});
  const adjusted = readCreditUsd({ WAKA_CREDIT_USD: "0.003" });
  assert.equal(formatCredits(micros, "en", standard), "10,001");
  assert.equal(formatCredits(micros, "en", adjusted), "8,334");
  assert.equal(creditInputMicros("8334", "8334", micros, adjusted), micros);
  assert.equal(creditInputMicros("8335", "8334", micros, adjusted), "25005000");
  assert.equal(creditInputMicros("<1", "<1", "300", adjusted), "300");
  assert.equal(creditInputMicros("1.5", "8334", micros, adjusted), null);
  assert.deepEqual([10, 25, 50, 100].map((usd) => formatCredits(BigInt(usd) * MICROS_PER_USD, "en", standard)), [
    "4,000", "10,000", "20,000", "40,000",
  ]);
});

it("requires positive decimal settings at startup", () => {
  assert.equal(readCreditMarkup({}), "1");
  assert.equal(readCreditMarkup({ WAKA_CREDIT_MARKUP: " 1.25 " }), "1.25");
  for (const value of ["", "0.0", "-1", "NaN", "Infinity", "0x1", "1e3", "1.2.3", "  "]) {
    assert.throws(() => readCreditUsd({ WAKA_CREDIT_USD: value }), /WAKA_CREDIT_USD must be a positive decimal/);
    assert.throws(() => readCreditMarkup({ WAKA_CREDIT_MARKUP: value }), /WAKA_CREDIT_MARKUP must be a positive decimal/);
  }
});

it("calculates usage against starter or plan grants and clamps zero and excess balances", () => {
  assert.equal(creditUsagePercent("1500000", "5000000"), 70);
  assert.equal(creditUsagePercent("2000000", "20000000"), 90);
  assert.equal(creditUsagePercent("25000000", "20000000"), 0);
  assert.equal(creditUsagePercent("0", "20000000"), 100);
  assert.equal(creditUsagePercent("0", "0"), 0);
});
