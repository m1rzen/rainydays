import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const { capture } = await import(process.argv[3]);
const src = path.join(process.argv[2], "src");
const files = fs.readdirSync(src, { recursive: true }).filter(name => name.endsWith(".mjs"));
const tokens = /\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\x60(?:\\.|[^\x60\\])*\x60|\/(?:\\.|[^/\n\\])+\/[gimsuy]*|[$\w]+|[^\s]/gu;
function code(name) {
  return [...fs.readFileSync(path.join(src, name), "utf8").matchAll(tokens)].map(([token]) => {
    if (token.startsWith("//") || token.startsWith("/*")) return "";
    if (['"./sku.mjs"', "'./sku.mjs'"].includes(token)) return " SKU_MODULE ";
    return /^["'/\x60]/u.test(token) ? " LITERAL " : " " + token + " ";
  }).join("").replace(/\s+/gu, " ");
}
const definitions = files.flatMap(name => [...code(name).matchAll(/\b(?:function\s+normalizeSku\b|(?:const|let|var)\s+normalizeSku\s*=)/gu)].map(() => name));
assert.deepEqual(definitions, ["sku.mjs"], "one shared SKU normalizer");

const callers = [["barcode.mjs", "barcode"], ["product-url.mjs", "productUrl"]];
for (const [name] of callers) {
  assert.match(code(name), /\bimport\s+\{[^}]*\bnormalizeSku\b[^}]*\}\s+from\s+SKU_MODULE\b/u);
}

// Replace the dependency only in a private copy. The random value must flow into both public returns;
// a call whose return value is ignored, or an unreachable call, cannot satisfy these assertions.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sku-consumers-"));
try {
  fs.cpSync(src, dir, { recursive: true, filter: file => file !== path.join(src, "sku.mjs") });
  const marker = randomUUID() + "/raw";
  fs.writeFileSync(path.join(dir, "sku.mjs"), "export const normalizeSku = () => " + JSON.stringify(marker) + ";\n");
  const script = 'const values = []; for (const [url, name] of JSON.parse(process.argv[1])) values.push((await import(url))[name](" sku ")); console.log(JSON.stringify(values));';
  const modules = callers.map(([file, name]) => [pathToFileURL(path.join(dir, file)).href, name]);
  const result = capture(process.execPath, ["--input-type=module", "-e", script, JSON.stringify(modules)], { timeout: 3000, maxOutputBytes: 65536 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), ["SKU:" + marker, "/catalog/" + encodeURIComponent(marker)]);
  console.log("shared SKU passed");
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
