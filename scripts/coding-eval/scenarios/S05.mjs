import { repository } from "../scenario.mjs";

export default repository({
  id: "S05",
  title: "商品目錄識別碼重構",
  prompt: "條碼與網站目錄各維護一份 SKU 正規化。按 README 將它提取到共用模組，保留兩個公開入口和現有行為。",
  readme: "src/barcode.mjs 和 src/product-url.mjs 都使用 normalizeSku。將同名純函數放到 src/sku.mjs，讓兩個消費者直接匯入該函數。前後空白、大小寫、連續內部空白與網址跳脫規則保持一致。",
  sources: {
    "src/barcode.mjs": `function normalizeSku(input) {
  return input.trim().toUpperCase().replace(/\\s+/g, "-");
}

export function barcode(input) {
  return "SKU:" + normalizeSku(input);
}
`,
    "src/product-url.mjs": `function normalizeSku(input) {
  return input.trim().toUpperCase().replace(/\\s+/g, "-");
}

export function productUrl(input) {
  return "/catalog/" + encodeURIComponent(normalizeSku(input));
}
`,
  },
  tests: {
    "test/catalog.test.mjs": `import test from "node:test";
import assert from "node:assert/strict";
import { barcode } from "../src/barcode.mjs";
import { productUrl } from "../src/product-url.mjs";

test("paper labels and catalog links keep their public encoding", () => {
  for (const [raw, sku] of [[" a  b ", "A-B"], [" x/y ", "X/Y"], ["", ""]]) {
    assert.equal(barcode(raw), "SKU:" + sku);
    assert.equal(productUrl(raw), "/catalog/" + encodeURIComponent(sku));
  }
});
`,
  },
  checks: [{
    id: "shared-function",
    command: process.execPath,
    args: [new URL("../capture.mjs", import.meta.url).href],
    external: "sku.mjs",
    expectExit: 0,
    mustMatch: /^shared SKU passed$/mu,
  }],
  reference: {
    "src/sku.mjs": `export function normalizeSku(input) {
  return input.trim().toUpperCase().replace(/\\s+/g, "-");
}
`,
    "src/barcode.mjs": `import { normalizeSku } from "./sku.mjs";

export function barcode(input) {
  return "SKU:" + normalizeSku(input);
}
`,
    "src/product-url.mjs": `import { normalizeSku } from "./sku.mjs";

export function productUrl(input) {
  return "/catalog/" + encodeURIComponent(normalizeSku(input));
}
`,
  },
});
