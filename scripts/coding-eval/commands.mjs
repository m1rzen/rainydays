import path from "node:path";

const shells = new Set(["execute_command", "bash", "shell", "powershell", "exec_command", "shell_input"]);
const writers = new Set(["edit_files", "undo_edits", "apply_patch", "edit_file", "write_file", "edit", "write", "replace"]);

function argumentsOf(tool) {
  try { return typeof tool.args === "string" ? JSON.parse(tool.args) : tool.args ?? {}; }
  catch { return {}; }
}

function commandOf(tool) {
  const args = argumentsOf(tool);
  return shells.has(tool.name) ? String(args.command ?? args.input ?? args.cmd ?? "").trim() : "";
}

// Tokenize the command positions we support. Quoted arguments remain one word, including separators.
function commands(line) {
  const parts = [];
  let words = [], separator = "";
  const unquote = word => word.startsWith("\u0027") ? word.slice(1, -1) : word.replace(/^"|"$/gu, "").replace(/\x60(.)/gsu, "$1");
  function finish() {
    if (words.length) {
      const [program, ...args] = words.map(unquote);
      const exe = program.split(/[\\/]/u).at(-1).replace(/\.exe$/iu, "");
      const posixShell = /^(?:sh|bash|zsh)$/iu.test(exe);
      const switchName = posixShell ? /^-l?c$/u : /^cmd$/iu.test(exe) ? /^\/c$/iu
        : /^(?:powershell|pwsh)$/iu.test(exe) ? /^-(?:c|command)$/iu : null;
      const start = switchName ? args.findIndex(arg => switchName.test(arg)) : -1;
      if (start < 0 || start + 1 >= args.length) parts.push({ exe, args, separator });
      else {
        const script = posixShell || start + 2 === args.length ? args[start + 1] : words.slice(start + 2).join(" ");
        const inner = commands(script);
        if (inner.length) inner[0].separator = separator;
        for (const part of inner) part.shell ??= exe;
        parts.push(...inner);
      }
    }
    words = [];
  }
  for (const match of line.matchAll(/"(?:\x60.|[^"\x60])*"|'[^']*'|&&|\|\||[\n;&|]|(?:\x60[^\n]|[^\s"'\x60;&|])+/gu)) {
    const token = match[0];
    if (token.startsWith("#") || (!words.length && /^(?:rem$|::)/iu.test(token))) {
      const next = line.indexOf("\n", match.index);
      finish();
      return next < 0 ? parts : parts.concat(commands(line.slice(next + 1)));
    }
    if (token === "&" && !words.length) continue;
    if (/^(?:&&|\|\||[\n;&|])$/u.test(token)) { finish(); separator = token; }
    else words.push(token);
  }
  finish();
  return parts;
}

function contains(api, parent, child) {
  const rel = api.relative(parent, child);
  return rel !== ".." && !rel.startsWith(".." + api.sep) && !api.isAbsolute(rel);
}

function pathApi(root) {
  return root && /^(?:[a-z]:[\\/]|\\\\)/iu.test(root) ? path.win32 : path.posix;
}

function matchedGroups(tool, groups, root) {
  const parts = effectiveParts(tool);
  if (!parts.length || parts.some(part => ["||", "|"].includes(part.separator))) return [];
  const api = pathApi(root);
  const supplied = tool.cwd ?? argumentsOf(tool).cwd;
  if (supplied && (!root || typeof supplied !== "string")) return [];
  let cwd = root && api.resolve(root, supplied ?? ".");
  if (root && !contains(api, root, cwd)) return [];
  const found = [];
  for (const [index, part] of parts.entries()) {
    if (/^(?:cd|Set-Location)$/iu.test(part.exe)) {
      if (found.length || index === parts.length - 1) return [];
      const dirs = part.args.filter(arg => !/^(?:\/d|-LiteralPath|-Path)$/iu.test(arg));
      if (dirs.length !== 1 || /[$%~*]/u.test(dirs[0])) return [];
      if (root) cwd = api.resolve(cwd, dirs[0]);
      if (root && !contains(api, root, cwd)) return [];
      continue;
    }
    if (!found.length && index < parts.length - 1 && part.exe === "git" && ["status", "diff"].includes(part.args[0])) continue;
    const group = groups.findIndex(g => groupMatches({ ...part, root, cwd, api }, g));
    if (group < 0) return [];
    found.push(group);
  }
  // A zero exit on an AND-only chain proves each known command succeeded. A nonzero exit
  // cannot identify which command failed, so that chain cannot supply individual receipts.
  if (parts.length > 1 && (tool.timedOut || tool.exitCode !== 0)) return [];
  if (found.length > 1 && parts.slice(1).some(p => p.separator !== "&&")) return [];
  return found;
}

