import { readFileSync } from "node:fs";
import { createPool } from "../../../src/storage/db";
import { createCpuExecutor } from "../../../src/platform/cpu-executor";
import { createProviders } from "../../shared/providers";
import { refreshBrowserActor, pruneAccessArtifacts } from "../../../src/modules/access/index";
import { startFeedTranslationPrewarmer, pruneFeedArtifacts } from "../../../src/modules/feed/index";
import { createContentTranslationRuntime, startContentTranslationWorker, pruneContentTranslations } from "../../../src/modules/content/index";
import { contentVisibility, createCredentialVault, pruneCollectionJobs, purgeExpiredRawChunks, refreshApifySettlements, startWorker } from "../../../src/modules/collection/index";
import { startPrecomputedWorker, authorizeScheduledSourceDispatch, startMonitorRefreshWorker } from "../../../src/modules/intelligence/index";
import { attachBatchToProjectInTx } from "../../../src/modules/projects/index";
import { buildPrecomputedAnalysis, validateResearchTranslationReference, createAnalyticsRuntime, createResearchTaskRuntime, pruneResearchArtifacts } from "../../../src/modules/research/index";

import { createTranslatorFromEnv } from '../../../src/platform/text-translator';

export async function main() {
  // One heavy query may overlap page commits and the worker's short dispatch transactions.
  const pool = createPool(undefined, 12, "data");
  const control = createPool(undefined, 2, "control");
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
    const translations=createContentTranslationRuntime(createTranslatorFromEnv(),refreshBrowserActor,undefined,
      {visibility:contentVisibility,validateResearch:validateResearchTranslationReference});
    const translationWorker=startContentTranslationWorker(pool,translations,onError);
    started.push(()=>translationWorker.stop());
    const prewarmer=startFeedTranslationPrewarmer(pool,translations,onError);
    started.push(()=>prewarmer.stop());
    const analytics = createAnalyticsRuntime(pool,control,cpu,onError);
    analytics.start();
    started.push(() => analytics.stop());
    const research = createResearchTaskRuntime(pool, cpu, onError, control);
    research.start();
    started.push(() => research.stop());
    const precomputed=startPrecomputedWorker(pool,(db,actor,scope,key,signal)=>buildPrecomputedAnalysis(db,actor,scope,key,cpu,signal),onError);
    started.push(()=>precomputed.stop());
    const automaticCollectionEnabled = process.env.SOURCE_AUTOMATIC_COLLECTION_ENABLED === "true";
    const automaticSourceIds = (process.env.SOURCE_AUTOMATIC_SOURCE_IDS ?? "").split(",").map(id => id.trim()).filter(Boolean);
    // Current automatic comment hydration uses paid Reddit providers.
    const monitors = startMonitorRefreshWorker(pool, providers, onError, automaticCollectionEnabled);
    started.push(() => monitors.stop());
    const collection = startWorker(pool, providers, onError, {
      cpuExecutor: cpu,
      controlPool: control,
      automaticCollectionEnabled, automaticSourceIds,
      scheduledKaixKey: process.env.SOURCE_SCHEDULED_KAIX_KEY_FILE
        ? readFileSync(process.env.SOURCE_SCHEDULED_KAIX_KEY_FILE, "utf8").trim() : undefined,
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
        await refreshApifySettlements(pool);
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
