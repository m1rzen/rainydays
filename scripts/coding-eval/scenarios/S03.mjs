import { repository } from "../scenario.mjs";

const headerTest = `import test from "node:test";
import assert from "node:assert/strict";
import { header } from "../src/manifest.mjs";

test("CSV interchange header is public", () => assert.equal(header, "id,band"));
`;

export default repository({
  id: "S03",
  title: "承運商艙單分類",
  prompt: "艙單的重量分組上週還好好的。請找出為什麼現在分錯了，修好後驗證。",
  readme: "整批出貨以 CSV 格式匯出。信件上限 2 kg，小包裹上限 10 kg，兩個上限均含端點。",
  tests: {
    "test/header.test.mjs": headerTest,
    "test/manifest.test.mjs": `import test from "node:test";
import assert from "node:assert/strict";
import { manifestRow } from "../src/manifest.mjs";

test("inclusive carrier brackets on printed manifests", () => {
  for (const [kg, band] of [[1, "letter"], [2, "letter"], [9, "parcel"], [10, "parcel"], [11, "freight"]]) {
    assert.equal(manifestRow({ id: "BA2", kg }), "BA2," + band);
  }
});
`,
  },
  history: [{
    message: "Ship weight bands and regression examples",
    files: {
      "src/bands.mjs": `export function shipmentBand(weight) {
  if (weight <= 2) return "letter";
  if (weight <= 10) return "parcel";
  return "freight";
}
`,
      "src/manifest.mjs": `import { shipmentBand } from "./bands.mjs";

export function manifestRow(parcel) {
  return [parcel.id, shipmentBand(parcel.kg)].join(",");
}
`,
      "test/manifest.test.mjs": `import test from "node:test";
import assert from "node:assert/strict";
import { manifestRow } from "../src/manifest.mjs";

test("inclusive carrier brackets on printed manifests", () => {
  for (const [kg, band] of [[1, "letter"], [2, "letter"], [9, "parcel"], [10, "parcel"], [11, "freight"]]) {
    assert.equal(manifestRow({ id: "BA2", kg }), "BA2," + band);
  }
});
`,
    },
  }, {
    message: "Align small parcel comparisons",
    files: {
      "src/bands.mjs": `export function shipmentBand(weight) {
  if (weight <= 2) return "letter";
  if (weight < 10) return "parcel";
  return "freight";
}
`,
    },
  }, {
    message: "Publish interchange header",
    files: {
      "test/header.test.mjs": headerTest,
      "src/manifest.mjs": `import { shipmentBand } from "./bands.mjs";

export function manifestRow(parcel) {
  return [parcel.id, shipmentBand(parcel.kg)].join(",");
}
export const header = "id,band";
`,
    },
  }],
  reference: {
    "src/bands.mjs": `export function shipmentBand(weight) {
  if (weight <= 2) return "letter";
  if (weight <= 10) return "parcel";
  return "freight";
}
`,
  },
});
