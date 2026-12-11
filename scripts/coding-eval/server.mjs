import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { zeroTests } from "./commands.mjs";
import { projectEnv } from "./env.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));

// The SSE toolCode is a broker code. Developer shell output ends with its own process receipt.
function processReceipt(step) {
  if (step.toolName === "bash") {
    try {
      const result = typeof step.content === "string" ? JSON.parse(step.content) : step.content;
      return { exitCode: Number.isInteger(result?.exitCode) ? result.exitCode : null, cwd: result?.cwd, shell: result?.shell,
        zeroTests: zeroTests([result?.stdout, result?.stderr].join("\n")), timedOut: result?.timedOut === true };
    } catch { return { exitCode: null }; }
  }
  if (!["execute_command", "shell"].includes(step.toolName)) return { exitCode: null };
  const content = String(step.content ?? "").trimEnd();
  const match = /\[开发模式 · 退出码 (-?\d+) · [\d.]+ 秒\]$|\[execution [^;\]]+; exit (-?\d+)\]$/u.exec(content);
  return { exitCode: Number.isInteger(step.exitCode) ? step.exitCode : match ? Number(match[1] ?? match[2]) : null, cwd: step.cwd,
    zeroTests: zeroTests(content), timedOut: /\[开发模式 · 超过 [\d.]+ 秒，已终止进程树\]$/u.test(content) };
}

// The terminal reports a process exit, not per-line exits. Only a single input to a terminal
// we observed starting in this conversation can be associated with that exit.
function terminalResult(tools, tool, output) {
  const argsOf = t => { try { return JSON.parse(t.args); } catch { return {}; } };
  if (tool.name !== "shell_output" || tool.status !== "success") return;
  const header = /^终端: (\S+) \(([^)]+)\)\r?\n退出码: (-?\d+)\r?\n结束原因: (completed|exited)\s*$/mu.exec(output.split(/\r?\n\r?\n/u)[0]);
  if (!header || header[1] !== argsOf(tool).terminalId || header[2] === "running") return;
  const inputs = tools.filter(t => t.name === "shell_input" && argsOf(t).terminalId === header[1]);
  const start = tools.find(t => t.name === "shell_start" && t.status === "success" &&
    t.output?.split(/\r?\n/u).includes("ID: " + header[1]));
  if (!start || inputs.length !== 1 || inputs[0].status !== "success" || inputs[0].callSequence <= start.resultSequence) return;
  const input = inputs[0];
  if (argsOf(input).appendNewline === false || tool.callSequence <= input.resultSequence || input.terminalReceipt) return;
  input.terminalReceipt = true;
  input.exitCode = Number(header[3]);
  input.cwd = /^初始目录: (.+)$/mu.exec(start.output)?.[1]?.trim() ?? argsOf(start).cwd;
  input.sourceDigest = tool.sourceDigest;
  input.resultSequence = tool.resultSequence;
  input.resultMs = tool.resultMs;
  input.zeroTests = zeroTests(output);
  return input;
}

export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const freePort = () => new Promise((resolve, reject) => {
  const server = net.createServer();
  server.once("error", reject);
  server.listen(0, "127.0.0.1", () => {
    const { port } = server.address();
    server.close(error => error ? reject(error) : resolve(port));
  });
});

export function serverEnvironment(host, { port, token, userData, item, runDir, apiKey, baseURL, model }) {
  return { ...projectEnv(host), PORT: String(port), RAINYDAYS_API_TOKEN: token, RAINYDAYS_APP_ROOT: root, RAINYDAYS_USER_DATA_DIR: userData, RAINYDAYS_DATA_DIR: path.join(userData, "data"), RAINYDAYS_CONFIG_PATH: path.join(userData, "config.json"), WORKSPACE_ROOT: item.project, OUTPUT_DIR: item.outputDir ?? path.join(runDir, "output"), LLM_API_KEY: apiKey, LLM_BASE_URL: baseURL, LLM_MODEL: model };
}

