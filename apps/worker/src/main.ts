import { createPool } from "../../../src/storage/db";
import { createCpuExecutor } from "../../../src/platform/cpu-executor";
import { createProviders } from "../../shared/providers";
import { pruneAccessArtifacts } from "../../../src/modules/access/index";
import { pruneFeedArtifacts } from "../../../src/modules/feed/index";
import { pruneContentTranslations } from "../../../src/modules/content/index";
import { createCredentialVault, pruneCollectionJobs, purgeExpiredRawChunks, startWorker } from "../../../src/modules/collection/index";
import { authorizeScheduledSourceDispatch, startMonitorRefreshWorker } from "../../../src/modules/intelligence/index";
import { attachBatchToProjectInTx } from "../../../src/modules/projects/index";
import { createAnalyticsRuntime, createResearchTaskRuntime, pruneResearchArtifacts } from "../../../src/modules/research/index";

export async function main() {
  const pool = createPool(undefined, 2, "data");
  const control = createPool(undefined, 1, "control");
  const cpu = createCpuExecutor();
  const started: Array<() => Promise<void>> = [];
  let stopping: Promise<void> | undefined;
  const onError = (error: unknown) => console.error(error);
  const stop = () => stopping ??= (async () => {
    const deadline = setTimeout(() => process.exit(1), 150_000);
    deadline.unref();
    // Stop all dispatchers before waiting for any individual in-flight run.
    await Promise.all(started.map(close => close()));
    await cpu.stop();
    await Promise.all([pool.end(), control.end()]);
    clearTimeout(deadline);
  })();
  try {
    const vault = createCredentialVault(pool, process.env.SESSION_SECRET ?? "");
    await vault.reload();
    const providers = createProviders(vault);
    const analytics = createAnalyticsRuntime(pool,control,cpu,onError);
    analytics.start();
    started.push(() => analytics.stop());
    const research = createResearchTaskRuntime(pool, cpu, onError, control);
    research.start();
    started.push(() => research.stop());
    const monitors = startMonitorRefreshWorker(pool, providers, onError);
    started.push(() => monitors.stop());
    const collection = startWorker(pool, providers, onError, {
      cpuExecutor: cpu,
      controlPool: control,
      refreshCredentials: () => vault.reload(),
      onProjectBatchCommitted: attachBatchToProjectInTx,
      authorizeScheduledSourceDispatch,
      onSourceContentCommitted: () => monitors.wake(),
    });
    started.push(() => collection.stop());
    let cleanup: Promise<unknown> | undefined;
    const clean = () => {
      if (cleanup) return;
      cleanup = (async () => {
        await pruneCollectionJobs(pool);
        await purgeExpiredRawChunks(pool);
        await pruneResearchArtifacts(pool);
        await pruneAccessArtifacts(pool);
        await pruneFeedArtifacts(pool);
        await pruneContentTranslations(pool);
      })().catch(onError).finally(() => { cleanup = undefined; });
    };
    const timer = setInterval(clean, 60_000);
    timer.unref();
    started.push(async () => { clearInterval(timer); await cleanup; });
    clean();
    process.once("SIGTERM", () => { void stop().catch(onError); });
    process.once("SIGINT", () => { void stop().catch(onError); });
    console.log("SIFTLINE worker started");
  } catch (error) {
    await stop();
    throw error;
  }
}

if (require.main === module) void main().catch(error => { console.error(error); process.exitCode = 1; });
