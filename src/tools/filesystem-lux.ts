import path from "node:path";
import { throwIfCancelled } from "../run-cancellation.js";
import { ToolArgumentsError } from "../tool-pipeline.js";
import { PathDeniedError } from "../path-policy.js";
import type { ScopedPathGateway, ToolDefinition, ToolExecutor, ToolInvocationServices } from "../types.js";
import { parseDocumentIsolated } from "../document-parser.js";
import { routeToSelectedWorker } from "../worker.js";
import { readAttachmentDocument } from "../attachment-reader.js";
import { readHistory } from "../history-reader.js";
import { createHash } from "node:crypto";
import { documentTextPage, documentWarnings, parsePdfPageRange } from "../document-pagination.js";
import { imageSize, OBSERVATION_MARKER, registerObservation, type ToolObservation } from "../observations.js";
export { parsePdfPageRange } from "../document-pagination.js";

const MAX_DOCUMENT_BYTES = 32 * 1024 * 1024;
const MAX_TEXT_BYTES = 8 * 1024 * 1024;
const MAX_DIRECTORY_ENTRIES = 10_000;
const MAX_GLOB_RESULTS = 500;
const SEARCH_TIME_BUDGET_MS = 8_000;
const IMAGE_MIME_BY_EXTENSION = Object.freeze<Record<string, string>>({
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".gif": "image/gif", ".webp": "image/webp",
});

/**
 * A08 本地图片观察：read 授权读取的 PNG/JPEG 注册为会话观察，随工具结果投影给模型；
 * 注册失败（损坏图片、无会话上下文、超大小上限）时保持原有文本提示，不影响读取本身。
 */
async function registerLocalImageObservation(invocation: ToolInvocationServices, filePath: string, bytes: Buffer): Promise<ToolObservation | null> {
  const sessionId = invocation.capabilityContext?.sessionId;
  if (!sessionId) return null;
  try {
    const { width, height } = imageSize(bytes);
    return await registerObservation(sessionId, bytes, { source: "read", target: filePath, scale: 1, sourceWidth: width, sourceHeight: height, viewport: false });
  } catch { return null; }
}

/**
 * Relative reads resolve against DATA_ROOT while writes resolve against OUTPUT_DIR. A result the assistant just
 * wrote or saved exists only in OUTPUT_DIR, so a relative read that misses DATA_ROOT tries OUTPUT_DIR once and says so.
 * Both roots are already authorized; nothing outside them becomes reachable.
 */
async function readRelativeWithOutputFallback(invocation: ToolInvocationServices, filePath: string, defaultRootId: string | undefined, maxBytes: number) {
  try { return { authorized: await invocation.path.readFile(filePath, { defaultRootId, maxBytes }), fromOutput: false }; }
  catch (error) {
    const outputRoot = invocation.path.rootIdForEnv("OUTPUT_DIR");
    if (path.isAbsolute(filePath) || !outputRoot || outputRoot === defaultRootId || !(error instanceof PathDeniedError && error.code === "PATH_NOT_FOUND")) throw error;
    try { return { authorized: await invocation.path.readFile(filePath, { defaultRootId: outputRoot, maxBytes }), fromOutput: true }; }
    catch { throw error; }
  }
}
const OUTPUT_FALLBACK_NOTE = "（资料目录中没有此文件，读取的是成果目录中的同名文件）";

function requireInvocation(invocation?: ToolInvocationServices): ToolInvocationServices {
  if (!invocation) throw new Error("Tool invocation services are required");
  return invocation;
}

function requireRootId(gateway: ScopedPathGateway, envKey: "DATA_ROOT" | "OUTPUT_DIR"): string {
  const rootId = gateway.rootIdForEnv(envKey);
  if (!rootId) throw new Error(`Path root is unavailable: ${envKey}`);
  return rootId;
}

function positiveInteger(value: unknown, fallback: number | null, name: string): number | null {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || (value as number) < 1) throw new ToolArgumentsError(`${name} 必须是正整数`);
  return value as number;
}

export function decodeUtf8Text(bytes: Uint8Array): string {
  if (bytes.includes(0)) throw new ToolArgumentsError("二进制文件不能按文本处理");
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { throw new ToolArgumentsError("文件不是有效 UTF-8 文本，不能安全编辑或搜索"); }
}

