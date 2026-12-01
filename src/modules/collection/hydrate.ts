import { createHash, randomUUID } from "node:crypto";
import type { Static } from "@sinclair/typebox";
import type { PoolClient } from "pg";
import type { Actor } from "../../../packages/contracts/src/access";
import type { Hydrate } from "../../../packages/contracts/src/collection";
import { viewerCollectionDemand } from "../../../packages/contracts/src/collection-budget";
import type { Filter } from "../../../packages/contracts/src/content";
import type { ContentProvider } from "../../connectors/shared/content-provider.interface";
import { fail } from "../../shared/errors";
import { findHydratableRedditPosts, type BatchMembership } from "../content/index";
import { contentVisibility } from "./batches";
import { admitViewerCollection } from "./policy";

export function supportsHydration(provider: ContentProvider, limit: number): boolean {
  const capability = provider.capability;
  return capability.enabled && capability.platform === "reddit" && capability.targetTypes.includes("post") &&
    capability.contentKinds.includes("comment") && (capability.provider !== "red_crawler" || limit <= 50);
}

// All manual posts are locked in a stable order. Automatic selection never
// waits while holding a source lock, avoiding a source/project lock cycle.
async function lockHydrationPosts(client: PoolClient, postIds: string[]) {
  for (const postId of [...new Set(postIds)].sort()) {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('reddit-hydration:' || $1, 0))", [postId]);
  }
}

export async function tryReserveHydrationPost(
  client: PoolClient, postId: string, current?: { jobId: string; stagedCreatedAt?: Date },
): Promise<boolean> {
  const { rows: [lock] } = await client.query<{ acquired: boolean }>(
    "SELECT pg_try_advisory_xact_lock(hashtextextended('reddit-hydration:' || $1, 0)) AS acquired", [postId],
  );
  if (!lock.acquired) return false;
  const { rowCount } = await client.query(
    `SELECT 1 FROM source_collection_job WHERE ($2::uuid IS NULL OR id<>$2)
     AND (status IN ('queued','running','retrying') OR provider_state->>'phase' IN ('starting','unknown','running','reading'))
     AND ((operation='hydrate' AND request_json->>'postId'=$1)
       OR (provider='kaix' AND purpose='collect' AND checkpoint->>'phase'='hydrate_comments' AND checkpoint->'postIds' ? $1
         AND ($3::timestamptz IS NULL OR provider_state->>'runId' IS NOT NULL
           OR provider_state->>'phase' IN ('starting','unknown','running','reading') OR (created_at,id)<($3::timestamptz,$2::uuid))))
     LIMIT 1`,
    [postId, current?.jobId ?? null, current?.stagedCreatedAt ?? null],
  );
  return !rowCount;
}

export async function enqueueHydration(
  client: PoolClient,
  providers: ContentProvider[],
  actor: Actor,
  input: { sourceId: string; postId: string; provider: string; limit: number; nextRunAt?: Date;
    requestKey?: string; payloadHash?: string; projectId?: string; monitorId?: string },
): Promise<{ status: "enqueued"; jobId: string } | { status: "busy" }> {
  if (!(await tryReserveHydrationPost(client, input.postId))) return { status: "busy" };
  if (!providers.some((provider) => provider.capability.provider === input.provider && supportsHydration(provider, input.limit))) {
    fail(422, "Comment collection provider is unavailable");
  }
  const request = { postId: input.postId, includeComments: true, maxCommentsPerPost: input.limit,
    ...(input.projectId ? { projectId: input.projectId } : {}),
    ...(input.monitorId ? { autoMonitorId: input.monitorId } : {}) };
  await admitViewerCollection(client, actor, {
    provider: input.provider, sourceId: input.sourceId, limit: input.limit,
    resources: viewerCollectionDemand(input.provider, "post", input.limit, request, true).resources,
    includeComments: true, maxCommentsPerPost: input.limit,
  });
  const id = randomUUID();
  await client.query(
    `INSERT INTO source_collection_job(id,collection_source_id,status,purpose,operation,provider,from_at,to_at,
       page_size,max_pages,next_run_at,created_at,request_key,payload_hash,request_json,requested_by_user_id,requested_by_client_kind)
     VALUES($1,$2,'queued','manual','hydrate',$3,NOW()-interval '1 second',NOW(),$4,1,COALESCE($5::timestamptz,NOW()),NOW(),$6,$7,$8,$9,$10)`,
    [id, input.sourceId, input.provider, input.limit, input.nextRunAt ?? null, input.requestKey ?? null,
      input.payloadHash ?? null, request, actor.userId, actor.clientKind],
  );
  return { status: "enqueued", jobId: id };
}

export async function enqueueHydrationForScope(
  client: PoolClient,
  actor: Actor,
  providers: ContentProvider[],
  scope: { projectId: string; sourceIds: string[]; filter: Filter; batchMembership?: BatchMembership },
  key: string,
  input: Static<typeof Hydrate>,
) {
  const ids = [...input.contentIds].sort();
  const hash = createHash("sha256").update(JSON.stringify([ids, input.maxCommentsPerPost])).digest("hex");
  const requestKey = `hydrate:${scope.projectId}:${key}`;
  const existing = (
    await client.query<{ id: string; payload_hash: string; collection_source_id: string;
      requested_by_user_id: string | null; requested_by_client_kind: string | null }>(
      "SELECT id,payload_hash,collection_source_id,requested_by_user_id,requested_by_client_kind FROM source_collection_job WHERE operation='hydrate' AND request_key=$1 ORDER BY id",
      [requestKey],
    )
  ).rows;
  if (existing.length) {
    if (!existing.every((job) => scope.sourceIds.includes(job.collection_source_id))) {
      fail(404, "Collection job not found");
    }
    if (existing.some(job => job.requested_by_client_kind !== actor.clientKind ||
        job.requested_by_user_id !== (actor.userId ?? null)) || existing[0].payload_hash !== hash) {
      fail(409, "Idempotency key already used with different posts");
    }
    return { jobIds: existing.map((job) => job.id), created: false };
  }
  const roots = await findHydratableRedditPosts(
    client,
    actor,
    { sourceIds: scope.sourceIds, filter: scope.filter, batchMembership: scope.batchMembership ?? contentVisibility(actor) },
    ids,
    providers.filter((provider) => supportsHydration(provider, input.maxCommentsPerPost)).map(({ capability }) => capability.provider),
  );
  if (roots.length !== ids.length) {
    fail(422, "Select Reddit root posts with an active source and an available comment provider in this project");
  }
  await lockHydrationPosts(client, roots.map((root) => root.external_id));
  const jobIds: string[] = [];
  for (const root of roots) {
    const result = await enqueueHydration(client, providers, actor, {
      sourceId: root.source_id, postId: root.external_id, provider: root.provider, limit: input.maxCommentsPerPost,
      requestKey, payloadHash: hash, ...(scope.batchMembership ? { projectId: scope.projectId } : {}),
    });
    if (result.status === "busy") fail(409, "A hydration for this post is already active or awaiting recovery");
    jobIds.push(result.jobId);
  }
  return { jobIds, created: true };
}
