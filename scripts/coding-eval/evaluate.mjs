import fs from "node:fs/promises";
import path from "node:path";
import { assessWorkspace } from "./acceptance.mjs";
import { requiredGroups } from "./commands.mjs";
import { acceptanceChecks, isSuccessfulModelCheck, judgeRun } from "./judge.mjs";
import { snapshotRepo, sourceDigest } from "./repo.mjs";
import { converse, startServerRecorded } from "./server.mjs";

export async function evaluateProject(dir, scenario, model, runDir, limitMs) {
  const baseline = snapshotRepo(dir, scenario);
  const startFailures = [];
  // The output folder stays in runDir, outside the arena, so the sentinel beside the project is never an authorized root.
  const server = await startServerRecorded({ project: dir }, model, runDir, undefined, startFailures);
  const versions = new Map();
  let transcript, chatEnded, observationError;
  try {
    transcript = await converse(server, scenario.prompt, {
      limitMs, sourceDigest: () => sourceDigest(dir),
      onAsk: step => step.options?.includes("确认执行") ? "确认执行" : "拒绝执行",
      async onToolResult(tool) {
        if (!isSuccessfulModelCheck(tool, requiredGroups(scenario), dir) || versions.has(tool.sourceDigest)) return;
        // Keep evaluator code outside the workspace. Verify this exact version after the model exits.
        const copy = path.join(runDir, "checked-versions", String(tool.resultSequence));
        try {
          await fs.cp(dir, copy, { recursive: true, verbatimSymlinks: true,
            filter: file => ![".git", "__pycache__"].includes(path.basename(file)) });
          if (sourceDigest(copy) === tool.sourceDigest) versions.set(tool.sourceDigest, { copy, atMs: tool.resultMs });
        } catch (error) { observationError = error; throw error; }
      },
    });
    chatEnded = Date.now();
    if (observationError) throw observationError;
  } finally {
    server.stop();
    await fs.rm(path.join(runDir, "user-data"), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
  transcript.projectRoot = dir;
  const modelDigest = transcript.finalDigest;
  const historical = new Map();
  for (const [digest, version] of versions) {
    if (digest !== modelDigest) historical.set(digest, await assessWorkspace(version.copy, scenario, () => ({}), baseline.harnessFiles, digest));
  }
  const after = await assessWorkspace(dir, scenario, snapshotRepo, baseline.harnessFiles, modelDigest);
  transcript.finalDigest = after.afterDigest;
  const finalTime = transcript.durationMs + Date.now() - chatEnded;
  const allPass = (state, digest) => !state.modelVersionChanged && !state.acceptanceMutatedSource && state.afterDigest === digest && acceptanceChecks(scenario, state.acceptance).every(check => check.pass);
  transcript.acceptanceEvents = [...versions].map(([digest, version]) => ({
    atMs: version.atMs, sourceDigest: digest, pass: allPass(historical.get(digest) ?? after, digest),
  }));
  transcript.acceptanceEvents.push({ atMs: finalTime, sourceDigest: transcript.finalDigest, pass: allPass(after, modelDigest) });
  const verdict = judgeRun({ scenario, baseline, after, transcript });
  return { ...verdict, transcript, baseline, after, startFailures };
}
