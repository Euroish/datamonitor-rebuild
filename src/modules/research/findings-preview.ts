import type { Pool } from "pg";
import type { Actor } from "../../../packages/contracts/src/access";
import type { AdhocResearchScopeRequest } from "../../../packages/contracts/src/research";
import { transaction } from "../../storage/db";
import { refreshBrowserActor, refreshMachineReadActor } from "../access/index";
import { configureResearchSampleRead, resolveResearchSampleContext, type ResearchSampleSource } from "./sample-snapshot";
import { buildScopedSql } from "./scope";
import { withResearchRead } from "./read-gate";
import { latestDiscoveryTask } from "./tasks";

export async function previewDeepDiscovery(pool: Pool, actor: Actor, source: ResearchSampleSource,
  scope: AdhocResearchScopeRequest = {}, signal?: AbortSignal) {
  const statistics = await withResearchRead(readSignal => transaction(pool, async client => {
    await configureResearchSampleRead(client);
    const currentActor = actor.clientKind === "browser" ? await refreshBrowserActor(client, actor) : await refreshMachineReadActor(client, actor);
    const ctx = await resolveResearchSampleContext(client, currentActor, source, scope);
    const sql = buildScopedSql(currentActor, ctx, { contentProjection: "c.id,p.code AS platform,c.has_text" });
    const { rows: [row] } = await client.query<{ total: number; available: number; latest: Date | null }>(
      `${sql.cteSql} SELECT COUNT(*)::int AS total,COUNT(*) FILTER(WHERE has_text)::int AS available,
        (SELECT MAX(d.last_fetched_at) FROM dedup_content c JOIN content_discovery d ON d.content_id=c.id
          JOIN collection_source cs ON cs.id=d.collection_source_id WHERE ${sql.discoverySql}) AS latest FROM dedup_content`, sql.values);
    return { totalScopedCount: row.total, availableTextCount: row.available, latestStoredAt: row.latest?.toISOString() ?? null };
  }, readSignal), signal);
  const reusableTask = await latestDiscoveryTask(pool, actor, source, scope, signal);
  return { ...statistics, reusableTask, methodVersion: "unified-discovery-needs-v1",
    freshness: { staleAfterHours: 24, needsCollection: !statistics.availableTextCount || statistics.latestStoredAt === null || Date.now() - Date.parse(statistics.latestStoredAt) > 86_400_000 },
    collection: { previewPath: "/v1/research/collection-plans/preview", collectPath: "/v1/research/collection-plans/collect",
      requiresConfirmation: true, automaticCollection: false },
    analysis: { taskType: "discovery", coldStart: "submit_async_task" } };
}
