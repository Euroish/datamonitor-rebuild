import type {
  ContentProvider,
  ProviderCredentialVendor,
  ProviderExecutionMeta,
  TimeWindowFilterMode,
} from "../../connectors/shared/content-provider.interface";

/**
 * Single static registry of built-in provider execution/credential/capacity metadata.
 * Includes known providers even when disabled or retired so in-flight recovery,
 * slot accounting, and credential resolution never depend on `enabled=true`.
 *
 * Additional providers (such as test fixtures or new adapters) can declare
 * `provider.executionMeta` directly without modifying worker, jobs, or credentials.
 */
export interface RegisteredProviderMeta extends ProviderExecutionMeta {
  provider: string;
}

const BUILTIN_PROVIDER_META: Readonly<Record<string, ProviderExecutionMeta>> = {
  kaix: {
    executionFamily: "apify",
    credentialVendor: "apify",
    capacityGroup: "apify",
    supportsRunReconcile: true,
    deferDatasetRead: true,
    budgetedSocial: true,
    timeWindowFilterMode: "post_filter",
    primaryTargetCapped: false,
  },
  red_crawler: {
    executionFamily: "apify",
    credentialVendor: "apify",
    capacityGroup: "apify",
    supportsRunReconcile: true,
    deferDatasetRead: true,
    budgetedSocial: true,
    timeWindowFilterMode: "post_filter",
    primaryTargetCapped: false,
  },
  twitterapis: {
    executionFamily: "http_paged",
    credentialVendor: "twitterapis",
    capacityGroup: null,
    supportsRunReconcile: false,
    deferDatasetRead: false,
    budgetedSocial: true,
    timeWindowFilterMode: "native",
    primaryTargetCapped: true,
  },
  scrapebadger: {
    executionFamily: "http_paged",
    credentialVendor: "scrapebadger",
    capacityGroup: null,
    supportsRunReconcile: false,
    deferDatasetRead: false,
    budgetedSocial: true,
    timeWindowFilterMode: "native",
    primaryTargetCapped: true,
  },
  bluesky_appview: {
    executionFamily: "http_paged",
    credentialVendor: null,
    capacityGroup: null,
    supportsRunReconcile: false,
    deferDatasetRead: false,
    budgetedSocial: false,
    timeWindowFilterMode: "post_filter",
    primaryTargetCapped: true,
  },
  feed: {
    executionFamily: "feed",
    credentialVendor: null,
    capacityGroup: null,
    supportsRunReconcile: false,
    deferDatasetRead: false,
    budgetedSocial: false,
    timeWindowFilterMode: "post_filter",
    primaryTargetCapped: false,
  },
  newsnow: {
    executionFamily: "feed",
    credentialVendor: null,
    capacityGroup: null,
    supportsRunReconcile: false,
    deferDatasetRead: false,
    budgetedSocial: false,
    timeWindowFilterMode: "unsupported",
    primaryTargetCapped: false,
  },
  external_ingest: {
    executionFamily: "ingest",
    credentialVendor: null,
    capacityGroup: null,
    supportsRunReconcile: false,
    deferDatasetRead: false,
    budgetedSocial: false,
    timeWindowFilterMode: "unsupported",
    primaryTargetCapped: false,
  },
};

export function resolveProviderMeta(
  providerName: string,
  providers?: readonly ContentProvider[],
): ProviderExecutionMeta | undefined {
  const runtime = providers?.find((item) => item.capability.provider === providerName)?.executionMeta;
  return runtime ?? BUILTIN_PROVIDER_META[providerName];
}

export function listRegisteredProviders(
  providers?: readonly ContentProvider[],
): RegisteredProviderMeta[] {
  const merged = new Map<string, ProviderExecutionMeta>();
  for (const [name, meta] of Object.entries(BUILTIN_PROVIDER_META)) {
    merged.set(name, meta);
  }
  if (providers) {
    for (const provider of providers) {
      if (provider.executionMeta) {
        merged.set(provider.capability.provider, provider.executionMeta);
      }
    }
  }
  return [...merged.entries()].map(([provider, meta]) => ({ provider, ...meta }));
}

export function listApifyProviderNames(providers?: readonly ContentProvider[]): string[] {
  return listRegisteredProviders(providers)
    .filter((entry) => entry.capacityGroup === "apify" || entry.executionFamily === "apify")
    .map((entry) => entry.provider);
}

export function isApifyProvider(providerName: string, providers?: readonly ContentProvider[]): boolean {
  const meta = resolveProviderMeta(providerName, providers);
  return meta?.executionFamily === "apify" || meta?.capacityGroup === "apify";
}

export function providerSupportsRunReconcile(providerName: string, providers?: readonly ContentProvider[]): boolean {
  return Boolean(resolveProviderMeta(providerName, providers)?.supportsRunReconcile);
}

export function providerUsesDeferredDataset(providerName: string, providers?: readonly ContentProvider[]): boolean {
  return Boolean(resolveProviderMeta(providerName, providers)?.deferDatasetRead);
}

export function providerCredentialVendor(
  providerName: string,
  providers?: readonly ContentProvider[],
): ProviderCredentialVendor | null {
  if (providerName === "apify" || providerName === "twitterapis" || providerName === "scrapebadger") {
    return providerName;
  }
  return resolveProviderMeta(providerName, providers)?.credentialVendor ?? null;
}

export function listConnectorsByCredentialVendor(
  vendor: ProviderCredentialVendor,
  providers?: readonly ContentProvider[],
): string[] {
  return listRegisteredProviders(providers)
    .filter((entry) => entry.credentialVendor === vendor)
    .map((entry) => entry.provider);
}

export function listCredentialedProviders(providers?: readonly ContentProvider[]): string[] {
  return listRegisteredProviders(providers)
    .filter((entry) => entry.credentialVendor !== null)
    .map((entry) => entry.provider);
}

export function listBudgetedSocialProviders(providers?: readonly ContentProvider[]): string[] {
  return listRegisteredProviders(providers)
    .filter((entry) => entry.budgetedSocial)
    .map((entry) => entry.provider);
}

export function providerTimeWindowFilterMode(
  providerName: string,
  providers?: readonly ContentProvider[],
): TimeWindowFilterMode {
  return resolveProviderMeta(providerName, providers)?.timeWindowFilterMode ?? "unsupported";
}

export function providerCapsPrimaryTargets(
  providerName: string,
  providers?: readonly ContentProvider[],
): boolean {
  return Boolean(resolveProviderMeta(providerName, providers)?.primaryTargetCapped);
}