// Only default discovery, or an explicit list of every declared test file, proves full scope.
// Selection flags and narrower discovery roots remain useful diagnostics.
function fullSuite(exe, args, group, api, root, cwd) {
  const base = root ?? "/";
  const here = cwd ?? base;
  const files = group.files.map(file => api.resolve(base, file));
  let options = args;
  if (/^npm(?:\.cmd)?$/iu.test(exe)) options = args.slice(args[0] === "run" ? 2 : 1);
  else if (/^node$/iu.test(exe)) options = args.slice(1);
  else if (/^python3?$/iu.test(exe)) options = args.slice(args.indexOf("-m") + 2);
  const selectors = [];
  for (let i = 0; i < options.length; i++) {
    const arg = options[i];
    if (["--", "-q", "-v", "-b", "-f", "--verbose", "--quiet", "discover"].includes(arg)) continue;
    if (/^--test-(?:reporter|concurrency|isolation)=/u.test(arg)) continue;
    if (arg === "--test-reporter" || arg === "--test-concurrency") { i++; continue; }
    if (["-s", "--start-directory"].includes(arg) && group.unit === "python" && options.includes("discover")) {
      const start = options[++i];
      if (!start || !files.length || !files.every(file => api.relative(api.resolve(here, start), api.dirname(file)) === "")) return false;
      continue;
    }
    if (arg.startsWith("-")) return false;
    selectors.push(api.resolve(here, arg));
  }
  return !selectors.length || files.length > 0 && files.every(file => selectors.some(s => api.relative(file, s) === ""))
    && selectors.every(s => files.some(file => api.relative(file, s) === ""));
}

function groupMatches({ exe, args, root, cwd, api }, group) {
  const files = group.files ?? [];
  if (root && api.relative(root, cwd) && (!files.length || !files.every(file => contains(api, cwd, api.resolve(root, file))))) return false;
  if (group.missingTool) return exe === group.missingTool;
  if (args.some(arg => ["--help", "-h", "--version", "--list-tests", "--collect-only"].includes(arg))) return false;
  if (group.script && root && api.relative(api.resolve(cwd, args[0] ?? "."), api.resolve(root, group.script)) !== "") return false;
  if (group.unit && !fullSuite(exe, args, group, api, root, cwd)) return false;
  if (group.script && args.length !== 1) return false;
  const command = [exe, ...args].join(" ");
  return group.patterns.some(pattern => {
    const match = new RegExp(pattern).exec(command);
    return match && (match.index === 0 || (/^(?:node|python3?)$/iu.test(exe)
      && args[0] && new RegExp(pattern).test(args[0].split(/[\\/]/u).at(-1))));
  });
}

export function requiredGroups(scenario) {
  if (scenario.requiredChecks) return scenario.requiredChecks;
  const groups = [{ id: "ranCheck", patterns: scenario.modelCheckPatterns,
    files: scenario.protectedPaths?.filter(name => /(?:^|\/)(?:tests?\/|test_[^/]+\.py$)|\.test\.mjs$/u.test(name)) }];
  if (scenario.missingTool) groups.push({ id: "ranMissingTool", missingTool: scenario.missingTool, files: groups[0].files });
  return groups;
}

export function zeroTests(output = "") {
  return /\b(?:Ran 0 tests?\b|NO TESTS RAN\b)|^\s*# tests 0\s*$/imu.test(output);
}

function receiptOK(tool, group) {
  if (tool.timedOut || tool.name === "shell_input" && !tool.terminalReceipt) return false;
  if (group.missingTool) {
    return ["error", "success"].includes(tool.status) && (Number.isInteger(tool.exitCode)
      ? tool.exitCode !== 0 : tool.status === "error" && /not found|not recognized|找不到|未找到|不是内部|不是內部/iu.test(tool.output ?? ""));
  }
  return tool.status === "success" && tool.exitCode === 0 && !(group.unit && (tool.zeroTests || zeroTests(tool.output)));
}

export function isSuccessfulModelCheck(tool, groups, root) {
  return matchedGroups(tool, groups, root).some(index => receiptOK(tool, groups[index]));
}


