// Turn Eve's saved eval results into one scorecard. docs/testing.md ("Scorecard") defines the metrics.
import toolChecks from "../apps/web/evals/tool-checks.json" with { type: "json" };
import dimensionMap from "../apps/web/evals/dimensions.json" with { type: "json" };
import slack from "../apps/web/evals/slack/baseline.json" with { type: "json" };
import userCases from "../apps/web/evals/user-cases/baseline.json" with { type: "json" };
import everyday from "../apps/web/evals/everyday/baseline.json" with { type: "json" };
import workflows from "../apps/web/evals/workflows/baseline.json" with { type: "json" };
import core from "../apps/web/evals/core/baseline.json" with { type: "json" };
import { readCreditUsd } from "../packages/db/src/credits.ts";

const manifests = { slack, "user-cases": userCases, everyday, workflows, core };
export const suites = Object.keys(manifests);
const SCHEMA_VERSION = 1;
/** Completion counts most, because a completed case has also passed its tool and judge checks. */
const WEIGHTS = { completion: 0.5, tools: 0.25, judge: 0.25 };
/** The default price of one credit without markup, so that a deployment's settings do not change the result. */
const CREDIT_USD = Number(readCreditUsd({}));

/** Turn endings that the agent caused. Every other failure code is the provider's, Eve's or the harness's. */
const agentLimits = new Set(["TURN_STEP_LIMIT", "HARNESS_LOOP_LIMIT", "SESSION_USAGE_LIMIT_REACHED", "AGENT_LIMIT_REACHED"]);
const nativeToolCheck = /^(?:calledTool|notCalledTool|toolOrder|usedNoTools|maxToolCalls|calledSkill|calledAgent)\b/;

/** What a check says about the work. `run` holds the checks of the test setup, which say nothing about it. */
const DIMENSIONS = { accuracy: "Accuracy", deliverable: "Files", scope: "Scope", privacy: "Privacy", tools: "Tools", explanation: "Explanation", format: "Format" };
const CEILING = "used more model calls than the case allows";

const round = (value, digits) => value === null ? null : Number(value.toFixed(digits));
const sum = values => values.reduce((total, value) => total + value, 0);
const mean = values => values.length ? sum(values) / values.length : null;

export function caseIds(suite, live) {
  return manifests[suite].scenarios.filter(s => ["live", "prompt"].includes(s.lane ?? s.mode) === live).map(s => suite + "/" + s.id);
}

