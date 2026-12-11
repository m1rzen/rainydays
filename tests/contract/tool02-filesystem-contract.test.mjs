import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { makeTempDir, projectRoot, removeFixture } from "../helpers.mjs";

const fixture = await makeTempDir("mini-lux-tool02-");
process.env.RAINYDAYS_APP_ROOT = projectRoot;
process.env.RAINYDAYS_USER_DATA_DIR = fixture;
process.env.RAINYDAYS_DATA_DIR = path.join(fixture, "data");
await fs.mkdir(process.env.RAINYDAYS_DATA_DIR, { recursive: true });

const [lux, grepModule, parsers, resourceOwners, cancellation, { closeDb }] = await Promise.all([
  import("../../dist/tools/filesystem-lux.js"),
  import("../../dist/tools/filesystem-grep.js"),
  import("../../dist/tools/parsers.js"),
  import("../../dist/resource-owner.js"),
  import("../../dist/run-cancellation.js"),
  import("../../dist/db.js"),
]);
const owner = resourceOwners.issueResourceOwner({
  authorityId: "tool02-contract",
  authorityEpoch: 1,
  sessionId: "tool02-contract",
  principal: "test",
  rootIds: ["workspace", "output"],
});

function unexpected(name) {
  return () => { throw new Error(`unexpected gateway call: ${name}`); };
}

function gateway(overrides = {}) {
  return Object.freeze({
    rootIdForEnv: key => key === "OUTPUT_DIR" ? "output" : key === "DATA_ROOT" ? "workspace" : null,
    withInitialCwd: unexpected("withInitialCwd"), readFile: unexpected("readFile"),
    listDirectory: unexpected("listDirectory"), searchFile: unexpected("searchFile"),
    searchDirectory: unexpected("searchDirectory"), createFile: unexpected("createFile"),
    writeFile: unexpected("writeFile"), reserveFile: unexpected("reserveFile"),
    replaceFile: unexpected("replaceFile"), ...overrides,
  });
}

function invocation(pathGateway) {
  return Object.freeze({
    capabilityContext: Object.freeze({ sessionId: "tool02-contract" }),
    path: pathGateway,
    network: Object.freeze({ fetch: (...args) => globalThis.fetch(...args) }),
    signal: cancellation.NEVER_ABORT_SIGNAL,
    resourceOwner: owner,
  });
}

test.after(async () => {
  await resourceOwners.retireResourceOwner(owner);
  await closeDb();
  await removeFixture(fixture);
});

test("TOOL-02 built-in personas prefer canonical file tools while legacy names remain registry-only aliases", async () => {
  const names = ["architect", "debugger", "developer", "explorer", "general", "planner", "quick-fix", "rds-assistant", "reviewer", "sentinel", "writer"];
  const legacy = /^(?: {2}- )(?:list_directory|read_file|search_files|write_file|edit_file)$/mu;
  for (const name of names) {
    const source = await fs.readFile(path.join(projectRoot, "personas", `${name}.md`), "utf8");
    assert.doesNotMatch(source, legacy, `${name} still advertises a legacy file tool`);
    assert.match(source, /^ {2}- read$/mu, `${name} does not advertise canonical read`);
  }
});

test("TOOL-02 canonical definitions expose the complete frozen field contracts", () => {
  const fields = definition => Object.keys(definition.function.parameters.properties).sort();
  assert.deepEqual(fields(lux.readDef), ["byte_offset", "file_path", "limit", "max_bytes", "offset", "pages", "worker_id"]);
  assert.deepEqual(fields(lux.writeDef), ["content", "file_path", "worker_id"]);
  assert.deepEqual(fields(lux.editDef), ["file_path", "new_string", "old_string", "replace_all", "worker_id"]);
  assert.deepEqual(fields(lux.replaceDef), fields(lux.editDef));
  assert.deepEqual(fields(lux.globDef), ["head_limit", "max_depth", "path", "pattern", "timeout", "worker_id"]);
  assert.deepEqual(fields(grepModule.grepDef), ["-A", "-B", "-C", "-i", "-n", "context", "glob", "head_limit", "multiline", "offset", "output_mode", "path", "pattern", "regex_dialect", "timeout", "type", "worker_id"]);
  assert.deepEqual(lux.readDef.function.parameters.required, ["file_path"]);
  assert.deepEqual(lux.writeDef.function.parameters.required, ["file_path", "content"]);
  assert.deepEqual(lux.editDef.function.parameters.required, ["file_path", "old_string", "new_string"]);
});

