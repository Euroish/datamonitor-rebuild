import {
  accountEmailProvider,
  bootstrapOwner,
  mfaConfig,
  pruneAccessArtifacts,
} from "../../../src/modules/access/index";
import { pruneFeedArtifacts, startFeedTranslationPrewarmer } from "../../../src/modules/feed/index";
import {
  authorizeScheduledSourceDispatch,
  startMonitorRefreshWorker,
} from "../../../src/modules/intelligence/index";
import { attachBatchToProjectInTx } from "../../../src/modules/projects/index";
import { createCredentialVault, pruneCollectionJobs, purgeExpiredRawChunks, startWorker } from "../../../src/modules/collection/index";
import { pruneResearchArtifacts } from "../../../src/modules/research/index";
import { BlueskyAppViewContentConnector } from "../../../src/connectors/bluesky/bluesky-appview-content.connector";
import { createApifyFetch } from "../../../src/connectors/apify/apify-fetch";
import { resolveKaixConfig } from "../../../src/connectors/reddit/kaix.config";
import { KaixContentConnector } from "../../../src/connectors/reddit/kaix-content.connector";
import { redCrawler } from "../../../src/connectors/reddit/red-crawler";
import { webSource } from "../../../src/connectors/web/sources";
import { scrapeBadger } from "../../../src/connectors/x/scrapebadger";
import { twitterApis } from "../../../src/connectors/x/twitterapis";
import { createCpuExecutor } from "../../../src/platform/cpu-executor";
import { refreshBrowserActor } from "../../../src/modules/access/index";
import { createTranslatorFromEnv } from "../../../src/platform/text-translator";
import { createContentTranslationRuntime, pruneContentTranslations } from "../../../src/modules/content/index";
import { createPool } from "../../../src/storage/db";
import { buildApp } from "./app";

