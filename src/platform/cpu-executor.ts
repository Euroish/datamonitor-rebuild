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
  memoryMb?: number;
  // Already-dispatched external work may wait in the separately bounded FIFO instead of being dropped.
  preAdmitted?: boolean;
}

export interface CpuExecutor {
  run<T>(job: CpuJob<T> | (() => Promise<CpuJob<T>>), signal?: AbortSignal): Promise<T>;
  stop(): Promise<void>;
}

type PendingJob<T> = {
  job: CpuJob<T> | (() => Promise<CpuJob<T>>);
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
  signal?: AbortSignal;
  removeQueueAbort?: () => void;
};

export function createCpuExecutor(options: { concurrency?: number; maxQueued?: number; maxPreAdmitted?: number } = {}): CpuExecutor {
  const concurrency = Math.max(1, options.concurrency ?? 1);
  const maxQueued = Math.max(0, options.maxQueued ?? 2);
  const maxPreAdmitted = Math.max(0, options.maxPreAdmitted ?? 12);
  const queue: PendingJob<unknown>[] = [];
  const activeWorkers = new Set<Worker>();
  const activeTasks = new Set<Promise<void>>();
  let active = 0;
  let stopping = false;
  let stopPromise: Promise<void> | undefined;

  const pump = () => {
    while (!stopping && active < concurrency && queue.length > 0) {
      const pending = queue.shift()!;
      pending.removeQueueAbort?.();
      active++;
      const task = execute(pending.job, pending.signal).then(pending.resolve, pending.reject).finally(() => {
        activeTasks.delete(task);
        active = Math.max(0, active - 1);
        pump();
      });
      activeTasks.add(task);
    }
  };

  const execute = async <T>(queued: CpuJob<T> | (() => Promise<CpuJob<T>>), outerSignal?: AbortSignal): Promise<T> => {
    const job = typeof queued === "function" ? await queued() : queued;
    if (stopping) throw new AppError(503, "CPU executor stopped");
    const signal = outerSignal && job.signal ? AbortSignal.any([outerSignal, job.signal]) : outerSignal ?? job.signal;
    if (signal?.aborted) throw new AppError(499, "CPU work cancelled");
    const resourceLimits = {
      maxOldGenerationSizeMb: job.memoryMb ?? 256,
      maxYoungGenerationSizeMb: 64,
    };
    const worker = __filename.endsWith(".ts")
      ? new Worker("require('tsx/cjs'); require(require('node:worker_threads').workerData.entry)", {
          eval: true,
          workerData: { ...(job.workerData as object), entry: join(process.cwd(), job.sourceEntry) },
          resourceLimits,
        })
      : new Worker(join(process.cwd(), job.compiledEntry), { workerData: job.workerData, resourceLimits });
    activeWorkers.add(worker);

    let timer: ReturnType<typeof setTimeout> | undefined;
    let abortHandler: (() => void) | undefined;
    try {
      return await new Promise<T>((resolve, reject) => {
        let settled = false;
        const finish = (fn: () => void) => {
          if (settled) return;
          settled = true;
          fn();
        };
        timer = setTimeout(() => finish(() => reject(new AppError(503, "CPU work timed out"))), job.timeoutMs);
        abortHandler = () => finish(() => reject(new AppError(499, "CPU work cancelled")));
        signal?.addEventListener("abort", abortHandler, { once: true });
        worker.once("message", (value) => finish(() => resolve(value as T)));
        worker.once("error", (error) => finish(() => {
          const code = (error as Error & { code?: string }).code;
          reject(code === "ERR_WORKER_OUT_OF_MEMORY"
            ? new AppError(503, "CPU work memory limit exceeded")
            : error);
        }));
        worker.once("exit", (code) => finish(() => reject(new AppError(503, `CPU worker exited before responding (${code})`))));
      });
    } finally {
      clearTimeout(timer);
      if (abortHandler) signal?.removeEventListener("abort", abortHandler);
      activeWorkers.delete(worker);
      await worker.terminate();
    }
  };

  return {
    run<T>(job: CpuJob<T> | (() => Promise<CpuJob<T>>), outerSignal?: AbortSignal): Promise<T> {
      if (stopping) return Promise.reject(new AppError(503, "CPU executor is stopping"));
      const signal = typeof job !== "function" && job.signal && outerSignal
        ? AbortSignal.any([job.signal, outerSignal]) : outerSignal ?? (typeof job !== "function" ? job.signal : undefined);
      if (signal?.aborted) return Promise.reject(new AppError(499, "CPU work cancelled"));
      if (active >= concurrency && queue.length >= maxQueued) {
        const admitted = typeof job !== "function" && job.preAdmitted &&
          queue.filter((pending) => typeof pending.job !== "function" && pending.job.preAdmitted).length < maxPreAdmitted;
        if (!admitted) return Promise.reject(new CpuExecutorBusyError());
      }
      return new Promise<T>((resolve, reject) => {
        const pending = { job, resolve, reject, signal } as PendingJob<unknown>;
        if (signal) {
          const abort = () => {
            const index = queue.indexOf(pending);
            if (index < 0) return;
            queue.splice(index, 1);
            pending.removeQueueAbort?.();
            reject(new AppError(499, "CPU work cancelled"));
          };
          signal.addEventListener("abort", abort, { once: true });
          pending.removeQueueAbort = () => signal.removeEventListener("abort", abort);
        }
        queue.push(pending);
        pump();
      });
    },
    stop(): Promise<void> {
      if (stopPromise) return stopPromise;
      stopping = true;
      const error = new AppError(503, "CPU executor stopped");
      for (const pending of queue.splice(0)) {
        pending.removeQueueAbort?.();
        pending.reject(error);
      }
      stopPromise = (async () => {
        await Promise.all([...activeWorkers].map((worker) => worker.terminate()));
        await Promise.all([...activeTasks]);
      })();
      return stopPromise;
    },
  };
}
