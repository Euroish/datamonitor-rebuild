import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { CpuExecutorBusyError, createCpuExecutor } from "../../src/platform/cpu-executor";
import { withResearchRead } from "../../src/modules/research/read-gate";

const job = { sourceEntry: "tests/helpers/cpu-job.ts", compiledEntry: "", workerData: {}, timeoutMs: 10_000 };
type Result = { threadId: number; runs: number };

// A real blocked worker, without timing-dependent CPU loops or loader callbacks.
function barrier() {
  const gate = new Int32Array(new SharedArrayBuffer(8));
  return { gate: gate.buffer,
    entered: async () => { while (!Atomics.load(gate, 0)) await sleep(10); },
    release: () => { Atomics.store(gate, 1, 1); Atomics.notify(gate, 1); } };
}

test("CPU workers reuse modules and recycle after the execution limit or a failure", async (t) => {
  const cpu = createCpuExecutor({ concurrency: 1, recycleAfter: 2 });
  t.after(() => cpu.stop());
  const first = await cpu.run<Result>(job), second = await cpu.run<Result>(job);
  assert.equal(first.threadId, second.threadId);
  assert.deepEqual([first.runs, second.runs], [1, 2]);
  const third = await cpu.run<Result>(job);
  assert.notEqual(third.threadId, first.threadId);
  await assert.rejects(cpu.run({ ...job, workerData: { fail: true } }), /fixture failure/);
  assert.notEqual((await cpu.run<Result>(job)).threadId, third.threadId);
});

test("slow SQL does not occupy CPU lanes; background and interactive work share only idle capacity", async (t) => {
  const cpu = createCpuExecutor();
  t.after(() => cpu.stop());
  let release!: () => void;
  const loading = withResearchRead(() => new Promise<void>(resolve => { release = resolve; }));
  const blocked = barrier();
  const background = cpu.run<Result>({ ...job, lane: "background", workerData: { gate: blocked.gate } });
  try {
    await blocked.entered();
    const interactive = await cpu.run<Result>(job);
    const reused = await cpu.run<Result>(job);
    assert.equal(interactive.threadId, reused.threadId);
    blocked.release();
    assert.notEqual((await background).threadId, interactive.threadId);
  } finally {
    release(); blocked.release(); await loading; await background;
  }
});

test("CPU admission is bounded, queued cancellation frees capacity, and timeout replaces the worker", async (t) => {
  const cpu = createCpuExecutor({ concurrency: 1, maxQueued: 1, maxPreAdmitted: 1 });
  t.after(() => cpu.stop());
  const blocked = barrier();
  const active = cpu.run({ ...job, workerData: { gate: blocked.gate }, timeoutMs: 2000 });
  const timedOut = assert.rejects(active, /timed out/);
  await blocked.entered();
  const controller = new AbortController();
  const queued = cpu.run(job, controller.signal);
  const recovered = cpu.run<Result>({ ...job, preAdmitted: true });
  await assert.rejects(cpu.run(job), CpuExecutorBusyError);
  await assert.rejects(cpu.run({ ...job, preAdmitted: true }), CpuExecutorBusyError);
  controller.abort();
  await assert.rejects(queued, /cancelled/);
  await timedOut;
  assert.equal((await recovered).runs, 1);
  await cpu.stop();
  await assert.rejects(cpu.run(job), /stopping/);
});