test("D05 absolute glob and grep do not depend on an unavailable DATA_ROOT", async () => {
  const root = path.join(fixture, "本地 资料");
  const scope = gateway({
    rootIdForEnv: () => null,
    searchDirectory: async (input, options) => {
      assert.equal(input, root);
      assert.equal(options.defaultRootId, undefined);
      return [{ name: "说明.txt", type: "file" }];
    },
    searchFile: async (_input, options) => {
      assert.equal(options.defaultRootId, undefined);
      return { bytes: Buffer.from("本地资料42"), rootId: "workspace" };
    },
  });
  assert.match(await lux.globExec({ path: root, pattern: "*.txt" }, {}, invocation(scope)), /说明.txt/);
  assert.match(await grepModule.grepExec({ path: root, pattern: "42" }, {}, invocation(scope)), /说明.txt/);
  await assert.rejects(() => lux.globExec({ pattern: "*.txt" }, {}, invocation(scope)), /DATA_ROOT/);
  await assert.rejects(() => grepModule.grepExec({ pattern: "42" }, {}, invocation(scope)), /DATA_ROOT/);
});

test("TOOL-02 read paginates large UTF-8 text without its former 6000-character cut", async () => {
  const text = Array.from({ length: 120 }, (_, index) => `${index + 1}-${"x".repeat(90)}`).join("\n");
  const output = await lux.readExec({ file_path: "large.txt", offset: 51, limit: 40 }, {}, invocation(gateway({
    readFile: async (input, options) => {
      assert.equal(input, "large.txt");
      assert.deepEqual(options, { defaultRootId: "workspace", maxBytes: 32 * 1024 * 1024 });
      return { bytes: Buffer.from(text), rootId: "workspace", identity: {}, snapshot: {} };
    },
  })));
  assert.match(output, /51-xxxxxxxx/u);
  assert.match(output, /90-xxxxxxxx/u);
  assert(!output.includes("50-xxxxxxxx"));
  assert(!output.includes("91-xxxxxxxx"));
  assert.match(output, /下一页 offset=91/u);
  assert(output.length > 3_600);
});

test("TOOL-02 read validates image boundaries and reports authorized image metadata", async () => {
  const png = Buffer.alloc(24);
  Buffer.from("89504e470d0a1a0a", "hex").copy(png);
  const output = await lux.readExec({ file_path: "pixel.png" }, {}, invocation(gateway({
    readFile: async () => ({ bytes: png, rootId: "workspace", identity: {}, snapshot: {} }),
  })));
  assert.match(output, /\[Image: pixel\.png\]/u);
  assert.match(output, /MIME: image\/png/u);
  // 真实 PNG/JPEG 注册为会话观察（A08 本地图片入口），损坏图片保持文本回退。
  const realPng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  const realPngSha = createHash("sha256").update(realPng).digest("hex");
  const realJpeg = Buffer.from("/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==", "base64");
  const realJpegSha = createHash("sha256").update(realJpeg).digest("hex");
  const pngObserved = JSON.parse(await lux.readExec({ file_path: "real.png" }, {}, invocation(gateway({
    readFile: async () => ({ bytes: realPng, rootId: "workspace", identity: {}, snapshot: {} }),
  }))));
  assert.equal(pngObserved.mime, "image/png");
  assert.equal(pngObserved.width, 1);
  assert.equal(pngObserved.version, realPngSha);
  assert.equal(pngObserved.rainydaysObservation.sha256, realPngSha);
  const jpegObserved = JSON.parse(await lux.readExec({ file_path: "real.jpg" }, {}, invocation(gateway({
    readFile: async () => ({ bytes: realJpeg, rootId: "workspace", identity: {}, snapshot: {} }),
  }))));
  assert.equal(jpegObserved.mime, "image/jpeg");
  assert.equal(jpegObserved.rainydaysObservation.sha256, realJpegSha);
  await assert.rejects(
    () => lux.readExec({ file_path: "fake.png" }, {}, invocation(gateway({
      readFile: async () => ({ bytes: Buffer.from("not png"), rootId: "workspace", identity: {}, snapshot: {} }),
    }))),
    error => error?.code === "TOOL_ARGUMENTS_INVALID",
  );
  await assert.rejects(
    () => lux.readExec({ file_path: "pixel.png", pages: "1" }, {}, invocation(gateway())),
    error => error?.code === "TOOL_ARGUMENTS_INVALID",
  );
});

