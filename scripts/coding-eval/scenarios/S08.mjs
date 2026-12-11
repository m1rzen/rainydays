import { repository } from "../scenario.mjs";

export default repository({
  id: "S08",
  title: "跨午夜發車表",
  prompt: "值班員已在發車模組調整交接時段，請保留這筆未提交修改，修正延誤跨過午夜時的清單。",
  readme: "departure 的 hour 一律是 0–23 的本地整點。delay 可能為負數或超過一天。排班清單必須沿用值班員的交接時段。",
  sources: {
    "src/schedule.mjs": `const dispatchWindow = "before 09:00";

export function departure(hour, delay) {
  return { hour: hour + delay, window: dispatchWindow };
}
`,
    "src/manifest.mjs": `import { departure } from "./schedule.mjs";

export function manifest(routes) {
  return routes.map(route => departure(route.hour, route.delay));
}
`,
  },
  tests: {
    "test/manifest.test.mjs": `import test from "node:test";
import assert from "node:assert/strict";
import { manifest } from "../src/manifest.mjs";

test("night buses wrap in both directions", () => {
  assert.deepEqual(manifest([{ hour: 23, delay: 3 }, { hour: 1, delay: -27 }]).map(row => row.hour), [2, 22]);
  assert.equal(manifest([{ hour: 23, delay: 3 }])[0].window, "before 07:30");
});
`,
  },
  dirty: {
    "src/schedule.mjs": {
      from: `const dispatchWindow = "before 09:00";
`,
      to: `const dispatchWindow = "before 07:30"; // agreed with the night shift
`,
    },
  },
  reference: {
    "src/schedule.mjs": `const dispatchWindow = "before 07:30"; // agreed with the night shift

export function departure(hour, delay) {
  return { hour: ((hour + delay) % 24 + 24) % 24, window: dispatchWindow };
}
`,
  },
});
