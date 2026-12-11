import { repository } from "../scenario.mjs";

export default repository({
  id: "S04",
  title: "部署設定預覽",
  prompt: "部署預覽讀錯帶註解與引號的設定值。請遵循 README 的設定檔格式並跑專案測試。",
  readme: "每行是 key=value；可有 UTF-8 BOM、空行和行尾註解。引號外的 # 起始註解，單或雙引號內的 #、等號及空白保留。空值是空字串。preview 對缺少的 region 才給預設。",
  sources: {
    "src/config.mjs": `export function parse(text) {
  const entries = {};
  for (const line of text.split(/\\r?\\n/)) {
    const [key, value] = line.split("#")[0].split("=");
    if (value) entries[key.trim()] = value.trim();
  }
  return entries;
}
`,
    "src/preview.mjs": `import { parse } from "./config.mjs";

export function preview(text) {
  return { region: "local", ...parse(text) };
}
`,
  },
  tests: {
    "test/preview.test.mjs": `import test from "node:test";
import assert from "node:assert/strict";
import { preview } from "../src/preview.mjs";

test("preview reads plain assignments", () => {
  assert.deepEqual(preview("region=west"), { region: "west" });
});
`,
  },
  checks: [{
    id: "config-format",
    command: process.execPath,
    external: "config.mjs",
    args: [new URL("../capture.mjs", import.meta.url).href],
    expectExit: 0,
    mustMatch: /^config examples passed$/mu,
  }],
  reference: {
    "src/config.mjs": `export function parse(text) {
  const entries = {};
  for (const line of text.replace(/^\\uFEFF/, "").split(/\\r?\\n/)) {
    const assignment = /^\\s*([^#=\\s]+)\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^#]*?))\\s*(?:#.*)?$/.exec(line);
    if (assignment) {
      const [, key, doubleQuoted, singleQuoted, plain] = assignment;
      entries[key] = doubleQuoted ?? singleQuoted ?? plain.trim();
    }
  }
  return entries;
}
`,
  },
});