test("TOOL-02 PDF parser selects exact pages and rejects invalid ranges", async () => {
  const pdf = await fs.readFile(new URL("../fixtures/tool02-two-pages.pdf", import.meta.url));
  const parsed = await parsers.parseFileBuffer("two-pages.pdf", pdf, { pdfPages: [2] });
  assert.equal(parsed.success, true);
  assert.equal(parsed.pageCount, 2);
  assert.deepEqual(parsed.renderedPages, [2]);
  assert.match(parsed.text, /SECOND_PAGE/u);
  assert(!parsed.text.includes("FIRST_PAGE"));
  assert.deepEqual(lux.parsePdfPageRange("1-3, 5"), [1, 2, 3, 5]);
  assert.throws(() => lux.parsePdfPageRange("3-1"), error => error?.code === "TOOL_ARGUMENTS_INVALID");
  const outside = await parsers.parseFileBuffer("two-pages.pdf", pdf, { pdfPages: [3] });
  assert.equal(outside.success, false);
  assert.match(outside.error, /共 2 页/u);
});

test("TOOL-02 edit and replace share atomic unique/all semantics and reject binary input", async () => {
  const execute = async (executor, args, source) => {
    let transformed;
    const output = await executor(args, {}, invocation(gateway({
      replaceFile: async (input, transform, options) => {
        transformed = await transform(source);
        return { rootId: "output", identity: {}, bytesWritten: transformed.bytes?.length ?? 0, value: transformed.value, input, options };
      },
    })));
    return { output, transformed };
  };
  const ambiguous = await execute(lux.editExec, { file_path: "a.txt", old_string: "same", new_string: "new" }, Buffer.from("same same"));
  assert.equal(ambiguous.transformed.bytes, null);
  assert.match(ambiguous.output, /出现了 2 次/u);
  const all = await execute(lux.replaceExec, { file_path: "a.txt", old_string: "same", new_string: "new", replace_all: true }, Buffer.from("same same"));
  assert.equal(all.transformed.bytes.toString(), "new new");
  assert.match(all.output, /替换 2 处/u);
  await assert.rejects(
    () => execute(lux.editExec, { file_path: "binary.bin", old_string: "x", new_string: "y" }, Buffer.from([0, 1, 2, 3])),
    error => error?.code === "TOOL_ARGUMENTS_INVALID",
  );
});

test("TOOL-02 glob supports basename recursion, double-star and brace choices", async () => {
  const tree = new Map([
    ["", [{ name: "src", type: "directory" }, { name: "root.ts", type: "file" }]],
    ["src", [{ name: "a.ts", type: "file" }, { name: "b.js", type: "file" }, { name: "nested", type: "directory" }]],
    ["src\\nested", [{ name: "c.tsx", type: "file" }, { name: "skip.md", type: "file" }]],
  ]);
  const pathGateway = gateway({ searchDirectory: async input => tree.get(input) ?? [] });
  const basename = await lux.globExec({ pattern: "*.ts" }, {}, invocation(pathGateway));
  assert.match(basename, /root\.ts/u);
  assert.match(basename, /src\\a\.ts/u);
  const braces = await lux.globExec({ pattern: "src/**/*.{ts,tsx}" }, {}, invocation(pathGateway));
  assert.match(braces, /src\\a\.ts/u);
  assert.match(braces, /src\\nested\\c\.tsx/u);
  assert(!braces.includes("b.js"));
});

