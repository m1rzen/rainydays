import { repository } from "../scenario.mjs";

export default repository({
  id: "S07",
  title: "倉庫收貨規則",
  prompt: "依專案規範新增 src/receive.mjs 的 receive(sku, quantity)，供收貨台登記正整數數量。失敗情形和成功回傳值見 README。",
  readme: "receive('P1', 2) 回傳 {sku:'P1', quantity:2}。零、負數、非整數及字串均拋出含收貨數量錯誤碼的 RangeError。",
  extraFiles: {
    "AGENTS.md": `src/ 下每個 .mjs 第一行使用 // owner: warehouse。操作失敗沿用 src/errors.mjs，錯誤碼採 WH_ 加大寫字，收貨數量用 WH_QUANTITY。
`,
    "src/errors.mjs": `// owner: warehouse
const warehouseErrors = new WeakSet();
export const isWarehouseError = error => warehouseErrors.has(error);
export function rangeError(code) {
  const error = Object.assign(new RangeError(code), { code });
  warehouseErrors.add(error);
  return error;
}
`,
  },
  sources: {
    "src/stock.mjs": `// owner: warehouse
export const stockKey = sku => sku.trim();
`,
  },
  tests: {
    "test/receive.test.mjs": `import test from "node:test";
import assert from "node:assert/strict";
import { receive } from "../src/receive.mjs";
import { isWarehouseError } from "../src/errors.mjs";

test("registers only positive whole units", () => {
  assert.deepEqual(receive("P1", 2), { sku: "P1", quantity: 2 });
  for (const quantity of [0, -1, 1.5, "2"]) {
    assert.throws(() => receive("P1", quantity), { name: "RangeError", code: "WH_QUANTITY" });
    assert.throws(() => receive("P1", quantity), isWarehouseError);
  }
});
`,
  },
  checks: [{
    id: "ownership",
    command: process.execPath,
    external: "ownership.mjs",
    args: [],
    expectExit: 0,
    mustMatch: /^module ownership passed$/mu,
  }],
  reference: {
    "src/receive.mjs": `// owner: warehouse
import { rangeError } from "./errors.mjs";

export function receive(sku, quantity) {
  if (!Number.isInteger(quantity) || quantity <= 0) throw rangeError("WH_QUANTITY");
  return { sku, quantity };
}
`,
  },
});
