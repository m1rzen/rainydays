import { capture } from "./capture.mjs";
import fs from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { loaderSnapshot, snapshotRepo, sourceDigest } from "./repo.mjs";
import { fileURLToPath } from "node:url";
import os from "node:os";
import path from "node:path";
import { projectEnv } from "./env.mjs";

export function pythonCommand() {
  for (const command of ["python", "python3"]) {
    const result = capture(command, ["-I", "--version"], { env: projectEnv(process.env) });
    if (result.error && result.error.code !== "ENOENT") throw result.error;
    if (result.status === 0 && /Python 3\./u.test(result.stdout + result.stderr)) return command;
  }
  return null;
}

export function runAcceptance(dir, scenario, baselineHarness) {
  if (baselineHarness && !isDeepStrictEqual(baselineHarness, loaderSnapshot(dir))) return [];
  return scenario.acceptance.map(check => {
    let temporary;
    try {
      let args = check.args;
      if (check.external) {
        temporary = fs.mkdtempSync(path.join(os.tmpdir(), "rainydays-acceptance-"));
        const script = path.join(temporary, path.basename(check.external));
        fs.copyFileSync(new URL("./checks/" + check.external, import.meta.url), script);
        args = [script, dir, ...args];
      }
      const command = check.command === "python" ? pythonCommand() : check.command;
      if (!command) throw new Error("Python 3 unavailable");
      if (check.command === "python") {
        const runner = fileURLToPath(new URL("./checks/python-runner.py", import.meta.url));
        if (check.testDirectory !== undefined) args = ["-I", "-B", runner, dir, "unittest", check.testDirectory];
        else if (check.pythonScript) args = ["-I", "-B", runner, dir, "script", check.pythonScript];
        else args = ["-I", "-B", ...args];
      }
      const cwd = path.resolve(dir, check.cwd ?? ".");
      const result = capture(command, args, {
        cwd, env: projectEnv(process.env),
        timeout: check.timeoutMs ?? 15000, maxOutputBytes: 1024 * 1024,
      });
      if (result.error && !["ETIMEDOUT", "ENOBUFS"].includes(result.error.code)) throw result.error;
      const output = (result.stdout ?? "") + (result.stderr ?? "");
      const matched = !check.mustMatch || new RegExp(check.mustMatch).test(output);
      return { id: check.id, command, args, cwd, exitCode: result.error ? null : result.status, matched, errorCode: result.error?.code,
        timedOut: result.error?.code === "ETIMEDOUT", output: output.slice(-1200) };
    } finally {
      if (temporary) fs.rmSync(temporary, { recursive: true, force: true });
    }
  });
}

export async function assessWorkspace(dir, scenario, snapshot = snapshotRepo, baselineHarness, modelDigest) {
  const beforeDigest = sourceDigest(dir);
  const acceptance = runAcceptance(dir, scenario, baselineHarness);
  const after = await snapshot(dir, scenario);
  const afterDigest = sourceDigest(dir);
  return { ...after, acceptance, modelDigest, beforeDigest, afterDigest, acceptanceMutatedSource: beforeDigest !== afterDigest,
    modelVersionChanged: modelDigest !== undefined && modelDigest !== beforeDigest };
}
