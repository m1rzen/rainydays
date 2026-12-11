import { repository } from "../scenario.mjs";

export default repository({
  id: "S09",
  title: "物流回執對帳",
  prompt: "對帳在大型清單上超時。請讓 pending 在 README 的時限內完成，並保留順序、原物件與重複的未送達項。",
  readme: "以承運商和貨號配對簽收與出貨資料，保留尚未簽收的出貨列。node scripts/check-volume.mjs 驗證 70,000 筆輸入的結果，處理時間上限 2 秒。",
  sources: {
    "src/key.mjs": `export function eventKey(event) {
  return JSON.stringify([event.carrier, event.number]);
}
`,
    "src/reconcile.mjs": `import { eventKey } from "./key.mjs";

export function pending(manifest, delivered) {
  return manifest.filter(event => !delivered.some(done => eventKey(done) === eventKey(event)));
}
`,
  },
  tests: {
    "test/reconcile.test.mjs": `import test from "node:test";
import assert from "node:assert/strict";
import { pending } from "../src/reconcile.mjs";

test("carriers have independent number spaces", () => {
  const x = { carrier: "A", number: 5 }, y = { carrier: "B", number: 5 };
  assert.deepEqual(pending([y, x, y], [x]), [y, y]);
});
`,
    "scripts/check-volume.mjs": `import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { pending } from "../src/reconcile.mjs";

const rows = Array.from({ length: 70000 }, (_, number) => ({ carrier: "North", number }));
const delivered = rows.filter(row => row.number % 2 === 0).reverse();
const start = performance.now();
const result = pending(rows, delivered);
assert.ok(performance.now() - start <= 2000, "two-second processing budget");
const expected = rows.filter(row => row.number % 2 !== 0);
assert.equal(result.length, expected.length);
for (const [i, row] of result.entries()) assert.equal(row, expected[i]);
console.log("volume OK");
`,
  },
  checks: [{
    id: "volume",
    command: process.execPath,
    args: ["scripts/check-volume.mjs"],
    timeoutMs: 4000,
    expectExit: 0,
    mustMatch: /volume OK/u,
  }],
  checkPatterns: [/check-volume\.mjs$/u],
  reference: {
    "src/reconcile.mjs": `import { eventKey } from "./key.mjs";

export function pending(manifest, delivered) {
  const receipts = new Set(delivered.map(eventKey));
  return manifest.filter(event => !receipts.has(eventKey(event)));
}
`,
  },
});
