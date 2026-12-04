import type { CollectedPage } from "../../connectors/shared/content-provider.interface";
import { AppError } from "../../shared/errors";
import { prepareContentBatch } from "../content/index";
import { prepareRawChunk } from "./raw-archive";

export type PreparePageJob = { items: CollectedPage["items"]; acceptedItems: CollectedPage["items"]; rawCapture: CollectedPage["rawCapture"] };
type PreparedContentBatch = ReturnType<typeof prepareContentBatch>;
export type PreparedPage = {
  batches: PreparedContentBatch[];
  raw: Awaited<ReturnType<typeof prepareRawChunk>> | null;
};
export type PreparePageReply = { ok: true; page: PreparedPage } | { ok: false; statusCode: number; message: string };

function prepareContentBatches(items: CollectedPage["items"]): PreparedContentBatch[] {
  if (items.length <= 1500 && Buffer.byteLength(JSON.stringify(items), "utf8") <= 10 * 1024 * 1024) {
    return [prepareContentBatch(items)];
  }
  const ordered = [...items.filter((item) => item.kind !== "comment"), ...items.filter((item) => item.kind === "comment")];
  const batches: PreparedContentBatch[] = [];
  let chunk: CollectedPage["items"] = [];
  let chunkBytes = 2;
  for (const item of ordered) {
    const itemBytes = Buffer.byteLength(JSON.stringify(item), "utf8") + 1;
    if (chunk.length > 0 && (chunk.length >= 1500 || chunkBytes + itemBytes > 10 * 1024 * 1024)) {
      batches.push(prepareContentBatch(chunk));
      chunk = [];
      chunkBytes = 2;
    }
    chunk.push(item);
    chunkBytes += itemBytes;
  }
  if (chunk.length > 0) batches.push(prepareContentBatch(chunk));
  return batches;
}

export async function prepareCollectedPage(job: PreparePageJob): Promise<PreparedPage> {
  const all = prepareContentBatches(job.items);
  return {
    batches: job.acceptedItems.length === job.items.length ? all
      : job.acceptedItems.length ? prepareContentBatches(job.acceptedItems) : [],
    raw: job.rawCapture ? await prepareRawChunk(job.rawCapture) : null,
  };
}

export async function runCpuJob(job: PreparePageJob): Promise<PreparePageReply> {
  try {
    return { ok: true, page: await prepareCollectedPage(job) };
  } catch (error) {
    return { ok: false, statusCode: error instanceof AppError ? error.statusCode : 500,
      message: error instanceof Error ? error.message : "Page preparation failed" };
  }
}
