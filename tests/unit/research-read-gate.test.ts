import assert from "node:assert/strict";
import test from "node:test";
import { withResearchRead } from "../../src/modules/research/read-gate";
import { AppError } from "../../src/shared/errors";

test("research read deadlines return 503 while caller cancellation keeps 499", async t => {
  for (const callerFirst of [false, true]) await t.test(callerFirst ? "caller aborts first" : "read deadline", async subtest => {
    const deadline = new AbortController(), caller = new AbortController();
    subtest.mock.method(AbortSignal, "timeout", (ms: number) => {
      assert.equal(ms, 65_000);
      return deadline.signal;
    });
    const reading = withResearchRead(signal => new Promise<void>((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(new AppError(499, "Database operation cancelled")), { once: true });
    }), caller.signal);
    if (callerFirst) caller.abort();
    deadline.abort();
    await assert.rejects(reading, { statusCode: callerFirst ? 499 : 503 });
  });
});