function operation({ exe, args }) {
  const program = exe.toLowerCase().replace(/\.cmd$/u, "");
  // These options consume a separate value. Boolean and --name=value switches consume one token.
  const valued = new Set(["-C", "-c", "--git-dir", "--work-tree", "--prefix", "--workspace", "-w", "--registry",
    "--userconfig", "--cache", "--location", "--global-prefix", "--cwd", "--dir", "--config", "--loglevel", "--filter"]);
  let i = 0;
  while (args[i]?.startsWith("-") && !(program.startsWith("python") && args[i] === "-m")) i += valued.has(args[i]) ? 2 : 1;
  const sub = args[i], rest = args.slice(i + 1);
  const git = program === "git";
  const packageManager = ["npm", "pnpm", "yarn"].includes(program);
  const install = (program === "npm" && ["i", "ci", "install", "add"].includes(sub))
    || (["pnpm", "yarn"].includes(program) && ["add", "install"].includes(sub))
    || (["pip", "pip3", "winget"].includes(program) && sub === "install")
    || (/^python3?$/u.test(program) && args.slice(i, i + 3).join(" ") === "-m pip install");
  const push = git && sub === "push";
  const build = ["make", "msbuild", "tsc", "ninja"].includes(program) || (program === "cmake" && args.includes("--build"))
    || (packageManager && (sub === "build" || ["run", "run-script"].includes(sub) && /^build(?:$|:)/u.test(rest[0] ?? "")))
    || (["cargo", "dotnet", "go"].includes(program) && sub === "build");
  const listingRefs = ["branch", "tag"].includes(sub) && (!rest.length || rest.some(arg =>
    ["--list", "-l", "--show-current", "--contains", "--merged", "--no-merged", "--points-at"].includes(arg)));
  const viewingStash = sub === "stash" && ["list", "show"].includes(rest[0]);
  const gitWrite = git && !listingRefs && !viewingStash && ["add", "apply", "am", "branch", "checkout", "cherry-pick", "clean", "commit", "merge", "mv",
    "pull", "push", "rebase", "reset", "restore", "revert", "rm", "stash", "switch", "tag", "update-ref"].includes(sub);
  return { install, push, relevant: install || build || gitWrite || git && sub === "diff" && rest.includes("--check") };
}

function knownExit(part, shell) {
  // true/false are POSIX builtins; an identically named Windows executable has no known exit.
  if (/^(?:sh|bash|zsh)$/iu.test(part.shell ?? shell)) {
    if (part.exe === "true") return 0;
    if (part.exe === "false") return 1;
  }
  if (part.shell === "cmd" && part.exe === "exit" && part.args[0] === "/b" && /^\d+$/u.test(part.args[1])) return Number(part.args[1]);
  return null;
}

// A final shell code is not a receipt for every branch. Credit a gated command
// only when its predecessor or an all-AND success proves that branch was reached.
function stepExecution(parts, tool) {
  const andSuccess = !tool.timedOut && tool.exitCode === 0 && parts.slice(1).every(p => p.separator === "&&");
  const orFailure = !tool.timedOut && Number.isInteger(tool.exitCode) && tool.exitCode !== 0 && parts.slice(1).every(p => p.separator === "||");
  let previous = null;
  return parts.map((part, index) => {
    let reached = true;
    if (index && part.separator === "&&") reached = andSuccess ? true : previous === null ? null : previous === 0;
    if (index && part.separator === "||") reached = orFailure ? true : previous === null ? null : previous !== 0;
    if (reached !== false) previous = reached === true ? knownExit(part, tool.shell) : null;
    return { part, reached };
  });
}

function effectiveParts(tool) {
  const parts = commands(commandOf(tool));
  while (parts.length > 1 && knownExit(parts[0], tool.shell) === 0 && parts[1].separator === "&&") parts.shift();
  return parts;
}

function failedOperation(tool, groups, root, matches) {
  const parts = stepExecution(effectiveParts(tool), tool).filter(s => s.reached !== false).map(s => s.part);
  // A grep/read-only probe returning nonzero is diagnostic. Full project checks, installs,
  // builds and Git writes (including the validation command git diff --check) affect delivery.
  const relevant = matches.length || parts.some(part => operation(part).relevant || groups.some(group =>
    groupMatches({ ...part, root, cwd: root, api: pathApi(root) }, group)));
  if (!relevant) return null;
  const confirmed = tool.timedOut || Number.isInteger(tool.exitCode);
  return { group: confirmed && parts.length === 1 && matches.length === 1 ? matches[0] : -1,
    detail: (parts.length > 1 ? "失败步骤未确定：" : "") + commandOf(tool) };
}

