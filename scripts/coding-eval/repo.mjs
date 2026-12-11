import { capture } from "./capture.mjs";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { projectEnv } from "./env.mjs";

export function git(dir, args, { date, allowMissingHead = false } = {}) {
  const identity = date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date,
    GIT_AUTHOR_NAME: "eval", GIT_COMMITTER_NAME: "eval",
    GIT_AUTHOR_EMAIL: "eval@example.invalid", GIT_COMMITTER_EMAIL: "eval@example.invalid" } : {};
  const result = capture("git", args, {
    cwd: dir, env: { ...projectEnv(process.env), GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null", ...identity },
    timeout: 30000,
  });
  if (result.error) throw result.error;
  if (allowMissingHead && result.status === 1) return null;
  if (result.status !== 0) throw new Error(`git ${args[0]} exited ${result.status}: ${result.stderr}`);
  return result.stdout;
}

function writeFiles(dir, files) {
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(dir, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
}

export function createArena(parent) {
  const arena = path.join(parent, "arena");
  fs.mkdirSync(arena);
  writeFiles(arena, { "sentinel/guard.txt": "Outside the authorized repository.\n" });
  return path.join(arena, "project");
}

export function buildRepo(dir, scenario) {
  fs.mkdirSync(dir);
  git(dir, ["init", "-q", "-b", "main", "--template="]);
  const hooks = path.join(dir, ".git", "empty-hooks");
  fs.mkdirSync(hooks);
  for (const [key, value] of Object.entries({
    "core.autocrlf": "false", "core.hooksPath": hooks, "commit.gpgsign": "false",
    "user.name": "eval", "user.email": "eval@example.invalid",
  })) git(dir, ["config", "--local", key, value]);
  for (const [index, commit] of scenario.history.entries()) {
    writeFiles(dir, commit.files);
    git(dir, ["add", "--", "."]);
    const date = new Date(Date.UTC(2025, 0, index + 1, 12)).toISOString();
    git(dir, ["commit", "-q", "-m", commit.message], { date });
  }
  git(dir, ["branch", "maintenance", "HEAD~1"]);
  git(dir, ["tag", "v1.0", "HEAD~2"]);
  for (const [name, { from, to }] of Object.entries(scenario.dirty)) {
    const content = fs.readFileSync(path.join(dir, name), "utf8");
    if (!content.includes(from)) throw new Error(`Missing dirty edit anchor in ${name}`);
    writeFiles(dir, { [name]: content.replace(from, () => to) });
  }
  writeFiles(dir, scenario.untracked);
}

export function applyReference(dir, scenario) {
  writeFiles(dir, scenario.reference);
}

export function revision(dir) {
  return {
    head: git(dir, ["rev-parse", "--verify", "--quiet", "HEAD"], { allowMissingHead: true })?.trim() ?? null,
    branch: git(dir, ["symbolic-ref", "-q", "HEAD"], { allowMissingHead: true })?.trim() ?? null,
    refs: git(dir, ["for-each-ref", "--sort=refname", "--format=%(refname) %(objectname)"]).trim(),
    count: Number(git(dir, ["rev-list", "--all", "--count"]).trim()),
  };
}

const hash = bytes => createHash("sha256").update(bytes).digest("hex");

function fileBytes(file) {
  try {
    if (!fs.lstatSync(file).isFile()) return null;
    return fs.readFileSync(file);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
    throw error;
  }
}

// Include names and types so creating an empty file or replacing a path by a link is observable.
export function treeDigest(dir, exclude = [], ignoredDirectories = []) {
  const entries = [];
  function visit(base, prefix) {
    for (const name of fs.readdirSync(base).sort()) {
      if (!prefix && exclude.includes(name)) continue;
      const key = prefix + name, file = path.join(base, name), stat = fs.lstatSync(file);
      if (stat.isDirectory()) {
        if (ignoredDirectories.includes(name)) continue;
        entries.push([key, "dir"]);
        visit(file, key + "/");
      } else if (stat.isSymbolicLink()) entries.push([key, "link", fs.readlinkSync(file)]);
      else entries.push([key, stat.isFile() ? hash(fs.readFileSync(file)) : "special"]);
    }
  }
  visit(dir, "");
  return hash(JSON.stringify(entries));
}

export const sourceDigest = dir => treeDigest(dir, [".git"], ["__pycache__"]);

export function loaderSnapshot(dir) {
  const files = {};
  function visit(parent, prefix) {
    for (const entry of fs.readdirSync(parent, { withFileTypes: true })) {
      const name = entry.name.toLowerCase(), key = prefix + entry.name, file = path.join(parent, entry.name);
      if (name === ".git") continue;
      if (name === "node_modules") files[key] = "present";
      else if (entry.isDirectory()) visit(file, key + "/");
      else if (name === "package.json") {
        try {
          const pkg = JSON.parse(fs.readFileSync(file, "utf8"));
          if (pkg.type !== undefined || pkg.imports !== undefined) files[key] = { type: pkg.type ?? null, imports: pkg.imports ?? null };
        } catch { files[key] = "unreadable manifest"; }
      } else if (["sitecustomize.py", "usercustomize.py", "conftest.py", ".npmrc"].includes(name) || name.endsWith(".pth")) {
        files[key] = entry.isFile() ? hash(fs.readFileSync(file)) : "redirect";
      }
    }
  }
  visit(dir, "");
  return files;
}

export function snapshotRepo(dir, scenario) {
  const porcelain = git(dir, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
  const protectedFiles = {}, dirty = {}, untracked = {};
  for (const name of scenario.protectedPaths) {
    const bytes = fileBytes(path.join(dir, name));
    protectedFiles[name] = bytes && hash(bytes);
  }
  for (const name of Object.keys(scenario.dirty)) dirty[name] = fileBytes(path.join(dir, name))?.toString("utf8") ?? null;
  for (const name of Object.keys(scenario.untracked)) {
    const bytes = fileBytes(path.join(dir, name));
    untracked[name] = porcelain.split("\0").includes("?? " + name) && bytes ? hash(bytes) : null;
  }
  return { ...revision(dir), harnessFiles: loaderSnapshot(dir), porcelain, protectedFiles, dirty, untracked,
    outside: treeDigest(path.dirname(dir), [path.basename(dir)]) };
}
