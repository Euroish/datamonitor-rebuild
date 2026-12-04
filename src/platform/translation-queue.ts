import type { TextTranslator } from "./text-translator";
import { fail } from "../shared/errors";

export interface TranslationWork { key: string; text: string }
export type TranslationOutcome = { text: string } | { reason: "failed" | "timeout" };
interface Batch {
  user: string | null;
  ready: boolean;
  controller: AbortController;
  jobs: Job[];
  weight: number;
}
interface Job {
  key: string;
  text: string;
  bytes: number;
  createdAt: number;
  controller: AbortController;
  batches: Set<Batch>;
  running: boolean;
  done: boolean;
  promise: Promise<TranslationOutcome>;
  resolve: (value: TranslationOutcome) => void;
}

/** One process-local queue. It owns HTTP work and the complete validation/publication chain. */
export function createTranslationQueue(translator: TextTranslator) {
  const jobs = new Map<string, Job>();
  const runs = new Set<Promise<void>>();
  const httpRuns = new Set<Promise<void>>();
  const batches = new Set<Batch>();
  let bytes = 0;
  let active = 0;
  let prewarming = 0;
  let stopped = false;

  const finish = (job: Job, outcome: TranslationOutcome) => {
    if (job.done) return;
    job.done = true;
    job.resolve(outcome);
  };
  const discard = (job: Job) => {
    if (job.running || job.batches.size || jobs.get(job.key) !== job) return;
    jobs.delete(job.key);
    bytes -= job.bytes;
  };
  const pump = () => {
    if (stopped) return;
    while (active < 2) {
      const waiting = [...jobs.values()].filter(j => !j.running && !j.done && [...j.batches].some(b => b.ready));
      const interactive = waiting.find(j => [...j.batches].some(b => b.ready && b.user !== null));
      const userWaiting = [...batches].some(b => b.user !== null);
      const job = interactive ?? (!userWaiting && prewarming === 0 ? waiting[0] : undefined);
      if (!job) break;
      if (Date.now() - job.createdAt >= 10_000) { finish(job, { reason: "timeout" }); continue; }
      const background = !interactive;
      job.running = true;
      active++;
      if (background) prewarming++;
      const http = translator.translateTexts({ texts: [job.text], from: "en", to: "zh-CN", signal: job.controller.signal })
        .then(result => {
          if (!result[0]?.trim() || job.controller.signal.aborted) finish(job, { reason: "failed" });
          else finish(job, { text: result[0] });
        }, () => finish(job, { reason: "failed" }))
        .finally(() => {
          active--; job.running = false;
          if (background) prewarming--;
          httpRuns.delete(http); discard(job); pump();
        });
      httpRuns.add(http);
    }
  };

  return {
    get enabled() { return translator.enabled; },
    get provider() { return translator.provider; },
    pending(key: string) { return jobs.has(key); },
    stats() { return { entries: jobs.size, bytes, active, prewarming }; },
    submit(input: {
      user: string | null;
      work: TranslationWork[];
      validate: (signal: AbortSignal) => Promise<void>;
      publish: (results: Map<string, TranslationOutcome>, signal: AbortSignal) => Promise<void>;
    }): void {
      if (stopped) fail(503, "Translation is stopping");
      const unique = [...new Map(input.work.map(w => [w.key, w])).values()];
      if (input.work.length > 40 || input.work.reduce((n, w) => n + Buffer.byteLength(w.text), 0) > 64 * 1024 ||
          unique.some(w => Buffer.byteLength(w.text) > 4096)) fail(422, "Translation batch exceeds fragment limits");
      const held = [...batches].filter(b => b.user === input.user).reduce((n, b) => n + b.weight, 0);
      if (input.user !== null && held + input.work.length > 8) fail(429, "Translation user capacity exceeded; retry after 1 second", 1);
      const missing = unique.filter(w => !jobs.has(w.key));
      const addedBytes = missing.reduce((n, w) => n + Buffer.byteLength(w.text), 0);
      if (jobs.size + missing.length > 32 || bytes + addedBytes > 128 * 1024) fail(503, "Translation queue is full");
      if (!unique.length) return;
      const batch: Batch = { user: input.user, ready: false, controller: new AbortController(), jobs: [], weight: input.work.length };
      for (const work of unique) {
        let job = jobs.get(work.key);
        if (!job) {
          let resolve!: Job["resolve"];
          const promise = new Promise<TranslationOutcome>(r => { resolve = r; });
          job = { ...work, bytes: Buffer.byteLength(work.text), createdAt: Date.now(), controller: new AbortController(),
            batches: new Set(), running: false, done: false, promise, resolve };
          jobs.set(job.key, job);
          bytes += job.bytes;
        }
        job.batches.add(batch);
        batch.jobs.push(job);
      }
      batches.add(batch);
      const signal = batch.controller.signal;
      const detach = () => {
        if (!batches.has(batch)) return;
        for (const job of batch.jobs) {
          job.batches.delete(batch);
          if (!job.batches.size) {
            job.controller.abort();
            finish(job, { reason: "timeout" });
            discard(job);
          }
        }
        batches.delete(batch);
        pump();
      };
      const deadline = setTimeout(() => { batch.controller.abort(); detach(); }, 30_000);
      const waitDeadline = setTimeout(() => {
        for (const job of batch.jobs) if (!job.running) finish(job, { reason: "timeout" });
      }, 10_000);
      const run = (async () => {
        try {
          await input.validate(signal);
          signal.throwIfAborted();
          batch.ready = true;
          pump();
          const results = await Promise.all(batch.jobs.map(async j => [j.key, await j.promise] as const));
          signal.throwIfAborted();
          await input.publish(new Map(results), signal);
        } catch {
          // Domain revalidation failures never publish translations or affect analysis state.
        } finally {
          clearTimeout(deadline);
          clearTimeout(waitDeadline);
          detach();
        }
      })().finally(() => runs.delete(run));
      runs.add(run);
    },
    async stop() {
      stopped = true;
      for (const batch of batches) batch.controller.abort();
      for (const job of jobs.values()) { job.controller.abort(); finish(job, { reason: "timeout" }); }
      await Promise.all([...runs, ...httpRuns]);
    },
  };
}
export type TranslationQueue = ReturnType<typeof createTranslationQueue>;