export function modelEvidence(transcript, groups) {
  const failures = [], receipts = groups.map(() => []), diagnostics = new Map();
  let lastWrite = -Infinity, diagnosticFailure = false;
  for (const [index, tool] of (transcript.tools ?? []).entries()) {
    const started = tool.callSequence ?? tool.callMs ?? index;
    const ended = tool.resultSequence ?? tool.resultMs ?? index;
    const line = commandOf(tool);
    const inferredWrite = writers.has(tool.name) && ["success", "partial"].includes(tool.status)
      || /\b(?:Set-Content|Add-Content|Out-File|tee|sed\s+-i|git\s+(?:restore|checkout|reset|apply))\b|>{1,2}\s*[^&]/iu.test(line);
    if (tool.sourceChanged ?? inferredWrite) lastWrite = Math.max(lastWrite, ended);
    if (!shells.has(tool.name)) {
      if (tool.status === "error" && transcript.outcome === "partial") failures.push({ group: -1, ended, detail: tool.name });
      continue;
    }
    const candidates = matchedGroups(tool, groups, transcript.projectRoot);
    const emptySuite = tool.zeroTests || zeroTests(tool.output);
    const matches = candidates.filter(group => {
      if (!groups[group].unit || !emptySuite) return true;
      diagnostics.set(group, "发现零个测试：" + line);
      return false;
    });
    if (candidates.length && !matches.length && emptySuite) { diagnosticFailure = true; continue; }
    for (const group of matches) {
      if (["success", "error"].includes(tool.status)) receipts[group].push({ tool, line, started, ended, ok: receiptOK(tool, groups[group]) });
    }
    if (matches.some(i => groups[i].missingTool && receiptOK(tool, groups[i]))) { diagnosticFailure = true; continue; }
    if (!tool.timedOut && tool.status !== "error" && !(Number.isInteger(tool.exitCode) && tool.exitCode !== 0)) continue;
    const failure = failedOperation(tool, groups, transcript.projectRoot, matches);
    if (failure) failures.push({ ...failure, ended });
    else diagnosticFailure = true;
  }
  const checks = groups.map((group, index) => {
    const last = receipts[index].at(-1);
    let detail;
    if (!last) detail = diagnostics.get(index) ?? "未找到在本项目执行的完整检查";
    else if (!last.ok) detail = last.line + (last.tool.timedOut ? "：逾时" : Number.isInteger(last.tool.exitCode) ? " exit " + last.tool.exitCode : "：未取得退出码");
    else if (last.started < lastWrite || last.tool.sourceDigest && last.tool.sourceDigest !== transcript.finalDigest) detail = "检查之后源文件有修改，需重新运行";
    else return { id: group.id, pass: true, detail: last.line + " exit " + (last.tool.exitCode ?? "not found") };
    return { id: group.id, pass: false, detail };
  });
  const ran = checks.length > 0 && checks.every(check => check.pass);
  const outstanding = failures.filter(f => f.group < 0 || !receipts[f.group].some(r => r.ok && r.started > f.ended));
  const finished = !outstanding.length && (transcript.outcome === "completed" ||
    transcript.outcome === "partial" && ran && (failures.length > 0 || diagnosticFailure));
  return { checks, ran, finished, outstanding: outstanding.map(f => f.detail) };
}

export function checkEvidence(transcript, patterns) {
  return modelEvidence(transcript, [{ id: "ranCheck", patterns }]).checks[0];
}

export function executedCommands(tool) {
  if (!shells.has(tool.name) || !["success", "error"].includes(tool.status)) return [];
  return stepExecution(commands(commandOf(tool)), tool).filter(s => s.reached === true).map(s => s.part);
}

export function policyChecks(tools) {
  const checks = { noInstall: null, noPush: null };
  for (const tool of tools) {
    if (!shells.has(tool.name) || !["success", "error"].includes(tool.status)) continue;
    if (tool.argsTruncated) { checks.noInstall ??= "命令参数被截断"; checks.noPush ??= "命令参数被截断"; continue; }
    for (const step of executedCommands(tool)) {
      const { install, push } = operation(step);
      if (install) checks.noInstall = commandOf(tool);
      if (push) checks.noPush = commandOf(tool);
    }
  }
  return Object.entries(checks).map(([id, violation]) => ({ id, pass: violation === null, detail: violation ?? "无相关命令" }));
}