export async function main() {
  const origin = process.env.APP_ORIGIN ?? "http://localhost:3000";
  const localHttp =
    process.env.ALLOW_HTTP_DEV === "true" &&
    process.env.NODE_ENV !== "production";
  if (new URL(origin).protocol !== "https:" && !localHttp) {
    throw new Error("HTTPS APP_ORIGIN required; local testing needs ALLOW_HTTP_DEV=true");
  }
  const emailProvider = accountEmailProvider(process.env, origin);
  const mfa = mfaConfig(process.env);
  if (mfa && new URL(origin).protocol !== "https:") throw new Error("Administrator MFA requires HTTPS");
  const pool = createPool(undefined, 8);
  const workerPool = createPool(undefined, 4);
  const cpuExecutor = createCpuExecutor();
  const started: Array<() => Promise<void>> = [() => cpuExecutor.stop()];
  try {
    const sessionSecret = process.env.SESSION_SECRET ?? "";
    const authThrottleKey = process.env.AUTH_THROTTLE_KEY || undefined;
    if (authThrottleKey && (authThrottleKey.length < 32 || authThrottleKey === sessionSecret)) {
      throw new Error("AUTH_THROTTLE_KEY must be independent and at least 32 characters");
    }
    const vault = createCredentialVault(pool, sessionSecret);
    await vault.reload();
    const apifyFetch = createApifyFetch(process.env);
    const providers = [
      twitterApis(process.env, fetch, () => vault.getSecret("twitterapis")),
      scrapeBadger(process.env, fetch, () => vault.getSecret("scrapebadger")),
      webSource("newsnow"),
      webSource("feed"),
      redCrawler(process.env, apifyFetch, () => vault.getSecret("red_crawler")),
      new KaixContentConnector(
        {
          ...resolveKaixConfig(),
          getApiToken: () => vault.getSecret("kaix"),
        },
        apifyFetch,
      ),
      new BlueskyAppViewContentConnector({
        networkEnabled: process.env.SOURCE_NETWORK_ENABLED === "true",
      }),
    ];
    const strongerPasswords = process.env.AUTH_SCRYPT_V2_WRITE_ENABLED === "true";
    if (process.env.ADMIN_BOOTSTRAP_PASSWORD) {
      await bootstrapOwner(
        pool,
        process.env.ADMIN_BOOTSTRAP_PASSWORD,
        process.env.ADMIN_BOOTSTRAP_EMAIL,
        strongerPasswords,
      );
    }
    const translator = createContentTranslationRuntime(createTranslatorFromEnv(process.env), refreshBrowserActor);
    const app = await buildApp({
      pool,
      researchPool: workerPool,
      cpuExecutor,
      providers,
      translationRuntime: translator,
      credentialVault: vault,
      sessionSecret,
      strongerPasswords,
      authThrottleKey,
      mfa,
      origin,
      secureCookies: !localHttp,
      logger: true,
      trustedProxyAddress: process.env.TRUST_PROXY_ADDRESS,
      publicRead: process.env.PUBLIC_READ_ENABLED !== "false",
      publicRegistration:
        process.env.NODE_ENV !== "production" &&
        process.env.PUBLIC_REGISTRATION_ENABLED === "true",
      accountEmail: emailProvider
        ? {
            provider: emailProvider,
            publicRegistration: process.env.PUBLIC_REGISTRATION_ENABLED === "true",
          }
        : undefined,
    });
    started.push(() => app.close());
    await app.listen({
      host: process.env.HOST ?? "127.0.0.1",
      port: Number(process.env.PORT ?? 3000),
    });
    const monitorWorker = startMonitorRefreshWorker(
      workerPool, providers, (error) => app.log.error({ err: error }, "Monitor refresh failed"),
    );
    started.push(() => monitorWorker.stop());
    const translationPrewarmer = startFeedTranslationPrewarmer(
      workerPool,
      translator,
      (error) => app.log.error({ err: error }, "Feed translation prewarm failed"),
    );
    started.push(() => translationPrewarmer.stop());
    const worker = startWorker(
      workerPool,
      providers,
      (error) => app.log.error({ err: error }, "Collection worker failed"),
      {
        cpuExecutor,
        onProjectBatchCommitted: attachBatchToProjectInTx,
        authorizeScheduledSourceDispatch,
        onSourceContentCommitted: () => {
          monitorWorker.wake();
          translationPrewarmer.wake();
        },
      },
    );
    started.push(() => worker.stop());
    let sessionCleanupRun: Promise<void> | undefined;
    const sessionCleanup = setInterval(() => {
      if (sessionCleanupRun) return;
      sessionCleanupRun = Promise.all([
        pruneAccessArtifacts(workerPool).catch(() => app.log.error("Access challenge and session cleanup failed")),
        pruneFeedArtifacts(workerPool).catch(() => app.log.error("Feed seen/event artifact cleanup failed")),
        pruneContentTranslations(workerPool).catch(() => app.log.error("Translation cache cleanup failed")),
      ]).then(() => undefined).finally(() => { sessionCleanupRun = undefined; });
    }, 60 * 60 * 1000);
    sessionCleanup.unref();
    let rawCleanupRun: Promise<void> | undefined;
    const cleanRaw = () => {
      if (rawCleanupRun) return;
      rawCleanupRun = Promise.all([
        pruneCollectionJobs(workerPool).catch((error) => app.log.error({ err: error }, "Collection job cleanup failed")),
        purgeExpiredRawChunks(workerPool).catch((error) => app.log.error({ err: error }, "Raw archive cleanup failed")),
        pruneResearchArtifacts(workerPool).catch((error) => app.log.error({ err: error }, "Research artifact cleanup failed")),
      ])
        .then(() => undefined)
        .finally(() => { rawCleanupRun = undefined; });
    };
    cleanRaw();
    const rawCleanup = setInterval(cleanRaw, 60 * 1000);
    rawCleanup.unref();
    let stopping = false;
    const stop = async () => {
      if (stopping) return;
      stopping = true;
      const deadline = setTimeout(() => process.exit(1), 150_000);
      deadline.unref();
      clearInterval(sessionCleanup);
      clearInterval(rawCleanup);
      await Promise.all([app.close(), worker.stop(), monitorWorker.stop(), translationPrewarmer.stop(), sessionCleanupRun, rawCleanupRun]);
      await cpuExecutor.stop();
      await Promise.all([pool.end(), workerPool.end()]);
      clearTimeout(deadline);
    };
    process.once("SIGTERM", () => {
      void stop();
    });
    process.once("SIGINT", () => {
      void stop();
    });
  } catch (error) {
    for (const close of started.reverse()) await close().catch(() => {});
    await Promise.all([pool.end(), workerPool.end()]);
    throw error;
  }
}

if (require.main === module) {
  void main().catch((error) => {
    console.error(error instanceof Error ? error.message : "Startup failed");
    process.exitCode = 1;
  });
}
