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
}

export interface CpuExecutor {
  run<T>(job: CpuJob<T> | (() => Promise<CpuJob<T>>)): Promise<T>;
  stop(): Promise<void>;
}

type PendingJob<T> = {
  job: CpuJob<T> | (() => Promise<CpuJob<T>>);
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
};

export function createCpuExecutor(options: { concurrency?: number; maxQueued?: number } = {}): CpuExecutor {
  const concurrency = Math.max(1, options.concurrency ?? 1);
  const maxQueued = Math.max(0, options.maxQueued ?? 2);
  const queue: PendingJob<unknown>[] = [];
  const activeWorkers = new Set<Worker>();
  let active = 0;
  let stopping = false;

  const pump = () => {
    while (!stopping && active < concurrency && queue.length > 0) {
      const pending = queue.shift()!;
      active++;
      void execute(pending.job).then(pending.resolve, pending.reject).finally(() => {
        active = Math.max(0, active - 1);
        pump();
      });
    }
  };

  const execute = async <T>(queued: CpuJob<T> | (() => Promise<CpuJob<T>>)): Promise<T> => {
    const job = typeof queued === "function" ? await queued() : queued;
    if (job.signal?.aborted) throw new AppError(499, "CPU work cancelled");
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
        job.signal?.addEventListener("abort", abortHandler, { once: true });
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
      if (abortHandler) job.signal?.removeEventListener("abort", abortHandler);
      activeWorkers.delete(worker);
      await worker.terminate();
    }
  };

  return {
    run<T>(job: CpuJob<T> | (() => Promise<CpuJob<T>>)): Promise<T> {
      if (stopping) return Promise.reject(new AppError(503, "CPU executor is stopping"));
      if (active >= concurrency && queue.length >= maxQueued) {
        return Promise.reject(new CpuExecutorBusyError());
      }
      return new Promise<T>((resolve, reject) => {
        queue.push({ job, resolve, reject } as PendingJob<unknown>);
        pump();
      });
    },
    async stop(): Promise<void> {
      if (stopping) return;
      stopping = true;
      const error = new AppError(503, "CPU executor stopped");
      for (const pending of queue.splice(0)) pending.reject(error);
      await Promise.all([...activeWorkers].map((worker) => worker.terminate()));
    },
  };
}