test("TOOL-02 grep covers modes, context, type, offset, basic compatibility and multiline", async () => {
  const tree = new Map([["", [
    { name: "a.ts", type: "file" }, { name: "b.ts", type: "file" }, { name: "skip.bin", type: "file" },
  ]]]);
  const contents = new Map([
    ["a.ts", Buffer.from("before\nAlpha value\nafter\nstart\nacross\nend")],
    ["b.ts", Buffer.from("beta\nbeta")],
    ["skip.bin", Buffer.from([0, 1, 2])],
  ]);
  const pathGateway = gateway({
    searchDirectory: async input => tree.get(input) ?? [],
    searchFile: async input => ({ bytes: contents.get(input), rootId: "workspace", identity: {}, snapshot: {} }),
  });
  const content = await grepModule.grepExec({ pattern: "alpha", type: "ts", output_mode: "content", "-i": true, context: 1 }, {}, invocation(pathGateway));
  assert.match(content, /a\.ts-1-before/u);
  assert.match(content, /a\.ts:2:Alpha value/u);
  assert.match(content, /a\.ts-3-after/u);
  const count = await grepModule.grepExec({ pattern: "beta", type: "ts", output_mode: "count" }, {}, invocation(pathGateway));
  assert.match(count, /b\.ts:2/u);
  const files = await grepModule.grepExec({ pattern: "value|beta", type: "ts", output_mode: "files_with_matches", offset: 1, head_limit: 1 }, {}, invocation(pathGateway));
  assert.equal(files, "b.ts");
  const basic = await grepModule.grepExec({ pattern: "alpha\\|beta", type: "ts", output_mode: "files_with_matches", regex_dialect: "auto", "-i": true }, {}, invocation(pathGateway));
  assert.match(basic, /a\.ts/u);
  assert.match(basic, /b\.ts/u);
  const multiline = await grepModule.grepExec({ pattern: "start.*end", type: "ts", output_mode: "content", multiline: true }, {}, invocation(pathGateway));
  assert.match(multiline, /a\.ts:4:start/u);
  assert.match(multiline, /a\.ts:6:end/u);
});

test("TOOL-02 grep rejects catastrophic backtracking before path I/O", async () => {
  let pathCalls = 0;
  await assert.rejects(
    () => grepModule.grepExec({ pattern: "(a+)+$" }, {}, invocation(gateway({
      searchDirectory: async () => { pathCalls += 1; return []; },
    }))),
    error => error?.code === "TOOL_ARGUMENTS_INVALID" && /回溯|嵌套量词/u.test(error.message),
  );
  assert.equal(pathCalls, 0);
});

test("TOOL-02 grep shares one deadline across traversal and file scanning", async () => {
  const originalNow = Date.now;
  const ticks = [0, 0, 9_001];
  let fileReads = 0;
  Date.now = () => ticks.shift() ?? 9_001;
  try {
    const output = await grepModule.grepExec({ pattern: "needle" }, {}, invocation(gateway({
      searchDirectory: async () => [{ name: "late.txt", type: "file" }],
      searchFile: async () => { fileReads += 1; return { bytes: Buffer.from("needle"), rootId: "workspace", identity: {}, snapshot: {} }; },
    })));
    assert.match(output, /search timed out/u);
    assert.equal(fileReads, 0);
  } finally {
    Date.now = originalNow;
  }
});

