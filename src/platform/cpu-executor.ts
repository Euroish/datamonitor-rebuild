import Piscina from "piscina";
import { join } from "node:path";
import { AppError } from "../shared/errors";

export class CpuExecutorBusyError extends AppError {
  constructor() { super(503, "CPU executor is busy"); }
}

export interface CpuJob<_T> {
  sourceEntry: string;
  compiledEntry: string;
  workerData: unknown;
  timeoutMs: number;
  signal?: AbortSignal;
  lane?: "interactive" | "background";
  preAdmitted?: boolean;
}

export interface CpuExecutor {
  run<T>(job: CpuJob<T>, signal?: AbortSignal): Promise<T>;
  stop(): Promise<void>;
}

export function createCpuExecutor(options: { concurrency?: number; maxQueued?: number; maxPreAdmitted?: number } = {}): CpuExecutor {
  const source = __filename.endsWith(".ts");
  const totalPools = options.concurrency === 1 ? 1 : 2;
  const pools = Array.from({ length: totalPools }, (_, poolIndex) => {
    const backgroundPool = totalPools === 1 || poolIndex === 1;
    return new Piscina({
      filename: join(process.cwd(), source ? "src/platform/cpu-worker.ts" : "dist/src/platform/cpu-worker.js"),
      name: "run",
      minThreads: 1,
      maxThreads: 1,
      idleTimeout: 60_000,
      execArgv: source ? ["--require", "tsx/cjs"] : [],
      resourceLimits: {
        maxOldGenerationSizeMb: backgroundPool ? 1024 : 384,
        maxYoungGenerationSizeMb: backgroundPool ? 64 : 32,
      },
    });
  });
  let stopping = false;
  let stopPromise: Promise<void> | undefined;
  let admitted = 0;
  let preAdmitted = 0;
  return {
    async run<T>(job: CpuJob<T>, outerSignal?: AbortSignal): Promise<T> {
      if (stopping) throw new AppError(503, "CPU executor is stopping");
      const signals = [outerSignal, job.signal].filter((s): s is AbortSignal => Boolean(s));
      const external = signals.length ? AbortSignal.any(signals) : undefined;
      if (external?.aborted) throw new AppError(499, "CPU work cancelled");
      if (admitted >= pools.length + (options.maxQueued ?? 2) &&
          (!job.preAdmitted || preAdmitted >= (options.maxPreAdmitted ?? 12))) throw new CpuExecutorBusyError();
      const pool = pools[job.lane === "background" && pools.length > 1 ? 1 : 0];
      const timeout = AbortSignal.timeout(job.timeoutMs);
      const signal = external ? AbortSignal.any([external, timeout]) : timeout;
      admitted++;
      if (job.preAdmitted) preAdmitted++;
      try {
        const result = await pool.run({
          entry: join(process.cwd(), source ? job.sourceEntry : job.compiledEntry), data: job.workerData,
        }, { signal }) as { value?: T; error?: { message: string; statusCode: number } };
        if (result.error) throw new AppError(result.error.statusCode, result.error.message);
        return result.value as T;
      } catch (error) {
        if (external?.aborted) throw new AppError(499, "CPU work cancelled");
        if (timeout.aborted) throw new AppError(503, "CPU work timed out");
        throw error;
      } finally {
        admitted--;
        if (job.preAdmitted) preAdmitted--;
      }
    },
    stop() {
      stopping = true;
      return stopPromise ??= Promise.all(pools.map(pool => pool.destroy())).then(() => undefined);
    },
  };
}
