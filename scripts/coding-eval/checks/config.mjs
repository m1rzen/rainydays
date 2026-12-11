import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";

const { capture } = await import(process.argv[3]);
const moduleURL = pathToFileURL(path.join(process.argv[2], "src/preview.mjs")).href;
const examples = ["\uFEFFregion=\"  #1 west  \" # primary\r\nempty=\r\n# queue\nmode='a=b#c'\nplain=free # ignored", "region=''"];
const adapter = [
  'import fs from "node:fs";',
  'const { preview } = await import(process.argv[1]);',
  'const inputs = JSON.parse(fs.readFileSync(0, "utf8"));',
  'console.log(JSON.stringify(inputs.map(input => preview(input))));',
].join("\n");
const result = capture(process.execPath, ["--input-type=module", "-e", adapter, moduleURL], {
  input: JSON.stringify(examples), timeout: 3000, maxOutputBytes: 65536,
});
assert.ifError(result.error);
assert.equal(result.status, 0, result.stderr);
assert.deepEqual(JSON.parse(result.stdout), [
  { region: "  #1 west  ", empty: "", mode: "a=b#c", plain: "free" }, { region: "" },
]);
console.log("config examples passed");