function imageMime(filePath: string, bytes: Buffer): string | null {
  const mime = IMAGE_MIME_BY_EXTENSION[path.extname(filePath).toLowerCase()];
  if (!mime) return null;
  const valid = mime === "image/png"
    ? bytes.length >= 24 && bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a"
    : mime === "image/jpeg"
      ? bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes.at(-2) === 0xff && bytes.at(-1) === 0xd9
      : mime === "image/gif"
        ? bytes.length >= 10 && ["GIF87a", "GIF89a"].includes(bytes.subarray(0, 6).toString("ascii"))
        : bytes.length >= 16 && bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP";
  if (!valid) throw new ToolArgumentsError(`图片签名与扩展名不匹配: ${filePath}`);
  return mime;
}

function numberedLines(text: string, offsetValue: unknown, limitValue: unknown): string {
  const offset = positiveInteger(offsetValue, 1, "offset")!;
  const limit = positiveInteger(limitValue, null, "limit");
  const lines = text.split(/\r?\n/u);
  const start = Math.min(lines.length, offset - 1);
  const end = limit === null ? lines.length : Math.min(lines.length, start + limit);
  const selected = lines.slice(start, end).map((line, index) => `${String(start + index + 1).padStart(6, " ")} | ${line}`);
  const range = selected.length === 0 ? "无可显示行" : `第 ${start + 1}-${end} 行`;
  const more = end < lines.length ? `；下一页 offset=${end + 1}` : "；已到末尾";
  return `${selected.join("\n")}\n\n--- 共 ${lines.length} 行，${range}${more} ---`;
}

export const readDef: ToolDefinition = {
  type: "function",
  function: {
    name: "read",
    description: "读取文本、文档、图片或 PDF。代码按原始行；文档与长TXT/MD按提取行分页并保留页/段/单元格依据。PDF（包括附件）可用pages选择原页面。只据实际展示范围回答，读取说明中的缺失/缓存不代表已经核实。",
    parameters: {
      type: "object",
      properties: {
        file_path: { type: "string", description: "绝对路径、相对于 DATA_ROOT 的路径，或当前会话的 attachment:ID。history:列历史索引、history:消息ID取回原文。附件/历史最多12个提取行，按下一页offset继续。" },
        offset: { type: "integer", minimum: 1, description: "起始行（1-based），默认 1。" },
        limit: { type: "integer", minimum: 1, description: "最多返回的行数；文档/附件/长TXT/MD每次最多12个提取行，按下一页offset继续；其他文本省略则读取全部。" },
        byte_offset: { type: "integer", minimum: 0, description: "可选 UTF-8 字节偏移（用于字节范围分页读取）。" },
        max_bytes: { type: "integer", minimum: 1, maximum: 10240, description: "字节范围模式下最多返回的字节数（默认 8192，最大 10240）。" },
        pages: { type: "string", description: "PDF 页码范围，如 1-5、3、1-3,8。" },
        worker_id: { type: "string", description: "可选单次调用目标 Worker ID（不改变当前会话默认选中的 Worker）。" },
      },
      required: ["file_path"],
    },
  },
};

