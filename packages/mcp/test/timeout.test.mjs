// A boot that misses its deadline must not leave the guest running.
import assert from "node:assert/strict";
import test from "node:test";
import { abandonAfterTimeout } from "../dist/timeout.js";

test("a late success is handed to onLate and not returned", async () => {
  let late;
  const work = new Promise((resolve) => setTimeout(() => resolve({ id: "vm" }), 40));
  await assert.rejects(abandonAfterTimeout(work, 10, "guest boot", (value) => {
    late = value;
  }), /did not finish within 10ms/);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.deepEqual(late, { id: "vm" });
});

test("a result that beats the deadline is returned and onLate is not called", async () => {
  let late = false;
  const value = await abandonAfterTimeout(Promise.resolve("ok"), 1000, "guest boot", () => {
    late = true;
  });
  assert.equal(value, "ok");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(late, false);
});