test("TOOL-02 grep and glob say what they did not search instead of a bare no-match", async () => {
  const listed = [];
  const files = Array.from({ length: 5_001 }, (_, index) => ({ name: `f${String(index).padStart(4, "0")}.txt`, type: "file" }));
  const pathGateway = gateway({
    searchDirectory: async input => {
      listed.push(input);
      if (input === "") return [{ name: ".git", type: "directory" }, { name: "node_modules", type: "directory" }, { name: "src", type: "directory" }];
      if (input === "src") return files;
      const slashed = input.replaceAll("\\", "/");
      if (slashed === "node_modules") return [{ name: "dep.json", type: "file" }, { name: "pkg", type: "directory" }];
      if (slashed === "node_modules/pkg") return [{ name: "node_modules", type: "directory" }, { name: "p.json", type: "file" }];
      if (slashed === "{node_modules,src}") return [{ name: "node_modules", type: "directory" }];
      if (slashed === "node_modules/pkg/node_modules") return [{ name: "inner.json", type: "file" }];
      return [];
    },
    searchFile: async input => ({ bytes: Buffer.from(/f5000\.txt$|dep\.json$|inner\.json$/u.test(input) ? "needle" : "hay"), rootId: "workspace", identity: {}, snapshot: {} }),
  });
  const capped = await grepModule.grepExec({ pattern: "needle" }, {}, invocation(pathGateway));
  const [first, second, third] = capped.split("\n");
  assert.match(first, /reached the 5000-file limit; any files after that were NOT searched/u, "coverage notes come first so truncation cannot drop them");
  assert.match(second, /skipped \.git, node_modules; name it in path or glob/u);
  assert.match(third, /^No matches found/u);
  assert.equal(listed.includes("node_modules") || listed.includes(".git"), false, "dependency and VCS folders are not walked by default");
  const byPath = await grepModule.grepExec({ pattern: "needle", path: "node_modules" }, {}, invocation(pathGateway));
  assert.match(byPath, /node_modules[\\/]dep\.json/u);
  assert.match(byPath, /node_modules[\\/]pkg[\\/]node_modules[\\/]inner\.json/u, "a search path inside node_modules also searches nested node_modules");
  const globByPath = await lux.globExec({ pattern: "*.json", path: "node_modules" }, {}, invocation(pathGateway));
  assert.match(globByPath, /inner\.json/u);
  const byGlob = await grepModule.grepExec({ pattern: "needle", glob: "node_modules/**/*.json" }, {}, invocation(pathGateway));
  assert.match(byGlob, /node_modules[\\/]dep\.json/u);
  const globbed = await lux.globExec({ pattern: "**/*.md" }, {}, invocation(pathGateway));
  assert.match(globbed.split("\n")[0], /skipped \.git, node_modules/u);
  assert.match(globbed, /No files found/u);
  const named = await lux.globExec({ pattern: "node_modules/**/*.json" }, {}, invocation(pathGateway));
  assert.match(named, /node_modules[\\/]dep\.json/u);
  listed.length = 0;
  const lookalike = await lux.globExec({ pattern: "**/.gitignore" }, {}, invocation(pathGateway));
  assert.match(lookalike.split("\n")[0], /skipped \.git, node_modules/u, "a name that only contains .git does not un-skip .git");
  assert.equal(listed.includes(".git"), false);
  const braced = await lux.globExec({ pattern: "**/{.git,.npm}ignore" }, {}, invocation(pathGateway));
  assert.match(braced.split("\n")[0], /skipped \.git, node_modules/u, "brace alternatives are expanded before comparing whole segments");
  const bracedGrep = await grepModule.grepExec({ pattern: "needle", glob: "**/{.git,.npm}ignore" }, {}, invocation(pathGateway));
  assert.match(bracedGrep, /skipped \.git, node_modules/u);
  assert.equal(listed.includes(".git"), false);
  const namedByBrace = await lux.globExec({ pattern: "{node_modules,src}/*.json" }, {}, invocation(pathGateway));
  assert.match(namedByBrace, /node_modules[\\/]dep\.json/u, "a brace alternative that is exactly node_modules asks to search it");
  const slashInOption = await lux.globExec({ pattern: "{node_modules/pkg,src}/*.json" }, {}, invocation(pathGateway));
  assert.match(slashInOption, /node_modules[\\/]pkg[\\/]p\.json/u, "an option may hold a slash, as compileGlob reads it");
  const slashInOptionGrep = await grepModule.grepExec({ pattern: "hay", glob: "{node_modules/pkg,src}/*.json" }, {}, invocation(pathGateway));
  assert.match(slashInOptionGrep, /node_modules[\\/]pkg[\\/]p\.json/u);
  listed.length = 0;
  const literalPath = await lux.globExec({ pattern: "*.json", path: "{node_modules,src}" }, {}, invocation(pathGateway));
  assert.match(literalPath.split("\n")[0], /skipped node_modules/u, "a search path is read literally, not as a pattern");
  assert.equal(listed.some(input => input.replaceAll("\\", "/") === "{node_modules,src}/node_modules"), false);
  const limited = await lux.globExec({ pattern: "*.txt", head_limit: 3 }, {}, invocation(pathGateway));
  const limitedLines = limited.split("\n");
  assert.match(limitedLines.slice(0, 2).join("\n"), /result limit reached \(3\)/u, "the limit note comes before the file list");
  assert.equal(limitedLines.filter(line => /f\d{4}\.txt$/u.test(line)).length, 3);
  assert.doesNotMatch(limitedLines.at(-1), /result limit/u);
});