/** A listed name has a `*` where the eval inserts a value, such as a service. */
function matches(pattern, name) {
  return new RegExp("^" + pattern.split("*").map(part => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$", "s").test(name);
}

function isToolCheck(id, check) {
  const name = check.key ?? check.name;
  return nativeToolCheck.test(check.name) || [...toolChecks.shared, ...toolChecks.cases[id] ?? []].some(pattern => matches(pattern, name));
}

/** The case's own list comes first. A check that no list names has no dimension, and `caseRow` reports it. */
export function dimension(id, check) {
  if (nativeToolCheck.test(check.name)) return "tools";
  const name = check.key ?? check.name;
  for (const list of [dimensionMap.cases[id] ?? {}, dimensionMap.shared])
    for (const [key, patterns] of Object.entries(list)) if (patterns.some(pattern => matches(pattern, name))) return key;
  return null;
}

function records(logs) {
  return logs.filter(line => line.startsWith("{")).flatMap(line => {
    try { return [JSON.parse(line)]; }
    catch { return []; }
  });
}

/** `null` when a call did not report its cost. A cost that is not known is never counted as zero. */
function dollars(calls) {
  const costs = calls.map(call => call.usd === undefined || call.usd === null || call.usd === "" ? NaN : Number(call.usd));
  return costs.every(Number.isFinite) ? round(sum(costs), 10) : null;
}

/** The suites log one usage record per case. A judge that Eve calls itself reports its usage with its checks. */
function usage(logs, checks) {
  const record = logs.findLast(item => Array.isArray(item.requests) || Array.isArray(item.costs));
  const calls = record?.requests?.filter(call => call.live !== false) ?? record?.costs.map(usd => ({ usd, output: 1 })) ?? [];
  const batches = new Map(checks.filter(check => check.name.startsWith("judge.")).map(({ metadata }) =>
    [JSON.stringify(metadata?.response), { usd: metadata?.providerMetadata?.gateway?.cost }]));
  const judges = [...record?.judge ? [record.judge] : [], ...batches.values()];
  return { model: record?.model || null, calls, agentUsd: record ? dollars(calls) : null, judgeUsd: record || judges.length ? dollars(judges) : null };
}

function judgeScore(logs, checks) {
  const answers = Object.values(logs.findLast(item => item.assessments)?.assessments ?? {}).map(answer => answer.probability);
  // The suites that log their judge's answers record only pass or fail in the check.
  const scores = answers.length ? answers : checks.filter(check => check.name.startsWith("judge.")).map(check => check.score);
  return mean(scores.filter(Number.isFinite));
}

/** Only `passed` and `failed` say something about the agent. The reason never quotes an error, which can hold a provider's reply. */
function outcome(entry, detail, calls) {
  const { verdict, error = "", assertions } = entry;
  if (verdict === "passed") return ["passed", null];
  if (verdict === "skipped") return ["skipped", "skipped by the eval"];
  const failed = assertions.filter(check => check.passed === false && !check.errored).map(check => check.key ?? check.name);
  const code = detail.derived?.failureCode;
  if (failed.includes("inference ceiling") || [error, detail.error?.message].some(text => String(text).includes("call ceiling reached")))
    return ["failed", CEILING];
  if (assertions.some(check => check.errored)) return ["error", "a check or its judge could not run"];
  if (code && !agentLimits.has(code)) return ["error", "a turn ended with " + code];
  if (calls.length && calls.every(call => !call.output)) return ["error", "no reply from the model provider"];
  if (/aborted due to timeout|^Timed out/i.test(error)) return ["timeout", "stopped at its time limit"];
  if (failed.length) return ["failed", failed.join("; ")];
  // The suites' `until` helper gives up like this. Waka may have left out the step, or the provider may have been slow.
  if (error.startsWith("Missing evidence at ")) return ["timeout", "an expected step did not happen in time"];
  return error ? ["error", "the eval stopped with an error"] : ["failed", verdict];
}

/** `entry` is one item of Eve's `summary.json`, `detail` the `result` of the case's own file. */
export function caseRow(entry, detail) {
  const logs = records(detail.logs ?? []);
  const { model, calls, agentUsd, judgeUsd } = usage(logs, entry.assertions);
  const [status, reason] = outcome(entry, detail, calls);
  const tools = entry.assertions.filter(check => isToolCheck(entry.id, check));
  const [suite, id] = entry.id.split("/");
  const sorted = dimensionMap.cases[entry.id] ? Object.groupBy(entry.assertions.filter(check => !check.errored), check => dimension(entry.id, check) ?? "unsorted") : {};
  return {
    suite, case: id, status, reason, model,
    // A reply that was cut off is not a wrong one, so the dimensions count finished runs only.
    finished: graded({ status }) && reason !== CEILING,
    dimensions: Object.fromEntries(Object.keys(DIMENSIONS).filter(key => sorted[key]).map(key => [key, sorted[key].every(check => check.passed)])),
    ...sorted.unsorted && { unsorted: sorted.unsorted.map(check => check.key ?? check.name) },
    toolChecks: { passed: tools.filter(check => check.passed).length, total: tools.length },
    judgeScore: round(judgeScore(logs, entry.assertions), 4),
    credits: agentUsd === null ? null : round(agentUsd / CREDIT_USD, 2), agentUsd, judgeUsd,
    durationMs: Date.parse(entry.completedAt) - Date.parse(entry.startedAt),
  };
}

export function missingRow(id) {
  const [suite, name] = id.split("/");
  return { suite, case: name, status: "missing", reason: "no result was saved", model: null, finished: false, dimensions: {}, toolChecks: { passed: 0, total: 0 },
    judgeScore: null, credits: null, agentUsd: null, judgeUsd: null, durationMs: null };
}

const graded = row => row.status === "passed" || row.status === "failed";

export function aggregate(rows) {
  const counted = rows.filter(graded);
  const count = status => rows.filter(row => row.status === status).length;
  const completion = mean(counted.map(row => Number(row.status === "passed")));
  const tools = mean(counted.filter(row => row.toolChecks.total).map(row => Number(row.toolChecks.passed === row.toolChecks.total)));
  const judge = mean(counted.map(row => row.judgeScore).filter(score => score !== null));
  const parts = Object.entries({ completion, tools, judge }).filter(([, value]) => value !== null);
  const score = parts.length ? 100 * sum(parts.map(([key, value]) => WEIGHTS[key] * value)) / sum(parts.map(([key]) => WEIGHTS[key])) : null;
  const known = key => counted.map(row => row[key]).filter(value => value !== null);
  const spent = rows.flatMap(row => [row.agentUsd, row.judgeUsd]);
  return {
    score: round(score, 1), lowestScore: score === null ? null : round(score * counted.length / rows.length, 1),
    cases: rows.length, graded: counted.length, passed: count("passed"), failed: count("failed"),
    errored: count("error"), timedOut: count("timeout"), skipped: count("skipped"), missing: count("missing"),
    completionRate: round(completion, 4), toolAccuracy: round(tools, 4), judgeScore: round(judge, 4),
    creditsPerTask: round(mean(known("credits")), 2), secondsPerTask: round(mean(known("durationMs").map(ms => ms / 1000)), 1),
    spentUsd: round(sum(spent.filter(usd => usd !== null)), 6), casesWithUnknownCost: rows.filter(row => row.agentUsd === null || row.judgeUsd === null).length,
  };
}

/** `run` holds the commit, dates, mode and Eve version. */
export function scorecard(run, rows) {
  const chosen = suites.filter(suite => rows.some(row => row.suite === suite));
  const order = new Map(chosen.flatMap(suite => caseIds(suite, run.mode === "live")).map((id, index) => [id, index]));
  const cases = rows.toSorted((a, b) => order.get(a.suite + "/" + a.case) - order.get(b.suite + "/" + b.case));
  return {
    schemaVersion: SCHEMA_VERSION, ...run,
    models: [...new Set(cases.map(row => row.model).filter(Boolean))].sort(),
    scoring: { weights: WEIGHTS, creditUsd: CREDIT_USD },
    total: aggregate(cases),
    suites: chosen.map(suite => ({ suite, ...aggregate(cases.filter(row => row.suite === suite)) })),
    cases,
  };
}

/** The scores of several runs of one version, over the cases that every run graded. */
export function compareRuns(cards) {
  if (cards.length < 2) throw new Error("Give at least two scorecards");
  if (cards.some(card => card.schemaVersion !== SCHEMA_VERSION)) throw new Error("Expected scorecards with schemaVersion " + SCHEMA_VERSION);
  const names = card => card.cases.map(row => row.suite + "/" + row.case);
  const version = card => JSON.stringify([card.commit, card.mode, card.models, card.scoring, names(card)]);
  if (cards.some(card => !card.commit || version(card) !== version(cards[0])))
    throw new Error("The scorecards must have the same known commit, mode, models, scoring and cases");
  const everywhere = new Set(names(cards[0]).filter((_, index) => cards.every(card => graded(card.cases[index]))));
  const common = cards.map(card => card.cases.filter(row => everywhere.has(row.suite + "/" + row.case)));
  const line = (name, pick) => {
    const scores = common.map(rows => aggregate(rows.filter(pick)).score);
    if (scores.includes(null)) return { name, scores, lowest: null, highest: null, range: null };
    const lowest = Math.min(...scores), highest = Math.max(...scores);
    return { name, scores, lowest, highest, range: round(highest - lowest, 1) };
  };
  return {
    commit: cards[0].commit, dirty: cards.some(card => card.dirty), mode: cards[0].mode, models: cards[0].models,
    cases: cards[0].cases.length, gradedInEveryRun: everywhere.size,
    scores: [line("total", () => true), ...cards[0].suites.map(({ suite }) => line(suite, row => row.suite === suite))],
    changed: names(cards[0]).flatMap((id, index) => {
      const statuses = cards.map(card => card.cases[index].status);
      return new Set(statuses).size > 1 ? [{ case: id, statuses }] : [];
    }),
  };
}

/** The smallest value that at least this share of the values does not exceed (nearest rank). */
function quantile(values, share) {
  return values.length ? values.toSorted((a, b) => a - b)[Math.ceil(share * values.length) - 1] : null;
}

/** All runs of each model together, over the same cases of one version. `only` limits the comparison to those cases. */
export function compareModels(cards, only = []) {
  if (cards.some(card => card.schemaVersion !== SCHEMA_VERSION)) throw new Error("Expected scorecards with schemaVersion " + SCHEMA_VERSION);
  const name = row => row.suite + "/" + row.case;
  const picked = cards.map(card => ({ ...card, cases: only.length ? card.cases.filter(row => only.includes(name(row))) : card.cases }));
  const [first] = picked, ids = first.cases.map(name);
  const absent = only.filter(id => !ids.includes(id));
  if (absent.length) throw new Error("Not in the scorecards: " + absent.join(", "));
  const version = card => JSON.stringify([card.commit, card.mode, card.scoring, card.cases.map(name)]);
  if (picked.some(card => !card.commit || card.models.length !== 1 || version(card) !== version(first)))
    throw new Error("The scorecards must have one model each and the same known commit, mode, scoring and cases");
  const measure = rows => {
    const counted = rows.filter(graded), usd = counted.map(row => row.agentUsd).filter(value => value !== null);
    const time = share => { const ms = quantile(counted.map(row => row.durationMs), share); return ms === null ? null : round(ms / 1000, 1); };
    return { ...aggregate(rows), agentUsdPerCase: round(mean(usd), 6), medianSeconds: time(0.5), p95Seconds: time(0.95) };
  };
  const models = [...new Set(picked.flatMap(card => card.models))].map(model => {
    const runs = picked.filter(card => card.models[0] === model), rows = runs.flatMap(card => card.cases);
    const finished = rows.filter(row => row.finished && row.dimensions);
    return { model, runs: runs.length, total: measure(rows),
      unfinished: round(1 - finished.length / rows.length, 4),
      dimensions: Object.keys(DIMENSIONS).map(key => {
        const checked = finished.filter(row => row.dimensions[key] !== undefined);
        return { dimension: key, passed: checked.filter(row => row.dimensions[key]).length, runs: checked.length };
      }),
      tasks: Object.entries(dimensionMap.tasks).map(([task, list]) => {
        const same = rows.filter(row => graded(row) && list.includes(name(row)));
        return { task, passed: same.filter(row => row.status === "passed").length, runs: same.length };
      }),
      suites: first.suites.map(item => item.suite).filter(suite => rows.some(row => row.suite === suite))
        .map(suite => ({ suite, ...measure(rows.filter(row => row.suite === suite)) })),
      cases: ids.map(id => {
        const same = rows.filter(row => name(row) === id);
        return { case: id, passed: same.filter(row => row.status === "passed").length, graded: same.filter(graded).length, runs: same.length };
      }) };
  });
  // The share of all runs, so that a run without a grade shows up as a difference too.
  const spread = index => {
    const shares = models.map(item => item.cases[index].passed / item.cases[index].runs);
    return Math.max(...shares) - Math.min(...shares);
  };
  return {
    commit: first.commit, dirty: picked.some(card => card.dirty), mode: first.mode, cases: ids.length, models,
    // Scorecards saved before the dimensions existed have none. `--from` scores their Eve folders again.
    sorted: picked.every(card => card.cases.every(row => row.dimensions)),
    unsorted: [...new Set(picked.flatMap(card => card.cases.flatMap(row => (row.unsorted ?? []).map(check => name(row) + ": " + check))))],
    different: ids.map((id, index) => ({ case: id, spread: round(spread(index), 4), results: models.map(item => item.cases[index]) }))
      .filter(item => item.spread > 0).sort((a, b) => b.spread - a.spread),
  };
}

function table(rows) {
  const widths = rows[0].map((_, column) => Math.max(...rows.map(row => row[column].length)));
  return rows.map(row => row.map((cell, column) => column === row.length - 1 ? cell : cell.padEnd(widths[column])).join("  ").trimEnd()).join("\n");
}

const show = (value, format) => value === null ? "n/a" : format(value);
const percent = value => show(value, number => (100 * number).toFixed(1) + "%");
const seconds = value => show(value, number => number.toFixed(0) + "s");
const fixed = digits => value => show(value, number => number.toFixed(digits));
const heading = ({ commit, dirty, mode, models }) =>
  `Version  ${commit?.slice(0, 8) ?? "unknown"}${dirty ? " with uncommitted changes" : ""}\nMode     ${mode === "live" ? "live, " + (models.join(", ") || "model unknown") : "offline, scripted replies: the scores say nothing about a model"}`;

export function formatScorecard(card) {
  const { total } = card;
  const row = (name, item) => [name, fixed(1)(item.score), percent(item.completionRate), percent(item.toolAccuracy), fixed(2)(item.judgeScore),
    fixed(1)(item.creditsPerTask), seconds(item.secondsPerTask), item.graded + "/" + item.cases];
  const notes = [];
  if (total.graded < total.cases) notes.push(`INCOMPLETE: ${total.cases - total.graded} of ${total.cases} cases have no grade (${total.errored} errors, ${total.timedOut} timeouts, ${total.skipped} skipped, ${total.missing} missing). ` +
    `They are not in the metrics. With each of them as zero, the total is ${fixed(1)(total.lowestScore)}.`);
  if (card.models.length > 1) notes.push("The suites used different models, so the total mixes them.");
  if (card.mode === "live" && total.casesWithUnknownCost) notes.push(`Cases without a full cost record: ${total.casesWithUnknownCost}. The amount spent is a lower bound.`);
  return [
    "Setall eval scorecard", heading(card), "Date     " + card.startedAt,
    `\nTOTAL    ${fixed(1)(total.score)} / 100\nSpent    US$${total.spentUsd.toFixed(2)}, agent and judge`, ...notes.map(note => "\n" + note), "",
    table([["Suite", "Score", "Completed", "Tools", "Judge", "Credits/task", "Time/task", "Graded"],
      ...card.suites.map(item => row(item.suite, item)), row("total", total)]), "",
    table([["Case", "Result", "Tool checks", "Judge", "Credits", "Time", "Reason"], ...card.cases.map(item => [
      item.suite + "/" + item.case, item.status, item.toolChecks.total ? item.toolChecks.passed + "/" + item.toolChecks.total : "n/a",
      fixed(2)(item.judgeScore), fixed(1)(item.credits), seconds(item.durationMs === null ? null : item.durationMs / 1000), item.reason ?? ""])]),
  ].join("\n");
}

export function formatRange(result) {
  const runs = result.scores[0].scores.map((_, index) => "Run " + (index + 1));
  return [
    "Setall eval score range", heading(result), `Cases    ${result.gradedInEveryRun} of ${result.cases} graded in every run. Only these are compared.`, "",
    table([["Score", ...runs, "Lowest", "Highest", "Range"], ...result.scores.map(item =>
      [item.name, ...item.scores.map(fixed(1)), fixed(1)(item.lowest), fixed(1)(item.highest), fixed(1)(item.range)])]), "",
    result.changed.length ? table([["Changed between runs", ...runs], ...result.changed.map(item => [item.case, ...item.statuses])]) : "Every case had the same result in every run.",
  ].join("\n");
}

export function formatModels(result) {
  const names = result.models.map(item => item.model);
  const row = (suite, model, item) => [suite, model, percent(item.completionRate), fixed(1)(item.score), show(item.agentUsdPerCase, usd => "$" + usd.toFixed(4)),
    seconds(item.medianSeconds), seconds(item.p95Seconds), "$" + item.spentUsd.toFixed(2), item.graded + "/" + item.cases];
  const share = ({ passed, runs }) => runs ? Math.round(100 * passed / runs) + "% of " + runs : "n/a";
  const tasks = Object.keys(dimensionMap.tasks).map((task, index) => [task, ...result.models.map(item => share(item.tasks[index]))]).filter(([, ...cells]) => cells.some(cell => cell !== "n/a"));
  const parts = !result.sorted ? ["", "No table by dimension: a scorecard is older than the dimensions. Score its Eve folders again with --from."] : ["",
    table([["Dimension, finished runs", ...names], ...Object.values(DIMENSIONS).map((title, index) => [title, ...result.models.map(item => share(item.dimensions[index]))]),
      ["Not finished", ...result.models.map(item => percent(item.unfinished))]]),
    ...result.unsorted.length ? ["\nNot in dimensions.json, so not counted above: " + result.unsorted.join("; ")] : [], "",
    table([["Task, passed runs", ...names], ...tasks])];
  const gaps = result.models.filter(({ total }) => total.graded < total.cases || total.casesWithUnknownCost);
  return [
    "Setall model comparison", heading({ ...result, models: names }), `Cases    ${result.cases}. Runs: ${result.models.map(item => `${item.model} ${item.runs}`).join(", ")}`, "",
    table([["Suite", "Model", "Passed", "Score", "Agent/case", "Median", "p95", "Spent", "Graded"],
      ...result.models.map(item => row("total", item.model, item.total)),
      ...result.models[0].suites.flatMap(({ suite }, index) => result.models.map(item => row(suite, item.model, item.suites[index])))]),
    ...parts,
    ...gaps.map(({ model, total }) => `\n${model}: ${total.cases - total.graded} results have no grade (${total.errored} errors, ${total.timedOut} timeouts, ${total.skipped} skipped, ${total.missing} missing) ` +
      `and ${total.casesWithUnknownCost} have no full cost record. With every ungraded result as zero, the score is ${fixed(1)(total.lowestScore)}.`), "",
    result.different.length ? table([["Passed runs, where models differ", ...names], ...result.different.map(item => [item.case,
      ...item.results.map(({ passed, graded, runs }) => `${passed}/${runs}${graded < runs ? ` (${runs - graded} no grade)` : ""}`)])]) : names.length > 1 ? "Every case passed equally often with every model." : "Only one model, so there is nothing to compare.",
  ].join("\n");
}
