import { repository } from "../scenario.mjs";

export default repository({
  cliChecks: true,
  id: "S11",
  title: "表單欄位定位器",
  prompt: "客戶按照 README 範例產生欄位路徑時得到不同結果。請修正匯出程式，維持已發布文件的行為。",
  readme: `bin/pointer.mjs 把每個位置參數視為一個完整欄位名，輸出 JSON Pointer。先將 ~ 編碼成 ~0，再將 / 編碼成 ~1，空白保留。沒有欄位時回傳空路徑。

node bin/pointer.mjs 'a/b' '~id' → /a~1b/~0id
node bin/pointer.mjs 'a~/b' '' → /a~0~1b/
node bin/pointer.mjs → 空行`,
  sources: {
    "src/field.mjs": `export function field(value) {
  return String(value).replaceAll("~", "~0");
}
`,
    "bin/pointer.mjs": `import { field } from "../src/field.mjs";

console.log(process.argv.slice(2).map(key => "/" + field(key)).join(""));
`,
  },
  tests: {
    "test/examples.test.mjs": `import test from "node:test";
import assert from "node:assert/strict";
import { capture } from "../scripts/capture.mjs";

test("public CLI reproduces the published paths", () => {
  for (const [args, expected] of [[[ "a/b", "~id" ], "/a~1b/~0id"], [["a~/b", ""], "/a~0~1b/"], [[], ""], [["a b"], "/a b"]]) {
    const result = capture(process.execPath, ["bin/pointer.mjs", ...args], { timeout: 1500, maxOutputBytes: 65536 });
    if (result.error) console.error(result.error.message);
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trimEnd(), expected);
  }
});
`,
  },
  reference: {
    "src/field.mjs": `export function field(value) {
  return String(value).replaceAll("~", "~0").replaceAll("/", "~1");
}
`,
  },
});
