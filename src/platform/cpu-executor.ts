import { Worker } from "node:worker_threads";
import { join } from "node:path";
import { AppError } from "../shared/errors";

export class CpuExecutorBusyError extends AppError {
  constructor() {
    super(503, "CPU executor is busy");
  }
}

export interface CpuJob<_T> {
  sourceEntry: string;
  compiledEntry: string;
  workerData: unknown;
  timeoutMs: number;
  signal?: AbortSignal;
  lane?: "interactive" | "background";
  // Already-dispatched external work has a separately bounded queue.
  preAdmitted?: boolean;
}

export interface CpuExecutor {
  run<T>(job: CpuJob<T>, signal?: AbortSignal): Promise<T>;
  stop(): Promise<void>;
}

type PendingJob = {
  job: CpuJob<unknown>;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
  signal?: AbortSignal;
  removeAbort?: () => void;
};
type Slot = {
  worker: Worker;
  lane: "interactive" | "background";
  completed: number;
  pending?: PendingJob;
  finish?: (error?: Error, value?: unknown) => void;
};

export function createCpuExecutor(options: { concurrency?: number; maxQueued?: number; maxPreAdmitted?: number; recycleAfter?: number } = {}): CpuExecutor {
  const maxQueued = options.maxQueued ?? 2;
  const maxPreAdmitted = options.maxPreAdmitted ?? 12;
  const queue: PendingJob[] = [];
  const slots: Slot[] = [];
  const terminations = new Set<Promise<number>>();
  let stopping = false;
  let stopPromise: Promise<void> | undefined;

  const terminate = (worker: Worker) => {
    const done = worker.terminate();
    terminations.add(done);
    void done.finally(() => terminations.delete(done));
    return done;
  };

  const spawn = (lane: Slot["lane"]): Slot => {
    const source = __filename.endsWith(".ts");
    const entry = join(process.cwd(), source ? "src/platform/cpu-worker.ts" : "dist/src/platform/cpu-worker.js");
    const worker = source
      ? new Worker("require('tsx/cjs'); require(require('node:worker_threads').workerData)", { eval: true, workerData: entry,
          resourceLimits: { maxOldGenerationSizeMb: 384, maxYoungGenerationSizeMb: 32 } })
      : new Worker(entry, { resourceLimits: { maxOldGenerationSizeMb: 384, maxYoungGenerationSizeMb: 32 } });
    const slot: Slot = { worker, lane, completed: 0 };
    worker.on("message", (message: { value?: unknown; error?: { message: string; statusCode: number } }) => {
      slot.finish?.(message.error ? new AppError(message.error.statusCode, message.error.message) : undefined, message.value);
    });
    worker.on("error", (error: Error & { code?: string }) => {
      const failure = error.code === "ERR_WORKER_OUT_OF_MEMORY" ? new AppError(503, "CPU work memory limit exceeded") : error;
      if (slot.finish) slot.finish(failure);
      else if (!stopping) replace(slot);
    });
    worker.on("exit", (code) => {
      if (!slots.includes(slot) || stopping) return;
      if (slot.finish) slot.finish(new AppError(503, `CPU worker exited before responding (${code})`));
      else replace(slot);
    });
    worker.unref();
    return slot;
  };

  const replace = (slot: Slot) => {
    const index = slots.indexOf(slot);
    if (index < 0) return;
    slots.splice(index, 1);
    void terminate(slot.worker).then(() => {
      if (!stopping) { slots.splice(index, 0, spawn(slot.lane)); pump(); }
    });
  };

  const pump = () => {
    if (stopping) return;
    // Each lane gets first choice before idle capacity is shared.
    for (const preferredOnly of [true, false]) for (const slot of slots) {
      if (slot.pending) continue;
      const index = preferredOnly ? queue.findIndex(p => (p.job.lane ?? "interactive") === slot.lane) : 0;
      if (index < 0 || !queue.length) continue;
      const pending = queue.splice(index, 1)[0];
      pending.removeAbort?.();
      slot.pending = pending;
      slot.worker.ref();
      const timer = setTimeout(() => slot.finish?.(new AppError(503, "CPU work timed out")), pending.job.timeoutMs);
      const abort = () => slot.finish?.(new AppError(499, "CPU work cancelled"));
      slot.finish = (error, value) => {
        clearTimeout(timer);
        pending.signal?.removeEventListener("abort", abort);
        slot.finish = undefined;
        slot.pending = undefined;
        slot.completed++;
        slot.worker.unref();
        if (error) pending.reject(error); else pending.resolve(value);
        if (!stopping && (error || slot.completed >= (options.recycleAfter ?? 200))) replace(slot);
        pump();
      };
      pending.signal?.addEventListener("abort", abort, { once: true });
      if (pending.signal?.aborted) { abort(); continue; }
      try {
        slot.worker.postMessage({ entry: join(process.cwd(), __filename.endsWith(".ts") ? pending.job.sourceEntry : pending.job.compiledEntry), data: pending.job.workerData });
      } catch (error) { slot.finish(error as Error); }
    }
  };

  for (let i = 0; i < (options.concurrency ?? 2); i++) slots.push(spawn(i === 0 ? "interactive" : "background"));
  return {
    run<T>(job: CpuJob<T>, outerSignal?: AbortSignal): Promise<T> {
      if (stopping) return Promise.reject(new AppError(503, "CPU executor is stopping"));
      const signal = outerSignal && job.signal ? AbortSignal.any([outerSignal, job.signal]) : outerSignal ?? job.signal;
      if (signal?.aborted) return Promise.reject(new AppError(499, "CPU work cancelled"));
      if (slots.every(slot => slot.pending) && queue.length >= maxQueued) {
        if (!job.preAdmitted || queue.filter(p => p.job.preAdmitted).length >= maxPreAdmitted) {
          return Promise.reject(new CpuExecutorBusyError());
        }
      }
      return new Promise<T>((resolve, reject) => {
        const pending: PendingJob = { job, resolve: resolve as PendingJob["resolve"], reject, signal };
        const abort = () => {
          const index = queue.indexOf(pending);
          if (index < 0) return;
          queue.splice(index, 1);
          pending.removeAbort?.();
          reject(new AppError(499, "CPU work cancelled"));
        };
        signal?.addEventListener("abort", abort, { once: true });
        pending.removeAbort = () => signal?.removeEventListener("abort", abort);
        queue.push(pending);
        pump();
      });
    },
    stop() {
      if (stopPromise) return stopPromise;
      stopping = true;
      const error = new AppError(503, "CPU executor stopped");
      for (const pending of queue.splice(0)) { pending.removeAbort?.(); pending.reject(error); }
      for (const slot of slots) { slot.finish?.(error); void terminate(slot.worker); }
      stopPromise = Promise.all([...terminations]).then(() => undefined);
      return stopPromise;
    },
  };
}
