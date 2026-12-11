import { spawn, spawnSync } from "node:child_process";
import { windowsJob } from "./windows-job.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const moduleFile = fileURLToPath(import.meta.url);

function terminateTree(child) {
  // Nested CLI supervisors can create their own process group. Include descendants of those groups too.
  const listing = spawnSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8", shell: false });
  const children = new Map();
  for (const line of (listing.stdout ?? "").trim().split(/\n/u)) {
    const [pid, parent] = line.trim().split(/\s+/u).map(Number);
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(pid);
  }
  const kill = pid => { try { process.kill(pid, "SIGKILL"); } catch (error) { if (error.code !== "ESRCH") throw error; } };
  const descendants = pid => { for (const sub of children.get(pid) ?? []) { descendants(sub); kill(sub); } };
  descendants(child.pid);
  kill(-child.pid);
}

// The synchronous caller owns the files. A live supervisor can kill the tree while
// the root PID still exists; doing this after spawnSync times out loses that parent.
function liveGroup(pid) {
  try { process.kill(-pid, 0); } catch (error) { if (error.code === "ESRCH") return false; throw error; }
  const list = spawnSync("ps", ["-A", "-o", "pgid=,stat="], { encoding: "utf8" });
  if (list.status !== 0) throw new Error("Cannot inspect surviving evaluation process group");
  return list.stdout.trim().split(/\n/u).some(line => {
    const [group, state] = line.trim().split(/\s+/u);
    return Number(group) === pid && !state.startsWith("Z");
  });
}

async function windowsPayload(dir) {
  const config = JSON.parse(fs.readFileSync(path.join(dir, "command.json"), "utf8"));
  const attachDeadline = Date.now() + 10000;
  while (!fs.existsSync(path.join(dir, "ready"))) {
    if (Date.now() >= attachDeadline) throw new Error("Windows capture job did not attach");
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  const open = (name, mode) => fs.openSync(path.join(dir, name), mode);
  const stdin = fs.existsSync(path.join(dir, "stdin")) ? open("stdin", "r") : "ignore";
  const stdio = [stdin, open("stdout", "a"), open("stderr", "a")];
  const env = Object.fromEntries(config.envKeys.filter(k => Object.hasOwn(process.env, k)).map(k => [k, process.env[k]]));
  try {
    const child = spawn(config.command, config.args, { stdio, env, windowsHide: true, shell: false });
    const status = await new Promise((resolve, reject) => { child.once("error", reject); child.once("exit", resolve); });
    fs.writeFileSync(path.join(dir, "payload.json"), JSON.stringify({ status }));
  } catch (error) {
    fs.writeFileSync(path.join(dir, "payload.json"), JSON.stringify({ errorCode: error.code, message: error.message }));
  } finally { for (const fd of stdio) if (typeof fd === "number") fs.closeSync(fd); }
}

async function supervise(dir) {
  const { command, args, timeout, maxOutputBytes } = JSON.parse(fs.readFileSync(path.join(dir, "command.json"), "utf8"));
  const child = spawn(command, args, { stdio: "inherit", shell: false, detached: process.platform !== "win32", windowsHide: true });
  let errorCode, message, status;
  function stop(code) {
    if (!child.pid || errorCode) return;
    errorCode = code;
    try { terminateTree(child); }
    catch (error) { message = error.message; errorCode = "ECLEANUP"; child.kill("SIGKILL"); }
  }
  const timer = setTimeout(() => stop("ETIMEDOUT"), timeout);
  const size = () => ["stdout", "stderr"].reduce((sum, name) => sum + fs.statSync(path.join(dir, name)).size, 0);
  const monitor = setInterval(() => { if (size() > maxOutputBytes) stop("ENOBUFS"); }, 20);
  try {
    status = await new Promise((resolve, reject) => { child.once("error", reject); child.once("exit", resolve); });
    while (errorCode !== "ECLEANUP" && liveGroup(child.pid)) await new Promise(resolve => setTimeout(resolve, 15));
    if (!errorCode && size() > maxOutputBytes) errorCode = "ENOBUFS";
  } catch (error) { errorCode = error.code ?? "ECLEANUP"; message = error.message; }
  finally { clearTimeout(timer); clearInterval(monitor); }
  fs.writeFileSync(path.join(dir, "receipt.json"), JSON.stringify({ status, errorCode, message }));
}

function tail(file, limit) {
  const size = fs.statSync(file).size;
  const length = Math.min(size, limit);
  const bytes = Buffer.alloc(length), fd = fs.openSync(file, "r");
  try { fs.readSync(fd, bytes, 0, length, size - length); } finally { fs.closeSync(fd); }
  return bytes.toString("utf8");
}

export function capture(command, args, { cwd, env, timeout, input, maxOutputBytes } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "repo-command-"));
  const descriptors = [];
  function open(name, mode) {
    const fd = fs.openSync(path.join(dir, name), mode);
    descriptors.push(fd);
    return fd;
  }
  try {
    let stdin = "ignore";
    if (input !== undefined) {
      fs.writeFileSync(path.join(dir, "stdin"), input);
      stdin = open("stdin", "r");
    }
    const options = { cwd, env, shell: false, windowsHide: true, stdio: [stdin, open("stdout", "w"), open("stderr", "w")] };
    let result;
    if (maxOutputBytes !== undefined) {
      if (!(Number.isSafeInteger(timeout) && timeout > 0 && Number.isSafeInteger(maxOutputBytes) && maxOutputBytes > 0)) throw new Error("Invalid command limits");
      fs.writeFileSync(path.join(dir, "command.json"), JSON.stringify({ command, args, timeout, maxOutputBytes, node: process.execPath, moduleFile, envKeys: Object.keys(env ?? process.env) }));
      const supervisor = process.platform === "win32"
        ? spawnSync(path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
          ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", windowsJob],
          { ...options, env: { ...(env ?? process.env), CODING_EVAL_CAPTURE_DIR: dir } })
        : spawnSync(process.execPath, [moduleFile, "--supervise", dir], options);
      if (supervisor.error) throw supervisor.error;
      if (supervisor.status !== 0) throw Error("Evaluation process supervisor exited " + supervisor.status + ": " + tail(path.join(dir, "stderr"), 1000));
      const receipt = JSON.parse(fs.readFileSync(path.join(dir, "receipt.json"), "utf8"));
      result = { status: receipt.status, error: receipt.errorCode ?
        Object.assign(new Error(receipt.errorCode + ": " + (receipt.message ?? command)), { code: receipt.errorCode }) : undefined };
    } else result = spawnSync(command, args, { ...options, timeout });
    const limit = maxOutputBytes ?? Infinity;
    const stderrLimit = Math.min(fs.statSync(path.join(dir, "stderr")).size, limit);
    return { status: result.status, error: result.error,
      stdout: tail(path.join(dir, "stdout"), limit - stderrLimit),
      stderr: tail(path.join(dir, "stderr"), stderrLimit) };
  } finally {
    for (const fd of descriptors) fs.closeSync(fd);
    fs.rmSync(dir, { force: true, recursive: true });
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv[2] === "--supervise") await supervise(process.argv[3]);
  if (process.argv[2] === "--payload") await windowsPayload(process.argv[3]);
}
