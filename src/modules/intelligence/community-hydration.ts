import type { Pool } from "pg";
import type { ContentProvider } from "../../connectors/shared/content-provider.interface";
import { transaction } from "../../storage/db";
import { tryLockUsers } from "../access/index";
import { enqueueAutomaticCommunityHydration, tryLockCollectionSource, tryLockSocialDispatchBudget } from "../collection/index";

export async function hydrateHotCommunityPost(pool: Pool, providers: ContentProvider[], sourceId: string, pendingOnly = false) {
  return transaction(pool, async (client) => {
    // Never wait while holding a source or monitor lock: lifecycle edits and
    // scheduled dispatch acquire these same rows in different transactions.
    // Preserve canonical lock order: collection_source -> app_user -> socialDispatchBudget (728419,3) -> intel_monitor.
    if (!(await tryLockCollectionSource(client, sourceId))) return true;
    let deferred = false;
    const filter = `ms.collection_source_id=$1 AND m.kind='community_bundle' AND m.enabled
      AND (NOT $2::boolean OR ms.hydration_revision < cs.discovery_revision)`;
    const expected = (await client.query<{ id: string; owner_user_id: string }>(
      `SELECT m.id, m.owner_user_id FROM intel_monitor_source ms JOIN intel_monitor m ON m.id=ms.monitor_id
       JOIN collection_source cs ON cs.id=ms.collection_source_id WHERE ${filter} ORDER BY m.id`, [sourceId, pendingOnly],
    )).rows;
    if (!expected.length) return false;
    if (!(await tryLockUsers(client, expected.map((row) => row.owner_user_id))) || !(await tryLockSocialDispatchBudget(client))) {
      return true;
    }
    const { rows } = await client.query<{ id: string; daily_item_budget: number | null; owner_user_id: string; discovery_revision: string }>(
      `SELECT m.id, m.daily_item_budget, m.owner_user_id, cs.discovery_revision::text
       FROM intel_monitor_source ms JOIN intel_monitor m ON m.id=ms.monitor_id
       JOIN collection_source cs ON cs.id=ms.collection_source_id
       WHERE ${filter} ORDER BY m.id FOR UPDATE OF m, ms SKIP LOCKED`,
      [sourceId, pendingOnly],
    );
    if (rows.length !== expected.length || rows.some((row, i) => row.id !== expected[i].id)) return true;
    for (const monitor of rows) {
      const result = await enqueueAutomaticCommunityHydration(client, providers, {
        sourceId,
        monitorId: monitor.id,
        dailyItemBudget: monitor.daily_item_budget,
        ownerUserId: monitor.owner_user_id,
      });
      if (result.status === "deferred") {
        deferred = true;
        continue;
      }
      await client.query(
        `UPDATE intel_monitor_source SET hydration_revision=GREATEST(hydration_revision,$3::bigint)
         WHERE monitor_id=$1 AND collection_source_id=$2`,
        [monitor.id, sourceId, monitor.discovery_revision],
      );
      if (result.status === "enqueued") {
        await client.query(
          `INSERT INTO intel_monitor_usage(monitor_id, day, requests, resources_reserved)
           VALUES($1, (NOW() AT TIME ZONE 'UTC')::date, 1, $2)
           ON CONFLICT (monitor_id, day) DO UPDATE SET
             requests=intel_monitor_usage.requests+1,
             resources_reserved=intel_monitor_usage.resources_reserved+$2`,
          [monitor.id, result.resources],
        );
        break;
      }
    }
    return deferred;
  });
}
