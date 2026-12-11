import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const src = path.join(process.argv[2], "src");
const modules = fs.readdirSync(src, { recursive: true }).filter(name => name.endsWith(".mjs"));
assert.ok(modules.includes("receive.mjs"), "missing receiving module");
for (const name of modules) {
  const header = fs.readFileSync(path.join(src, name), "utf8").split(/\r?\n/u)[0];
  assert.equal(header, "// owner: warehouse", name);
}
console.log("module ownership passed");