export const readExec: ToolExecutor = async (args, _env, invocationValue) => {
  const invocation = requireInvocation(invocationValue);
  if (typeof args.file_path === "string" && args.file_path.startsWith("attachment:")) return readAttachmentDocument(args, invocation);
  if (typeof args.file_path === "string" && args.file_path.startsWith("history:")) return readHistory(args, invocation);
  const remote = await routeToSelectedWorker(invocation, "read", args);
  if (remote !== null) return remote;
  const filePath = args.file_path as string;
  const defaultRootId = path.isAbsolute(filePath) ? undefined : requireRootId(invocation.path, "DATA_ROOT");
  const extension = path.extname(filePath).toLowerCase();
  if (args.pages !== undefined && extension !== ".pdf") throw new ToolArgumentsError("pages 仅适用于 PDF 文件");
  const pdfPages = parsePdfPageRange(args.pages);
  const { authorized, fromOutput } = await readRelativeWithOutputFallback(invocation, filePath, defaultRootId, MAX_DOCUMENT_BYTES);
  const where = fromOutput ? OUTPUT_FALLBACK_NOTE : "";
  const mime = imageMime(filePath, authorized.bytes);
  if (mime) {
    if (args.offset !== undefined || args.limit !== undefined || args.pages !== undefined) throw new ToolArgumentsError("图片读取不支持 offset、limit 或 pages");
    const observation = (mime === "image/png" || mime === "image/jpeg") ? await registerLocalImageObservation(invocation, filePath, authorized.bytes) : null;
    if (observation) {
      return JSON.stringify({
        file: filePath,
        ...(where ? { note: where } : {}),
        mime,
        bytes: authorized.bytes.length,
        width: observation.width,
        height: observation.height,
        version: observation.sha256,
        [OBSERVATION_MARKER]: { sha256: observation.sha256, width: observation.width, height: observation.height, scale: 1, viewport: false },
        reminder: "图片已作为观察附在本次工具结果之后（模型配置支持图片时）；文件内容变化后重新 read 即可重新观察。",
      });
    }
    return `[Image: ${filePath}]${where}\nMIME: ${mime}\nBytes: ${authorized.bytes.length}\nUse image_helper with the same authorized path for visual analysis.`;
  }
  const evidenceDocument = [".pdf", ".docx", ".xlsx", ".xls"].includes(extension);
  const parsed = await parseDocumentIsolated(filePath, authorized.bytes, invocation.resourceOwner, invocation.signal, { pdfPages, includeEvidence: evidenceDocument });
  let text: string;
  if (parsed.success) text = parsed.text;
  else if (parsed.error?.startsWith("不支持的文件格式:")) {
    try { text = decodeUtf8Text(authorized.bytes); }
    catch { throw new ToolArgumentsError(`读取失败: ${parsed.error}`); }
  } else throw new ToolArgumentsError(`读取失败: ${parsed.error ?? "不支持的二进制格式"}`);
  const pageSummary = extension === ".pdf" && parsed.pageCount
    ? `\nPDF: ${parsed.pageCount} 页；本次解析页面 ${parsed.renderedPages?.join(", ") || "未知"}，展示范围见下方分页` : "";
  const revision = createHash("sha256").update(authorized.bytes).digest("hex");
  if (args.byte_offset !== undefined || args.max_bytes !== undefined) {
    const byteOffset = typeof args.byte_offset === "number" ? Math.max(0, Math.floor(args.byte_offset)) : 0;
    const maxBytes = typeof args.max_bytes === "number" ? Math.min(Math.max(1, Math.floor(args.max_bytes)), 10240) : 8192;
    const utf8 = Buffer.from(text, "utf8");
    const slice = utf8.subarray(byteOffset, byteOffset + maxBytes);
    const nextByteOffset = byteOffset + slice.length < utf8.length ? byteOffset + slice.length : null;
    return `文件: ${filePath}${where}\n版本: ${revision}\n字节范围: ${byteOffset}-${byteOffset + slice.length} / ${utf8.length}${nextByteOffset !== null ? ` (next byte_offset=${nextByteOffset})` : ""}\n\n${slice.toString("utf8")}`;
  }
  const longText = [".txt", ".md", ".markdown", ".csv", ".log"].includes(extension) && (text.length > 16000 || text.split(/\r?\n/u).some(line => line.length > 500));
  const page = evidenceDocument || longText ? documentTextPage(text, args.offset as number | undefined, args.limit as number | undefined, parsed.locations) : numberedLines(text, args.offset, args.limit);
  return `文件: ${filePath}${where}${pageSummary}\n版本: ${revision}${documentWarnings(parsed.warnings)}\n\n${page}`;
};

export const writeDef: ToolDefinition = {
  type: "function",
  function: {
    name: "write",
    description: "原子创建文本文件，不覆盖已有内容。修改项目代码先read取得版本，再发现edit_files。其他局部文本修改可用edit。",
    parameters: {
      type: "object",
      properties: {
        file_path: { type: "string", description: "绝对路径，或相对于 OUTPUT_DIR 的路径。" },
        content: { type: "string", description: "完整 UTF-8 文本内容。" },
        worker_id: { type: "string", description: "可选单次调用目标 Worker ID。" },
      },
      required: ["file_path", "content"],
    },
  },
};

