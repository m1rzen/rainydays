import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { runBatch } from "./aggregate.mjs";
import { buildRepo, createArena } from "./repo.mjs";
import { evaluateProject } from "./evaluate.mjs";
import { selfCheck } from "./self-check.mjs";

async function main() {
  const { values } = parseArgs({ options: {
    models: { type: "string" }, scenarios: { type: "string", default: "all" },
    attempts: { type: "string", default: "2" }, concurrency: { type: "string", default: "1" },
    out: { type: "string" }, "self-check": { type: "boolean" }, "confirm-paid-run": { type: "boolean" },
  } });
  const offline = Boolean(values["self-check"]);
  const catalog = fs.readdirSync(new URL("./scenarios/", import.meta.url))
    .filter(file => /^S\d\d\.mjs$/u.test(file)).sort().map(file => file.slice(0, 3));
  const ids = values.scenarios === "all" ? catalog : values.scenarios.split(",");
  const models = offline ? ["self-check"] : values.models?.split(",").map(model => model.trim()) ?? [];
  const attempts = offline ? 1 : Number(values.attempts), concurrency = Number(values.concurrency);
  if (!models.length || models.includes("") || !ids.every(id => catalog.includes(id)) ||
      new Set(models).size !== models.length || new Set(ids).size !== ids.length ||
      ![attempts, concurrency].every(n => Number.isSafeInteger(n) && n > 0)) {
    throw new Error("Expected distinct models/scenarios and positive integer attempts/concurrency");
  }
  const jobs = models.flatMap(model => ids.flatMap(scenario =>
    Array.from({ length: attempts }, (_, index) => ({ model, scenario, attempt: index + 1, suite: offline ? "self-check" : "repository" }))));
  if (!offline && !values["confirm-paid-run"]) {
    console.log(jobs.length + " tasks; estimated " + jobs.length + " model sessions (at least one request per session).");
    return 3;
  }
  if (!values.out) throw new Error("--out must name a new directory");
  const summary = await runBatch(path.resolve(values.out), jobs, concurrency, async (job, runDir) => {
    const { default: scenario } = await import("./scenarios/" + job.scenario + ".mjs");
    if (offline) return selfCheck(runDir, scenario);
    const repo = createArena(runDir);
    buildRepo(repo, scenario);
    return evaluateProject(repo, scenario, job.model, runDir);
  });
  console.log(JSON.stringify(summary.totals));
  return summary.exitCode;
}

try { process.exitCode = await main(); }
catch (error) { console.error(error.message); process.exitCode = 2; }
