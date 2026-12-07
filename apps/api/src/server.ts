import {
  accountEmailProvider,
  bootstrapOwner,
  mfaConfig,
} from "../../../src/modules/access/index";
import { startFeedTranslationPrewarmer } from "../../../src/modules/feed/index";
import { createCredentialVault } from "../../../src/modules/collection/index";
import { createProviders } from "../../shared/providers";
import { createDatabaseCpuExecutor } from "../../../src/modules/research/index";
import { refreshBrowserActor } from "../../../src/modules/access/index";
import { createTranslatorFromEnv } from "../../../src/platform/text-translator";
import { createContentTranslationRuntime } from "../../../src/modules/content/index";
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
  const pool = createPool(undefined, 6);
  const workerPool = createPool(undefined, 1);
  const cpuExecutor = createDatabaseCpuExecutor(pool);
  const started: Array<() => Promise<void>> = [() => cpuExecutor.stop()];
  try {
    const sessionSecret = process.env.SESSION_SECRET ?? "";
    const authThrottleKey = process.env.AUTH_THROTTLE_KEY || undefined;
    if (authThrottleKey && (authThrottleKey.length < 32 || authThrottleKey === sessionSecret)) {
      throw new Error("AUTH_THROTTLE_KEY must be independent and at least 32 characters");
    }
    const vault = createCredentialVault(pool, sessionSecret);
    await vault.reload();
    const providers = createProviders(vault);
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
      backgroundTasks: false,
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
    const translationPrewarmer = startFeedTranslationPrewarmer(workerPool, translator,
      error => app.log.error({ err: error }, "Feed translation prewarm failed"));
    started.push(() => translationPrewarmer.stop());
    let stopping = false;
    const stop = async () => {
      if (stopping) return;
      stopping = true;
      const deadline = setTimeout(() => process.exit(1), 150_000);
      deadline.unref();
      await Promise.all([app.close(), translationPrewarmer.stop()]);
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