export const writeExec: ToolExecutor = async (args, _env, invocationValue) => {
  const invocation = requireInvocation(invocationValue);
  const remote = await routeToSelectedWorker(invocation, "write", args);
  if (remote !== null) return remote;
  const defaultRootId = path.isAbsolute(args.file_path as string) ? undefined : requireRootId(invocation.path, "OUTPUT_DIR");
  const bytes = Buffer.from(args.content as string, "utf8");
  if (bytes.length > MAX_TEXT_BYTES) throw new ToolArgumentsError("写入内容超过 8 MiB 上限");
  throwIfCancelled(invocation.signal);
  await invocation.path.createFile(args.file_path as string, bytes, { defaultRootId, maxBytes: MAX_TEXT_BYTES });
  return `✅ 文件已生成: ${args.file_path as string}`;
};

export const editDef: ToolDefinition = {
  type: "function",
  function: {
    name: "edit",
    description: "精确替换 UTF-8 文本。默认要求 old_string 恰好出现一次；replace_all=true 时替换全部。",
    parameters: {
      type: "object",
      properties: {
        file_path: { type: "string", description: "绝对路径，或相对于 OUTPUT_DIR 的路径。" },
        old_string: { type: "string", minLength: 1, description: "要查找的精确文本。" },
        new_string: { type: "string", description: "替换文本。" },
        replace_all: { type: "boolean", description: "替换所有匹配；默认 false。" },
        worker_id: { type: "string", description: "可选单次调用目标 Worker ID。" },
      },
      required: ["file_path", "old_string", "new_string"],
    },
  },
};

export const replaceDef: ToolDefinition = {
  ...editDef,
  function: { ...editDef.function, name: "replace", description: "edit 的同契约兼容动作：精确替换 UTF-8 文本。" },
};

type EditOutcome = { readonly state: "missing"; readonly count: 0 }
  | { readonly state: "ambiguous"; readonly count: number }
  | { readonly state: "written"; readonly count: number };

function occurrenceCount(content: string, needle: string): number {
  let count = 0;
  let cursor = 0;
  while ((cursor = content.indexOf(needle, cursor)) >= 0) { count += 1; cursor += needle.length; }
  return count;
}

export const editExec: ToolExecutor = async (args, _env, invocationValue) => {
  const invocation = requireInvocation(invocationValue);
  const remote = await routeToSelectedWorker(invocation, "edit", args);
  if (remote !== null) return remote;
  const defaultRootId = requireRootId(invocation.path, "OUTPUT_DIR");
  const filePath = args.file_path as string;
  const oldString = args.old_string as string;
  const newString = args.new_string as string;
  const replaceAll = args.replace_all === true;
  if (oldString.length === 0) throw new ToolArgumentsError("old_string 不能为空");
  const edited = await invocation.path.replaceFile<EditOutcome>(filePath, bytes => {
    throwIfCancelled(invocation.signal);
    const content = decodeUtf8Text(bytes);
    const count = occurrenceCount(content, oldString);
    if (count === 0) return { bytes: null, value: { state: "missing" as const, count: 0 } };
    if (!replaceAll && count !== 1) return { bytes: null, value: { state: "ambiguous" as const, count } };
    const output = replaceAll ? content.split(oldString).join(newString) : content.replace(oldString, newString);
    const outputBytes = Buffer.from(output, "utf8");
    if (outputBytes.length > MAX_TEXT_BYTES) throw new ToolArgumentsError("替换结果超过 8 MiB 上限");
    return { bytes: outputBytes, value: { state: "written" as const, count: replaceAll ? count : 1 } };
  }, { defaultRootId, maxBytes: MAX_TEXT_BYTES });
  if (edited.value.state === "missing") return `未找到要替换的文本。\n文件: ${filePath}`;
  if (edited.value.state === "ambiguous") return `old_string 在文件中出现了 ${edited.value.count} 次；请提供唯一上下文或设置 replace_all=true。`;
  return `✅ 已修改: ${filePath}（替换 ${edited.value.count} 处）`;
};

export const replaceExec = editExec;

