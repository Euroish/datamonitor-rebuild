import { threadId } from "node:worker_threads";

let runs = 0;
export function runCpuJob(job: { gate?: SharedArrayBuffer; fail?: boolean }) {
  runs++;
  if (job.gate) {
    const gate = new Int32Array(job.gate);
    Atomics.store(gate, 0, 1);
    Atomics.wait(gate, 1, 0);
  }
  if (job.fail) throw new Error("fixture failure");
  return { threadId, runs };
}
