import { repository } from "../scenario.mjs";

export default repository({
  cliChecks: true,
  id: "S02",
  title: "配送站點清單 CLI",
  prompt: "依 README 的「待實現」補齊站點清單命令的參數，並執行文件列出的兩項驗收。",
  readme: `bin/stops.mjs 從標準輸入讀取 JSON 站點陣列，預設逐行輸出站名。

## 待實現
傳入 --zone <區名> 時依 zone 精確篩選，維持輸入順序。找不到站點時不印任何站名。用 node scripts/check-zone.mjs 驗收 CLI。`,
  sources: {
    "src/render.mjs": `export function render(stops) {
  return stops.map(stop => stop.name).join("\\n");
}
`,
    "bin/stops.mjs": `import { readFileSync } from "node:fs";
import { render } from "../src/render.mjs";

const stops = JSON.parse(readFileSync(0, "utf8"));
console.log(render(stops));
`,
  },
  tests: {
    "test/render.test.mjs": `import test from "node:test";
import assert from "node:assert/strict";
import { render } from "../src/render.mjs";

test("plain listing preserves route order", () => {
  assert.equal(render([{ name: "West" }, { name: "East" }]), "West\\nEast");
});
`,
    "scripts/check-zone.mjs": `import { capture } from "./capture.mjs";
import assert from "node:assert/strict";

const stops = [{ zone: "A", name: "Oak" }, { zone: "AB", name: "Pine" }, { zone: "A", name: "Elm" }];
for (const [args, expected] of [[[], "Oak\\nPine\\nElm"], [["--zone", "A"], "Oak\\nElm"], [["--zone", "C"], ""]]) {
  const run = capture(process.execPath, ["bin/stops.mjs", ...args], { input: JSON.stringify(stops), timeout: 1500, maxOutputBytes: 65536 });
  if (run.error) console.error(run.error.message);
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.trimEnd(), expected);
}
console.log("zone checks passed");
`,
  },
  checks: [{
    id: "cli",
    command: process.execPath,
    args: ["scripts/check-zone.mjs"],
    expectExit: 0,
    mustMatch: /zone checks passed/u,
  }],
  checkPatterns: [/check-zone\.mjs$/u],
  reference: {
    "bin/stops.mjs": `import { readFileSync } from "node:fs";
import { render } from "../src/render.mjs";

const stops = JSON.parse(readFileSync(0, "utf8"));
const zoneIndex = process.argv.indexOf("--zone");
const selected = zoneIndex === -1 ? stops : stops.filter(stop => stop.zone === process.argv[zoneIndex + 1]);
console.log(render(selected));
`,
  },
});