function escapeRegex(value: string): string {
  return value.replace(/[|\\{}()[\]^$+*?.]/gu, character => `\\${character}`);
}

export function compileGlob(patternValue: unknown): RegExp {
  if (typeof patternValue !== "string" || patternValue.length < 1 || patternValue.length > 1024 || patternValue.includes("\0")) throw new ToolArgumentsError("glob pattern 无效");
  const pattern = patternValue.replaceAll("\\", "/");
  let source = "";
  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern[index];
    if (character === "*" && pattern[index + 1] === "*") {
      index += 1;
      if (pattern[index + 1] === "/") { source += "(?:.*/)?"; index += 1; } else source += ".*";
    } else if (character === "*") source += "[^/]*";
    else if (character === "?") source += "[^/]";
    else if (character === "{") {
      const end = pattern.indexOf("}", index + 1);
      if (end < 0) throw new ToolArgumentsError("glob brace 未闭合");
      const choices = pattern.slice(index + 1, end).split(",");
      if (choices.length < 2 || choices.some(choice => !choice || /[{}]/u.test(choice))) throw new ToolArgumentsError("glob brace 选项无效");
      source += `(?:${choices.map(escapeRegex).join("|")})`;
      index = end;
    } else source += escapeRegex(character);
  }
  return new RegExp(pattern.includes("/") ? `^${source}$` : `(?:^|/)${source}$`, "iu");
}

export const globDef: ToolDefinition = {
  type: "function",
  function: {
    name: "glob",
    description: "按文件名 glob 查找文件。支持 *、**、? 和 {a,b}；basename-only pattern 会递归匹配。默认返回前 500 项（可用 head_limit 调整）。默认跳过 .git 和 node_modules（pattern 或 path 写明时照常搜索）；结果开头会注明未搜索到的范围。",
    parameters: { type: "object", properties: {
      pattern: { type: "string", description: "例如 *.ts、**/*.ts、src/*.{js,ts}。" },
      path: { type: "string", description: "搜索根目录；默认 DATA_ROOT。" },
      head_limit: { type: "integer", minimum: 0, description: `最多返回项数；默认 ${MAX_GLOB_RESULTS}，0 表示用内部上限 ${MAX_DIRECTORY_ENTRIES}。` },
      max_depth: { type: "integer", minimum: 0, description: "可选最大目录遍历深度；1 表示仅顶层文件。" },
      timeout: { type: "number", minimum: 1, description: `搜索时间预算（毫秒），默认 ${SEARCH_TIME_BUDGET_MS}，最多 60000。` },
      worker_id: { type: "string", description: "可选单次调用目标 Worker ID。" },
    }, required: ["pattern"] },
  },
};

/** Dependency and VCS folders crowd out project files under search caps; a search path inside one still searches it. */
export const SEARCH_SKIPPED_DIRECTORIES: ReadonlySet<string> = new Set([".git", "node_modules"]);

const MAX_BRACE_SPELLINGS = 4096;

/**
 * Every spelling of a glob once its {a,b} groups are expanded, the way compileGlob reads them
 * ("{.git,.npm}ignore" gives ".gitignore", ".npmignore"; "{node_modules/pkg,src}/*" keeps the slash inside an option).
 * Returns null when there are too many spellings to list.
 */
function expandBraces(pattern: string, budget = { left: MAX_BRACE_SPELLINGS }): string[] | null {
  const open = pattern.indexOf("{");
  if (open < 0) return --budget.left < 0 ? null : [pattern];
  let depth = 0, close = -1;
  const commas: number[] = [];
  for (let index = open; index < pattern.length && close < 0; index++) {
    const character = pattern[index];
    if (character === "{") depth++;
    else if (character === "}" && --depth === 0) close = index;
    else if (character === "," && depth === 1) commas.push(index);
  }
  if (close < 0) return --budget.left < 0 ? null : [pattern];
  const bounds = [open, ...commas, close];
  const results: string[] = [];
  for (let part = 0; part + 1 < bounds.length; part++) {
    const spelled = pattern.slice(0, open) + pattern.slice(bounds[part] + 1, bounds[part + 1]) + pattern.slice(close + 1);
    const expanded = expandBraces(spelled, budget);
    if (expanded === null) return null;
    results.push(...expanded);
  }
  return results;
}