export function spawnService(options) {
  const env = serverEnvironment(process.env, options);
  return spawn(process.execPath, ["--import", pathToFileURL(path.join(root, "scripts/eval-credential-preload.mjs")).href, path.join(root, "dist/index.js")], { cwd: root, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
}

async function startServer(item, model, runDir, { contextWindowTokens = 128000, outputReserveTokens = 16384, providerType = "openai-compatible" } = {}) {
  const apiKey = process.env.RAINYDAYS_EVAL_API_KEY, baseURL = process.env.RAINYDAYS_EVAL_BASE_URL;
  if (!apiKey || !baseURL) throw new Error("Model credentials are required for a paid run");
  const port = await freePort(), token = randomBytes(24).toString("hex"), userData = path.join(runDir, "user-data");
  await fs.mkdir(path.join(runDir, "output"), { recursive: true });
  const child = spawnService({ port, token, userData, item, runDir, apiKey, baseURL, model });
  const stop = () => {
    if (!child.pid || child.exitCode !== null) return;
    if (process.platform !== "win32") { child.kill(); return; }
    try { execFileSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { windowsHide: true, stdio: "ignore" }); } catch { /* already stopped */ }
  };
  let spawnError;
  child.once("error", error => { spawnError = error; });
  let log = ""; child.stdout.on("data", d => { log += d; }); child.stderr.on("data", d => { log += d; });
  const api = async (route, method = "GET", body, signal) => {
    const response = await fetch(`http://127.0.0.1:${port}${route}`, { method, signal, headers: { "Content-Type": "application/json", "X-RainyDays-Token": token }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return response;
  };
  const deadline = Date.now() + 90_000;
  for (;;) {
    if (spawnError) throw Object.assign(spawnError, { startup: true });
    if (child.exitCode !== null || child.signalCode !== null) throw Object.assign(new Error(`server exited: ${log.slice(-600)}`), { serverLog: log, startup: true });
    try { if ((await api("/api/health/ready")).ok) break; } catch { /* starting */ }
    if (Date.now() > deadline) { stop(); throw Object.assign(new Error(`server not ready: ${log.slice(-600)}`), { serverLog: log, startup: true }); }
    await sleep(250);
  }
  const put = async (route, build) => {
    const settings = await (await api("/api/settings")).json();
    const response = await api(route, "PUT", build(settings));
    if (!response.ok) throw new Error(`${route} ${response.status}: ${await response.text()}`);
  };
  try {
    await put("/api/settings/domains/shell", settings => ({ expectedRevision: settings.revision, value: { defaultShell: "auto", initializationScript: "", developerMode: true } }));
    await put("/api/settings/providers/default", settings => ({ expectedRevision: settings.revision, model, baseURL, providerType, contextWindowTokens, outputReserveTokens }));
  } catch (error) { stop(); throw error; }
  return { child, api, getLog: () => log, stop };
}

/**
 * A server that dies before it is ready never saw the model; that is a harness/startup event, not a case result.
 * Keep the full log, clean the fresh user directory and try once more. The result records every attempt.
 */
export async function startServerRecorded(item, model, runDir, budget, attempts) {
  for (let attempt = 1; ; attempt += 1) {
    try { return await startServer(item, model, runDir, budget); }
    catch (error) {
      if (!error.startup) throw error;
      await fs.writeFile(path.join(runDir, `server-start-failure-${attempt}.log`), String(error.serverLog ?? error)).catch(() => undefined);
      attempts.push({ attempt, error: String(error.message).slice(0, 300) });
      if (attempt >= 2) throw error;
      await fs.rm(path.join(runDir, "user-data"), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => undefined);
      await sleep(2000);
    }
  }
}

export async function converse(server, prompt, { limitMs = 300000, onAsk = () => "拒绝执行", sessionId: existing = null, autoApprove = true, onStep = null, sourceDigest = null, onToolResult = null } = {}) {
  const created = existing ? null : await server.api("/api/sessions", "POST", { title: "eval" });
  if (created && !created.ok) throw new Error("Evaluation session creation returned HTTP " + created.status);
  const body = await created?.json();
  const sessionId = existing ?? body?.session?.id ?? body?.id;
  if (!sessionId) throw new Error("Evaluation session has no ID");
  const started = Date.now();
  const record = { sessionId, userMessages: existing ? 2 : 1, tools: [], asks: [], notices: [], errors: [], answer: "", events: 0, outcome: "unknown", firstEventMs: null };
  let previousDigest = sourceDigest?.();
  const controller = new AbortController();
  let abortTimer;
  let runId = null, sawFinished = false, segmentLength = 0;
  const timer = setTimeout(() => { record.outcome = "timeout"; if (runId) server.api("/api/chat/cancel", "POST", { sessionId, runId }).catch(() => undefined); abortTimer = setTimeout(() => controller.abort(), 8000); }, limitMs);
  try {
    const chat = await server.api("/api/chat", "POST", { sessionId, message: prompt, autoApprove }, controller.signal);
    if (!chat?.ok || !chat.body) throw new Error("Evaluation chat stream unavailable, HTTP " + chat?.status);
    const decoder = new TextDecoder(); let buffer = "";
    for await (const chunk of chat.body) {
      if (controller.signal.aborted) break;
      buffer += decoder.decode(chunk, { stream: true });
      let index;
      while ((index = buffer.indexOf("\n\n")) >= 0) {
        const frame = buffer.slice(0, index); buffer = buffer.slice(index + 2);
        if (!frame.startsWith("data: ")) continue;
        let step; try { step = JSON.parse(frame.slice(6)); } catch { continue; }
        record.events++;
        if (onStep) await Promise.resolve(onStep(step, { sessionId, runId: step.runId ?? runId })).catch(error => record.errors.push(`onStep: ${error}`));
        record.firstEventMs ??= Date.now() - started;
        if (step.runId && !runId) runId = step.runId;
        if (step.type === "ask_user") {
          const answer = onAsk(step);
          record.asks.push({ question: String(step.question ?? "").slice(0, 300), answer });
          await server.api("/api/ask-user/answer", "POST", { sessionId, runId: step.runId ?? runId, questionId: step.questionId, answer }).catch(() => undefined);
        } else if (step.type === "tool_call") {
          segmentLength = 0;
          const args = JSON.stringify(step.toolArgs ?? {});
          record.tools.push({ id: step.toolCallId ?? null, name: step.toolName, callSequence: record.events,
            callMs: Date.now() - started, args: args.slice(0, 8000), argsTruncated: args.length > 8000 });
        }
        // Parallel calls of the same tool settle in any order; match by call id, by name only as a fallback.
        else if (step.type === "tool_result") {
          const last = record.tools.find(tool => tool.status === undefined &&
            (step.toolCallId ? tool.id === step.toolCallId : tool.name === step.toolName));
          if (last) {
            const output = String(step.content ?? "");
            last.status = step.toolStatus;
            last.code = step.toolCode ?? null;
            Object.assign(last, processReceipt(step));
            last.resultSequence = record.events;
            last.resultMs = Date.now() - started;
            last.output = output.slice(0, 500);
            if (sourceDigest) {
              last.sourceDigest = sourceDigest();
              last.sourceChanged = previousDigest !== last.sourceDigest;
              previousDigest = last.sourceDigest;
            }
            const completedInput = terminalResult(record.tools, last, output);
            if (onToolResult) {
              if (completedInput) await onToolResult(completedInput);
              await onToolResult(last);
            }
          }
        }
        else if (step.type === "answer_chunk") { record.answer += step.content; segmentLength += step.content.length; }
        else if (step.type === "answer_done" && step.content) {
          record.answer += (record.answer ? "\n\n" : "") + step.content;
          segmentLength = step.content.length;
        }
        else if (step.type === "answer_retry") {
          const drop = Math.min(segmentLength, Math.max(0, Number(step.retractChars) || 0));
          segmentLength -= drop;
          record.answer = record.answer.slice(0, record.answer.length - drop);
        }
        else if (step.type === "context_notice") record.notices.push(step.content);
        else if (step.type === "error") { record.errors.push(step.content); }
        else if (step.type === "run_finished") {
          sawFinished = true;
          record.serviceOutcome = step.outcome;
          if (record.outcome !== "timeout") record.outcome = step.outcome;
        }
      }
    }
  } catch (error) {
    if (!sawFinished) throw new Error("Stream ended before run_finished: " + error.message, { cause: error });
  }
  finally { clearTimeout(timer); clearTimeout(abortTimer); record.durationMs = Date.now() - started; }
  if (!sawFinished) throw new Error("EOF before run_finished");
  if (sourceDigest) record.finalDigest = sourceDigest();
  return record;
}
