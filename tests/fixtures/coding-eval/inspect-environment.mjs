// Launched with synthetic host credentials by the offline integration test.
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { runBatch } from "../../../scripts/coding-eval/aggregate.mjs";
import { runAcceptance } from "../../../scripts/coding-eval/acceptance.mjs";
import { git } from "../../../scripts/coding-eval/repo.mjs";
import { spawnService } from "../../../scripts/coding-eval/server.mjs";

const names = ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GITHUB_TOKEN", "AWS_SECRET_ACCESS_KEY"];
const diagnostic = "console.log(JSON.stringify(" + JSON.stringify(names) + ".map(key => process.env[key] ?? null)))";
const launch = childProcess.spawnSync;
let gitEnv;
childProcess.spawnSync = (exe, args, options) => {
  if (exe === "git") gitEnv = names.map(name => options.env[name] ?? null);
  return launch(exe, args, options);
};
syncBuiltinESMExports();

const jobs = [{ model: "offline", scenario: "env", attempt: 1 }];
const summary = await runBatch(path.resolve("batch"), jobs, 1, async (_job, dir) => {
  const gitMissing = [];
  for (const name of names) {
    try { git(dir, ["--config-env=eval.check=" + name, "config", "--get", "eval.check"]); }
    catch (error) {
      if (!error.message.includes("missing environment variable '" + name + "'")) throw error;
      gitMissing.push(name);
    }
  }
  const [receipt] = runAcceptance(dir, { acceptance: [{ id: "env", command: process.execPath, args: ["-e", diagnostic] }] });
  // Substitute only the server payload and stdio. Observe the real launcher's environment at the OS boundary.
  const launchAsync = childProcess.spawn;
  const log = fs.openSync(path.join(dir, "server.log"), "w");
  childProcess.spawn = (exe, _args, options) => launchAsync(exe,
    ["-e", diagnostic + '; console.log(process.env.LLM_API_KEY === "injected")'],
    { ...options, stdio: ["ignore", log, log] });
  syncBuiltinESMExports();
  try {
    const service = spawnService({ port: 1, token: "local", userData: dir, item: { project: dir },
      runDir: dir, apiKey: "injected", baseURL: "offline", model: "offline" });
    const status = await new Promise((resolve, reject) => { service.once("error", reject); service.once("exit", resolve); });
    if (status !== 0) throw new Error("Environment probe exited " + status);
  } finally {
    fs.closeSync(log);
    childProcess.spawn = launchAsync;
    syncBuiltinESMExports();
  }
  return { status: "pass", rescue: false, gitEnv, gitMissing, receipt };
});
process.exitCode = summary.exitCode;