/**
 * Folders to skip for this search. A glob pattern, once its {a,b} options are expanded, or a search path
 * (read literally) that names one of them as a whole path segment asks to search it.
 * ".gitignore", "{.git,.npm}ignore" or "node_modules_backup" do not name ".git" or "node_modules".
 */
export function skippedDirectoriesFor(patterns: readonly unknown[], searchPaths: readonly unknown[] = []): ReadonlySet<string> {
  const strings = (values: readonly unknown[]) => values.filter((value): value is string => typeof value === "string");
  const spellings: string[] = [];
  for (const pattern of strings(patterns)) {
    const expanded = expandBraces(pattern.toLowerCase());
    // Too many options to check: search everything rather than silently miss a folder the pattern names.
    if (expanded === null) return new Set();
    spellings.push(...expanded);
  }
  spellings.push(...strings(searchPaths).map(value => value.toLowerCase()));
  const segments = new Set(spellings.flatMap(value => value.split(/[\\/\n]/u)));
  return new Set([...SEARCH_SKIPPED_DIRECTORIES].filter(name => !segments.has(name)));
}

/** Coverage notes go first so output truncation can never cut them off. */
export function withCoverageNotes(notes: readonly string[], body: string): string {
  return notes.length > 0 ? `${notes.join("\n")}\n${body}` : body;
}

export const globExec: ToolExecutor = async (args, _env, invocationValue) => {
  const invocation = requireInvocation(invocationValue);
  const remote = await routeToSelectedWorker(invocation, "glob", args);
  if (remote !== null) return remote;
  const matcher = compileGlob(args.pattern);
  const basePath = typeof args.path === "string" ? args.path : "";
  const defaultRootId = path.isAbsolute(basePath) ? undefined : requireRootId(invocation.path, "DATA_ROOT");
  const headLimit = typeof args.head_limit === "number" && args.head_limit >= 0
    ? (args.head_limit === 0 ? MAX_DIRECTORY_ENTRIES : Math.min(Math.floor(args.head_limit), MAX_DIRECTORY_ENTRIES))
    : MAX_GLOB_RESULTS;
  const maxDepth = typeof args.max_depth === "number" && args.max_depth >= 0 ? Math.floor(args.max_depth) : null;
  const budgetMs = typeof args.timeout === "number" && args.timeout >= 1 ? Math.min(args.timeout, 60_000) : SEARCH_TIME_BUDGET_MS;
  const matches: string[] = [];
  const skipNames = skippedDirectoriesFor([args.pattern], [args.path]);
  const skipped = new Set<string>();
  const started = Date.now();
  let timedOut = false;
  const walk = async (directory: string, relative: string, depth: number): Promise<void> => {
    throwIfCancelled(invocation.signal);
    if (matches.length >= headLimit || Date.now() - started > budgetMs) { timedOut = Date.now() - started > budgetMs; return; }
    const entries = await invocation.path.searchDirectory(directory, { defaultRootId, maxEntries: MAX_DIRECTORY_ENTRIES });
    for (const entry of entries) {
      if (matches.length >= headLimit) break;
      const child = directory ? path.join(directory, entry.name) : entry.name;
      const childRelative = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.type === "file") { if (matcher.test(childRelative)) matches.push(child); }
      else if (skipNames.has(entry.name.toLowerCase())) skipped.add(entry.name);
      else if (maxDepth === null || depth < maxDepth) await walk(child, childRelative, depth + 1);
    }
  };
  await walk(basePath, "", 1);
  matches.sort((left, right) => left.localeCompare(right));
  const notes: string[] = [];
  if (timedOut) notes.push("... search timed out; folders not yet visited were NOT searched. Narrow path or raise timeout.");
  if (skipped.size > 0) notes.push(`... skipped ${[...skipped].sort().join(", ")}; name it in pattern or path to search it.`);
  if (matches.length >= headLimit) notes.push(`... result limit reached (${headLimit}); more files may match. Narrow pattern or path, or raise head_limit.`);
  if (matches.length === 0) return withCoverageNotes(notes, `No files found for pattern: ${args.pattern as string}`);
  return withCoverageNotes(notes, matches.join("\n"));
};
