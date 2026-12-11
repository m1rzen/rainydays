import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

function segment(value) {
  if (!value || /^\.+$|[. ]$|^(?:CON|PRN|AUX|NUL|COM\d|LPT\d)(?:\.|$)/iu.test(value)) {
    throw new Error("Invalid result path component: " + value);
  }
  return encodeURIComponent(value);
}

function attemptPath(out, model, scenario, attempt) {
  if (!Number.isSafeInteger(attempt) || attempt < 1) throw new Error("Invalid attempt number");
  return path.join(out, "runs", segment(model), segment(scenario), "attempt-" + attempt);
}

export async function reserveAttempt(out, model, scenario, attempt) {
  const dir = attemptPath(out, model, scenario, attempt);
  await fs.mkdir(path.dirname(dir), { recursive: true });
  await fs.mkdir(dir);
  return dir;
}

async function atomicJson(file, data) {
  const temporary = file + ".tmp";
  await fs.writeFile(temporary, JSON.stringify(data, null, 2) + "\n", { flag: "wx" });
  await fs.rename(temporary, file);
}

export function batchExitCode(results) {
  if (!results.length || results.some(row => ["harness-error", "startup-error"].includes(row.status))) return 2;
  return results.every(row => row.status === "pass") ? 0 : 1;
}

function median(values) {
  if (!values.length) return null;
  values.sort((a, b) => a - b);
  const mid = Math.floor(values.length / 2);
  return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
}

export async function aggregate(resultFiles) {
  const batches = new Set(), rows = [];
  for (const file of resultFiles) {
    const runsDir = path.resolve(file, "../../../..");
    if (path.basename(runsDir) === "runs" && path.basename(file) === "result.json") {
      batches.add(path.dirname(runsDir));
    } else rows.push(JSON.parse(await fs.readFile(file, "utf8")));
  }
  for (const out of batches) rows.push(...await plannedResults(out));
  return summarizeRows(rows);
}

function summarizeRows(rows) {
  const models = Object.create(null);
  let unrescuedPass = 0;
  const times = new Map();
  for (const row of rows) {
    const model = models[row.model] ??= { scenarios: Object.create(null), unrescuedPass: 0, attempts: 0 };
    const group = model.scenarios[row.scenario] ??= {
      attempts: 0, pass: 0, unrescuedPass: 0, partial: 0, harnessErrors: 0, skipped: 0, medianFirstUsableMs: null,
    };
    group.attempts++;
    model.attempts++;
    if (row.status === "pass") {
      group.pass++;
      if (row.rescue === false) { group.unrescuedPass++; model.unrescuedPass++; unrescuedPass++; }
    } else if (row.status === "partial") group.partial++;
    else if (row.status === "skipped") group.skipped++;
    else if (["harness-error", "startup-error"].includes(row.status)) group.harnessErrors++;
    const first = (row.transcript?.acceptanceEvents ?? []).filter(event => event.pass && Number.isFinite(event.atMs)).map(event => event.atMs);
    if (first.length) {
      if (!times.has(group)) times.set(group, []);
      times.get(group).push(Math.min(...first));
    }
  }
  for (const [group, values] of times) group.medianFirstUsableMs = median(values);
  for (const [name, model] of Object.entries(models)) {
    const runs = rows.filter(row => row.model === name && row.suite === "repository");
    if (!runs.length) continue;
    const slots = new Set(runs.filter(row => /^S(?:0[1-9]|1[0-2])$/u.test(row.scenario) && [1, 2].includes(row.attempt))
      .map(row => row.scenario + "/" + row.attempt));
    const complete = slots.size === 24 && runs.length === 24 && !runs.some(row => row.missing);
    model.exitLine = { expectedAttempts: 24, requiredUnrescued: 20, complete,
      met: complete ? model.unrescuedPass >= 20 : null };
  }
  const missing = rows.filter(row => row.missing).map(({ model, scenario, attempt, error }) => ({ model, scenario, attempt, error }));
  return { models, missing, totals: { attempts: rows.length, unrescuedPass }, exitCode: batchExitCode(rows) };
}

async function plannedResults(out) {
  const { jobs } = JSON.parse(await fs.readFile(path.join(out, "plan.json"), "utf8"));
  return Promise.all(jobs.map(async job => {
    try {
      const file = path.join(attemptPath(out, job.model, job.scenario, job.attempt), "result.json");
      const row = JSON.parse(await fs.readFile(file, "utf8"));
      if (["model", "scenario", "attempt", "suite"].some(key => row[key] !== job[key])) throw new Error("Receipt identity differs from plan");
      return row;
    } catch (error) {
      return { ...job, status: "harness-error", missing: true, error: error.code ?? error.message };
    }
  }));
}

export async function summarize(out) {
  const summary = summarizeRows(await plannedResults(out));
  await atomicJson(path.join(out, "summary.json"), summary);
  return summary;
}

export async function runBatch(out, jobs, concurrency, perform) {
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) throw new Error("Expected positive concurrency");
  await fs.mkdir(path.dirname(out), { recursive: true });
  await fs.mkdir(out); // Claim the entire batch before starting even one server.
  if (typeof jobs === "function") jobs = await jobs();
  if (!jobs.length) throw new Error("Empty batch");
  await atomicJson(path.join(out, "plan.json"), { jobs: jobs.map(({ model, scenario, attempt, suite }) => ({ model, scenario, attempt, suite })) });
  // mkdir is exclusive under the actual destination filesystem's case and alias rules.
  const directories = [];
  for (const job of jobs) directories.push(await reserveAttempt(out, job.model, job.scenario, job.attempt));
  let next = 0;
  async function worker() {
    while (next < jobs.length) {
      const index = next++;
      const job = jobs[index];
      const { model, scenario, attempt } = job;
      const dir = directories[index];
      let result;
      try { result = await perform(job, dir); }
      catch (error) {
        result = { status: error.startup ? "startup-error" : "harness-error", error: String(error.message ?? error), rescue: false };
      }
      try { await atomicJson(path.join(dir, "result.json"), { ...result, suite: job.suite, model, scenario, attempt }); }
      catch (error) {
        console.error(model, scenario, attempt, "result write failed:", error.message);
        continue; // The planned slot stays missing; the other jobs still get a receipt.
      }
      console.log(model, scenario, attempt, result.status, result.error ?? "");
    }
  }
  const workers = await Promise.allSettled(Array.from({ length: Math.min(concurrency, jobs.length) }, worker));
  const failure = workers.find(worker => worker.status === "rejected");
  if (failure) throw failure.reason;
  return summarize(out);
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [flag, out] = process.argv.slice(2);
    if (flag !== "--out" || !out) throw new Error("Usage: aggregate.mjs --out <batch>");
    process.exitCode = (await summarize(path.resolve(out))).exitCode;
  } catch (error) { console.error(error.message); process.exitCode = 2; }
}
