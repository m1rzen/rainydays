import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { aggregate, batchExitCode, reserveAttempt, runBatch } from "../../scripts/coding-eval/aggregate.mjs";

test("eight parallel writers persist independent receipts, median and rescue counts", async t => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "coding-aggregate-"));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const out = path.join(tmp, "batch");
  const jobs = Array.from({ length: 8 }, (_, index) => ({ model: "M", scenario: "S01", attempt: index + 1 }));
  const statuses = ["pass", "partial", "pass", "fail", "harness-error", "startup-error", "pass", "pass"];
  const report = await runBatch(out, jobs, 8, async ({ attempt }) => {
    await new Promise(resolve => setTimeout(resolve, 9 - attempt));
    return { status: statuses[attempt - 1], rescue: attempt === 7,
      transcript: { acceptanceEvents: attempt <= 4 ? [{ pass: false, atMs: 1 }, { pass: true, atMs: attempt * 10 }] : [] } };
  });
  const files = jobs.map(job => path.join(out, "runs", "M", "S01", "attempt-" + job.attempt, "result.json"));
  const persisted = JSON.parse(await fs.readFile(path.join(out, "summary.json")));
  assert.deepEqual(persisted, JSON.parse(JSON.stringify(await aggregate(files))));
  assert.equal(report.exitCode, 2);
  assert.deepEqual(report.models.M.scenarios.S01, { attempts: 8, pass: 4, unrescuedPass: 3, partial: 1, harnessErrors: 2, skipped: 0, medianFirstUsableMs: 25 });
  assert.deepEqual(report.totals, { attempts: 8, unrescuedPass: 3 });
  const unchanged = await fs.readFile(files[0], "utf8");
  await assert.rejects(reserveAttempt(out, "M", "S01", 1), { code: "EEXIST" });
  await assert.rejects(runBatch(out, jobs, 8, () => assert.fail("must not start")), { code: "EEXIST" });
  assert.equal(await fs.readFile(files[0], "utf8"), unchanged);
});
test("batch codes prioritize infrastructure and never count partial or skipped as pass", () => {
  for (const [statuses, expected] of [[["pass"], 0], [["partial"], 1], [["fail"], 1], [["skipped"], 1],
    [["partial", "startup-error"], 2], [["harness-error", "fail"], 2], [[], 2]]) {
    assert.equal(batchExitCode(statuses.map(status => ({ status }))), expected);
  }
});

test("20 of 24 is evaluated independently for each complete repository suite", async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "coding-exit-line-"));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const jobs = ["A", "B"].flatMap(model => Array.from({ length: model === "A" ? 24 : 20 }, (_, index) => ({
    model, suite: "repository", scenario: "S" + String(1 + Math.floor(index / 2)).padStart(2, "0"), attempt: index % 2 + 1,
  })));
  const summary = await runBatch(path.join(temp, "batch"), jobs, 8, async job => ({
    status: "pass", rescue: job.model === "A" && ["S11", "S12"].includes(job.scenario),
  }));
  assert.equal(summary.models.A.unrescuedPass, 20);
  assert.deepEqual(summary.models.A.exitLine, { expectedAttempts: 24, requiredUnrescued: 20, complete: true, met: true });
  assert.equal(summary.models.B.exitLine.met, null);
});
test("plan precedes work and missing attempts remain in denominator", async t => {
  const { summarize } = await import("../../scripts/coding-eval/aggregate.mjs");
  const out = await fs.mkdtemp(path.join(os.tmpdir(), "coding-plan-"));
  t.after(() => fs.rm(out, { recursive: true, force: true }));
  const batch = path.join(out, "batch"), job = { model: "m", scenario: "S01", attempt: 1 };
  await runBatch(batch, [job, { ...job, attempt: 2 }], 2, async () => {
    const plan = JSON.parse(await fs.readFile(path.join(batch, "plan.json")));
    assert.equal(plan.jobs.length, 2);
    return { status: "pass", rescue: false };
  });
  const run = path.join(batch, "runs", "m", "S01");
  await fs.rm(path.join(run, "attempt-1", "result.json"));
  await fs.rm(path.join(run, "attempt-2"), { recursive: true });
  const summary = await summarize(batch);
  assert.equal(summary.exitCode, 2);
  assert.equal(summary.totals.attempts, 2);
  assert.equal(summary.missing.length, 2);
  const fromPaths = await aggregate([path.join(run, "attempt-1", "result.json")]);
  assert.equal(fromPaths.missing.length, 2);
  assert.equal(fromPaths.exitCode, 2);
  assert.equal(summary.models.m.scenarios.S01.harnessErrors, 2);
});
test("colliding paths reject the whole batch before any worker starts", async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "coding-collision-"));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const job = { model: "Case", scenario: "S01", attempt: 1 };
  let started = 0;
  const alias = process.platform === "win32" ? "case" : "Case";
  await assert.rejects(runBatch(path.join(temp, "batch"), [job, { ...job, model: alias }], 1, () => {
    started++; return { status: "pass", rescue: false };
  }));
  assert.equal(started, 0);
});

test("a receipt write failure still publishes the reconciled summary", async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "coding-receipt-"));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const batch = path.join(temp, "batch"), job = { model: "m", scenario: "S01", attempt: 1 };
  const jobs = [job, { ...job, attempt: 2 }];
  const summary = await runBatch(batch, jobs, 1, async (slot, dir) => {
    if (slot.attempt === 1) await fs.writeFile(path.join(dir, "result.json.tmp"), "interrupted write");
    return { status: "pass", rescue: false };
  });
  assert.equal(summary.exitCode, 2);
  assert.deepEqual(summary.missing.map(slot => slot.attempt), [1]);
  assert.equal(summary.totals.unrescuedPass, 1);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(batch, "summary.json"))), JSON.parse(JSON.stringify(summary)));
});
