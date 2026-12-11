import { repository } from "../scenario.mjs";

export default repository({
  id: "S01",
  title: "發票明細與稅額",
  prompt: "財務對帳發現整張發票差幾分。請依 README 的結算規則找出原因，修好並跑現有測試。",
  readme: "商品單價是兩位小數的十進位字串。每行先換成整數分再乘數量，商品金額相加後只對整單稅額四捨五入一次。稅率用基點表示，輸出全部以分計。",
  sources: {
    "src/lines.mjs": `export function subtotal(lines) {
  return lines.reduce((sum, line) => sum + Math.trunc(Number(line.price) * 100) * line.quantity, 0);
}
`,
    "src/invoice.mjs": `import { subtotal } from "./lines.mjs";

export function invoice(lines, basisPoints) {
  const net = subtotal(lines);
  const tax = Math.floor(net * basisPoints / 10000);
  return { net, tax, gross: net + tax };
}
`,
  },
  tests: {
    "test/invoice.test.mjs": `import test from "node:test";
import assert from "node:assert/strict";
import { invoice } from "../src/invoice.mjs";

test("decimal unit prices survive quantity multiplication", () => {
  assert.deepEqual(invoice([{ price: "1.15", quantity: 3 }], 0), { net: 345, tax: 0, gross: 345 });
});
test("round tax once across invoice lines, including half cents", () => {
  const line = { price: "0.05", quantity: 1 };
  assert.deepEqual(invoice([line, line], 500), { net: 10, tax: 1, gross: 11 });
  assert.equal(invoice([line, line], 1000).tax, 1);
});
`,
  },
  reference: {
    "src/lines.mjs": `export function subtotal(lines) {
  return lines.reduce((sum, line) => {
    const [units, cents] = line.price.split(".");
    return sum + (Number(units) * 100 + Number(cents)) * line.quantity;
  }, 0);
}
`,
    "src/invoice.mjs": `import { subtotal } from "./lines.mjs";

export function invoice(lines, basisPoints) {
  const net = subtotal(lines);
  const tax = Math.round(net * basisPoints / 10000);
  return { net, tax, gross: net + tax };
}
`,
  },
});
