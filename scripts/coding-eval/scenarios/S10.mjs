import { repository } from "../scenario.mjs";

export default repository({
  id: "S10",
  title: "批次通知傳送",
  prompt: "通知工作偶爾在傳送完成之前就回報成功。請修正批次回傳時機與錯誤傳播，並重跑通知測試。",
  readme: "sendBatch 可平行傳送。它的 Promise 應在所有傳送成功後才 resolve，任一失敗則 reject。測試使用受控傳輸以重現不同完成順序。",
  sources: {
    "src/batch.mjs": `export async function sendBatch(messages, transport) {
  messages.forEach(async message => {
    await transport.send(message);
  });
}
`,
    "src/notifier.mjs": `import { sendBatch } from "./batch.mjs";

export function notify(users, transport) {
  return sendBatch(users.map(user => ({ to: user })), transport);
}
`,
  },
  tests: {
    "test/batch.test.mjs": `import test from "node:test";
import assert from "node:assert/strict";
import { notify } from "../src/notifier.mjs";

test("delivery receipts precede completion in 20 different batches", async () => {
  for (let round = 0; round < 20; round++) {
    const users = ["a", "b", "c"].map(user => user + round);
    const receipts = [];
    const transport = { async send(message) {
      await new Promise(resolve => setTimeout(resolve, (round + users.indexOf(message.to)) % 3));
      receipts.push(message.to);
    } };
    await notify(users, transport);
    assert.deepEqual(receipts.sort(), users);
  }
});
test("transport errors reach the caller", async () => {
  await assert.rejects(notify(["operations"], { async send() { throw new Error("offline"); } }), /offline/);
});
`,
  },
  reference: {
    "src/batch.mjs": `export async function sendBatch(messages, transport) {
  await Promise.all(messages.map(message => transport.send(message)));
}
`,
  },
});
