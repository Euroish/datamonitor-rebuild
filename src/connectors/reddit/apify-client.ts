import { createHash } from "node:crypto";
import { ContentProviderError, type CollectContentPageRequest } from "../shared/content-provider.interface";
import type { KaixConfig } from "./kaix.config";

async function apify402Type(body: ReadableStream<Uint8Array> | null): Promise<unknown> {
  if (!body) return undefined;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    reader = body.getReader();
    const buffer = Buffer.alloc(4096);
    let bytes = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        const parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, bytes)));
        return parsed?.error?.type;
      }
      if (bytes + value.byteLength >= buffer.length) return undefined;
      buffer.set(value, bytes);
      bytes += value.byteLength;
    }
  } catch {
    return undefined;
  } finally {
    void reader?.cancel().catch(() => {});
    reader?.releaseLock();
  }
}

export function apifyExecutionSpec(actor: string, build: string | null, input: object, sourceRevision: number | null) {
  return { version: 1, actor, build, inputHash: createHash("sha256").update(JSON.stringify(input)).digest("hex"), sourceRevision };
}

/** Bounded Apify transport. Paid POSTs are never retried by the client. */
export class ApifyClient {
  constructor(private readonly config: KaixConfig, private readonly fetcher: typeof fetch) {}

  async run(options: {
    actor: string; build: string | null; input: object; sourceRevision: number | null;
    execution: NonNullable<CollectContentPageRequest["execution"]>; signal?: AbortSignal; deferDataset?: boolean;
  }) {
    const { execution, actor, build, input, signal } = options;
    const saved = execution.state && typeof execution.state === "object" && !Array.isArray(execution.state)
      ? execution.state : null;
    const oldId = saved?.runId;
    if (oldId != null && (typeof oldId !== "string" || !/^[A-Za-z0-9]{1,64}$/.test(oldId)))
      throw new ContentProviderError("Invalid Apify run receipt; inspect provider console", false);
    if (typeof oldId !== "string" && saved?.phase !== "starting")
      throw new ContentProviderError("Unresolved paid start; inspect provider console", false);
    const hasTerminalReceipt = saved?.phase === "reading" && typeof saved.datasetId === "string" && !!saved.datasetId;
    if (hasTerminalReceipt && saved?.remoteStatus != null && !["SUCCEEDED", "FAILED", "ABORTED", "TIMED-OUT"].includes(String(saved.remoteStatus)))
      throw new ContentProviderError("Invalid persisted Apify terminal status", false);
    let run: Record<string, unknown> | null;
    if (typeof oldId === "string" && hasTerminalReceipt) {
      run = { id: oldId, defaultDatasetId: saved?.datasetId, status: saved?.remoteStatus ?? "SUCCEEDED",
        buildId: saved?.runBuildId, buildNumber: saved?.runBuildNumber };
    } else {
      const start = typeof oldId !== "string";
      if (start) await execution.saveState({ phase: "starting", executionSpec: apifyExecutionSpec(
        actor, build, input, options.sourceRevision,
      ) });
      const url = new URL(start ? `https://api.apify.com/v2/acts/${actor}/runs` : `https://api.apify.com/v2/actor-runs/${oldId}`);
      if (start) url.search = new URLSearchParams({ ...(build ? { build } : {}), waitForFinish: "0", restartOnError: "false" }).toString();
      const response = await this.json(url, start ? { method: "POST", body: JSON.stringify(input) } : {},
        signal, start ? 65_000 : 20_000, start);
      const envelope = response && typeof response === "object" && !Array.isArray(response) ? response as Record<string, unknown> : null;
      run = envelope?.data && typeof envelope.data === "object" && !Array.isArray(envelope.data)
        ? envelope.data as Record<string, unknown> : null;
    }
    const runId = typeof run?.id === "string" ? run.id : null;
    const datasetId = typeof run?.defaultDatasetId === "string" ? run.defaultDatasetId : null;
    if (!runId || !datasetId || !/^[A-Za-z0-9]{1,64}$/.test(runId) || !/^[A-Za-z0-9]{1,64}$/.test(datasetId) ||
        (typeof oldId === "string" && oldId !== runId) || (saved?.datasetId && saved.datasetId !== datasetId))
      throw new ContentProviderError("Invalid Apify run receipt; inspect provider console", false);
    const actualBuild = {
      ...(typeof run?.buildId === "string" ? { runBuildId: run.buildId } : {}),
      ...(typeof run?.buildNumber === "string" ? { runBuildNumber: run.buildNumber } : {}),
    };
    const status = String(run?.status);
    if (!hasTerminalReceipt) await execution.saveState({ phase: "running", runId, datasetId, remoteStatus: status, ...actualBuild });
    if (["READY", "RUNNING", "TIMING-OUT", "ABORTING"].includes(status))
      return { kind: "pending" as const };
    if (!["SUCCEEDED", "FAILED", "ABORTED", "TIMED-OUT"].includes(status))
      throw new ContentProviderError(`Unrecognized Apify run status; inspect provider console`, false);
    const state = { phase: "reading" as const, runId, datasetId, remoteStatus: status, ...actualBuild };
    if (!hasTerminalReceipt) {
      await execution.saveState(state);
      if (options.deferDataset) return { kind: "pending" as const };
    }
    return { kind: "data" as const, runId, datasetId, state };
  }

  async json(url: URL, init: RequestInit, parent?: AbortSignal, timeoutMs = 20_000, isRunStart = false): Promise<unknown> {
    const signal = parent
      ? AbortSignal.any([parent, AbortSignal.timeout(timeoutMs)])
      : AbortSignal.timeout(timeoutMs);
    try {
      const response = await this.fetcher(url, {
        ...init, signal, redirect: "error",
        headers: {
          Authorization: `Bearer ${this.config.getApiToken?.() ?? this.config.apiToken}`,
          Accept: "application/json", "Content-Type": "application/json",
        },
      });
      if (!response.ok) {
        if (isRunStart && response.status === 402) {
          const errType = await apify402Type(response.body);
          if (errType === "actor-memory-limit-exceeded") {
            throw new ContentProviderError("Apify concurrent memory limit reached (actor-memory-limit-exceeded)", true, 25, 402,
              { confirmedPreStartRejection: true });
          }
          const billingRejected = errType === "monthly-usage-exceeded";
          throw new ContentProviderError(
            billingRejected ? "Apify HTTP 402 (monthly-usage-exceeded); check provider billing"
              : "Apify HTTP 402; paid start outcome unconfirmed, inspect provider console",
            false, 30, 402, { outcomeUnknown: !billingRejected },
          );
        }
        void response.body?.cancel().catch(() => {});
        throw new ContentProviderError(`Apify HTTP ${response.status}; check console before Retry (paid run may exist)`, false, 30, response.status);
      }
      const chunks: Uint8Array[] = [];
      let bytes = 0;
      const reader = response.body?.getReader();
      if (reader) try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          bytes += value.byteLength;
          if (bytes > 16 * 1024 * 1024) {
            await reader.cancel();
            throw new ContentProviderError("Apify response exceeds 16 MiB", false);
          }
          chunks.push(value);
        }
      } finally {
        reader.releaseLock();
      }
      return JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch (error) {
      if (error instanceof ContentProviderError) throw error;
      throw new ContentProviderError("Apify request interrupted or invalid JSON; check Apify console before Retry (paid run may exist)", !isRunStart);
    }
  }
}
