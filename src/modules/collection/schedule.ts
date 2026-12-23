import { automaticProviders } from "./worker-capabilities";
import type { Pool } from "pg";
import { KAIX_SCHEDULED_COMMUNITY_POSTS } from "../../../packages/contracts/src/collection-budget";
import type { ContentProvider } from "../../connectors/shared/content-provider.interface";
import { notifyChannel } from "../../platform/pg-notify";
import { uncappedMonitorKeys } from "./purchase-budget";

// A budget override alone never opts a monitor into collecting threads.
export const threadMonitorKeys = (process.env.SOURCE_REDDIT_THREAD_MONITORS ?? "").split(",").filter(Boolean);

// Both versions of the managed community preset buy a single listing. A
// fixed-price staff purchase can read a deeper listing for the same USD cap.
export function kaixCommunityScanSize(input: {
  schedule: { pageSize?: number; maxPages?: number; overlapSeconds?: number };
  maxItems?: number; managed: boolean; fixedPriceStaff: boolean; providerCap: number;
}) {
  const { schedule, maxItems, managed, fixedPriceStaff, providerCap } = input;
  const preset = schedule.maxPages === 1 && (
    (schedule.pageSize === 50 && schedule.overlapSeconds === undefined) ||
    (schedule.pageSize === 100 && schedule.overlapSeconds === 3600));
  if (managed && fixedPriceStaff && preset && maxItems === undefined && providerCap >= KAIX_SCHEDULED_COMMUNITY_POSTS + 1) return KAIX_SCHEDULED_COMMUNITY_POSTS;
  return Math.min(schedule.pageSize ?? 25, maxItems ?? 100, providerCap);
}

// A scheduled radar scan may spend hours in the queue. Extend only an
// unstarted scan, retaining its lower bound and the configured catch-up cap.
// Never change a query associated with an upstream request or cursor.
export function delayedScanEnd(job: {
  purpose: string; operation: string; provider: string; request_count: number; pages_committed: number;
  checkpoint: unknown; from_at: Date; to_at: Date;
}, maxCatchupHours: number | undefined, now: number) {
  if (job.purpose !== "scheduled" || job.operation !== "radar" ||
      !["kaix", "twitterapis"].includes(job.provider) || job.request_count !== 0 ||
      job.pages_committed !== 0 || job.checkpoint != null || now - job.to_at.getTime() < 300_000) return null;
  const end = Math.min(now, job.from_at.getTime() + (maxCatchupHours ?? 48) * 3_600_000);
  return end > job.to_at.getTime() ? new Date(end) : null;
}

// An allowlisted source may have a separate purchase authority, but that
// never makes a bound monitor due ahead of its own clock.
const scheduleGate = `AND ((($2::uuid[] IS NULL OR (cs.id=ANY($2) AND cs.primary_provider=ANY($3::text[])))
          AND NOT EXISTS (SELECT 1 FROM intel_monitor_source bound WHERE bound.collection_source_id=cs.id))
          OR EXISTS (SELECT 1 FROM intel_monitor_source ms JOIN intel_monitor m ON m.id=ms.monitor_id
            WHERE ms.collection_source_id=cs.id AND m.enabled AND m.automatic_authorized
              AND ms.authorization_scope=jsonb_build_object('target',cs.target,'provider',cs.primary_provider)
              AND (CASE WHEN m.config->>'scheduleMode'='per_source' THEN ms.next_due_at ELSE m.next_due_at END IS NULL
                OR CASE WHEN m.config->>'scheduleMode'='per_source' THEN ms.next_due_at ELSE m.next_due_at END<=now())
              AND ($2::uuid[] IS NULL OR (cs.id=ANY($2) AND cs.primary_provider=ANY($3::text[]))
                OR NOT COALESCE((SELECT bp.batch_only FROM source_billing_price bp WHERE bp.provider=cs.primary_provider),false)
                OR EXISTS (SELECT 1 FROM source_purchase_batch pb JOIN source_billing_price bp ON bp.provider=pb.provider
                  WHERE pb.id=m.schedule_purchase_batch_id AND pb.provider=cs.primary_provider
                    AND (concat(m.id,'@',m.revision)=ANY($4::text[]) OR COALESCE((SELECT sum(COALESCE(r.actual,r.reserved)) FROM source_purchase_receipt r WHERE r.purchase_batch_id=pb.id),0)+bp.fixed_upper+
                      bp.resource_upper*(1+LEAST(COALESCE((cs.schedule->>'pageSize')::int,25),
                        COALESCE((cs.fetch_policy->>'maxItems')::int,100),pc.cap))<=pb.limit_usd))
                OR NOT EXISTS (SELECT 1 FROM source_collection_job prev
                  WHERE prev.collection_source_id=cs.id AND prev.purpose='scheduled' AND prev.status='cancelled'
                    AND prev.created_at>=m.updated_at))))`;

export async function scheduleDueSourcesOnce(pool: Pool, providers: ContentProvider[], sourceIds?: readonly string[]) {
  const limits = Object.fromEntries(
    providers
      .filter(({ capability }) => capability.enabled)
      .map(({ capability }) => [
        capability.provider,
        capability.requestResourceUpperBound ?? (capability.provider === "newsnow" ? 30 : 100),
      ]),
  );
  if (!Object.keys(limits).length) return { enqueuedCount: 0 };
  const result = await pool.query(
    `WITH provider_caps AS MATERIALIZED (
      SELECT key AS primary_provider, value::int AS cap
      FROM jsonb_each_text($1::jsonb)
    ), provider_costs AS MATERIALIZED (
      SELECT DISTINCT cs.primary_provider,
        CASE WHEN cs.primary_provider IN ('twitterapis','scrapebadger') THEN pc.cap ELSE LEAST(
          COALESCE((cs.schedule->>'pageSize')::int,25),
          COALESCE((cs.fetch_policy->>'maxItems')::int,100),
          pc.cap,
          CASE WHEN cs.primary_provider='feed' AND cs.last_checked_at IS NULL THEN 8
            WHEN cs.target->>'type'='post' AND cs.primary_provider IN ('kaix','red_crawler') THEN 50 END) + 1 END AS cost
      FROM collection_source cs
      JOIN provider_caps pc ON pc.primary_provider = cs.primary_provider
      WHERE cs.state='active' AND cs.delivery_mode='pull' AND NOT cs.automatic_collection_blocked
        AND cs.schedule @> '{"enabled":true}' AND cs.next_due_at<=now()
        ${scheduleGate}
    ), provider_readiness AS MATERIALIZED (
      SELECT primary_provider, cost, provider_ready_at(primary_provider, cost) <= now() AS is_ready
      FROM provider_costs
    ), due AS MATERIALIZED (
      SELECT cs.id,cs.primary_provider,cs.schedule,cs.next_due_at,cs.target,threads.plan,
        page.size AS page_size,
        CASE WHEN threads.plan IS NOT NULL THEN
          CASE WHEN EXISTS (SELECT 1 FROM source_collection_job prior WHERE prior.collection_source_id=cs.id
            AND prior.status='succeeded' AND prior.request_json->>'threadPlan'=threads.plan)
            THEN GREATEST(now()-interval '7 days',LEAST(cs.incremental_to-interval '5 minutes',now()-interval '24 hours'))
            ELSE now()-interval '7 days' END
        ELSE
        GREATEST(COALESCE(cs.incremental_to - make_interval(secs =>
          COALESCE((cs.schedule->>'overlapSeconds')::int,300)),
          now() - make_interval(hours => COALESCE((cs.schedule->>'initialLookbackHours')::int,24))),
          now() - CASE WHEN cs.incremental_to IS NULL
            THEN make_interval(hours => COALESCE((cs.schedule->>'initialLookbackHours')::int,24))
            WHEN cs.primary_provider IN ('feed','kaix','twitterapis') AND cs.schedule->>'maxCatchupHours' IS NULL
            THEN GREATEST(CASE WHEN cs.primary_provider='kaix' AND cs.target->>'type'='community'
              THEN interval '48 hours' ELSE interval '6 hours' END, make_interval(secs =>
              COALESCE((cs.schedule->>'intervalSeconds')::int,(cs.schedule->>'cadenceSeconds')::int,3600)
              + COALESCE((cs.schedule->>'overlapSeconds')::int,300) + 300))
            ELSE make_interval(hours => COALESCE((cs.schedule->>'maxCatchupHours')::int,6)) END) END AS from_at,
        now() AS to_at
      FROM collection_source cs
      JOIN provider_caps pc ON pc.primary_provider = cs.primary_provider
      LEFT JOIN LATERAL (
        SELECT concat(m.id,'@',m.revision) AS plan FROM intel_monitor_source ms JOIN intel_monitor m ON m.id=ms.monitor_id
        WHERE ms.collection_source_id=cs.id AND cs.primary_provider='kaix' AND cs.target->>'type'='community'
          AND cs.content_kind='post' AND m.enabled AND m.automatic_authorized AND m.schedule_purchase_batch_id IS NOT NULL
          AND ms.authorization_scope=jsonb_build_object('target',cs.target,'provider',cs.primary_provider)
          AND concat(m.id,'@',m.revision)=ANY($5::text[]) AND concat(m.id,'@',m.revision)=ANY($4::text[])
          AND NOT cs.fetch_policy ? 'maxItems'
          AND COALESCE(CASE WHEN m.config->>'scheduleMode'='per_source' THEN ms.next_due_at ELSE m.next_due_at END,now())<=now()
          AND EXISTS (SELECT FROM source_global_budget WHERE id='default' AND auto_hydration_enabled)
        ORDER BY m.id LIMIT 1
      ) threads ON true
      CROSS JOIN LATERAL (SELECT LEAST(
        COALESCE((cs.schedule->>'pageSize')::int,25),
        COALESCE((cs.fetch_policy->>'maxItems')::int,100),
        pc.cap,
        CASE WHEN cs.primary_provider='feed' AND cs.last_checked_at IS NULL THEN 8
          WHEN cs.target->>'type'='post' AND cs.primary_provider IN ('kaix','red_crawler') THEN 50 END) AS size) page
      JOIN provider_readiness pr ON pr.primary_provider = cs.primary_provider
        AND pr.cost = (CASE WHEN cs.primary_provider IN ('twitterapis','scrapebadger') THEN pc.cap ELSE page.size + 1 END)
      WHERE cs.state='active' AND cs.delivery_mode='pull' AND NOT cs.automatic_collection_blocked
        AND cs.schedule @> '{"enabled":true}' AND cs.next_due_at<=now() AND pr.is_ready
        ${scheduleGate}
        AND NOT EXISTS (SELECT 1 FROM source_collection_job j WHERE j.collection_source_id=cs.id
          AND j.status IN ('queued','retrying','running') AND j.operation<>'hydrate')
      ORDER BY cs.next_due_at,cs.id LIMIT 32 FOR UPDATE OF cs SKIP LOCKED
    ), enqueued AS (
      INSERT INTO source_collection_job(id,collection_source_id,status,purpose,operation,provider,from_at,to_at,
        page_size,max_pages,next_run_at,created_at,request_json)
      SELECT gen_random_uuid(),id,'queued','scheduled','radar',primary_provider,
        LEAST(from_at,to_at - interval '1 second'),to_at,page_size,
        CASE WHEN plan IS NULL THEN COALESCE((schedule->>'maxPages')::int,5) ELSE 2 END,
        now()+CASE WHEN primary_provider='twitterapis' THEN random()*interval '5 seconds' ELSE interval '0' END,now(),
        jsonb_build_object('scheduledFor',next_due_at) ||
          CASE WHEN plan IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('threadPlan',plan,
            'includeComments',true,'allThreads',true) END ||
          CASE WHEN target->>'type'='search' AND NULLIF(btrim(target->>'query'), '') IS NOT NULL
            THEN jsonb_build_object('researchKeyword', btrim(target->>'query'))
            WHEN target->>'type'='community' AND NOT target ? 'query' AND NULLIF(btrim(target->>'community'), '') IS NOT NULL
            THEN jsonb_build_object('researchCommunity', btrim(target->>'community'))
            ELSE '{}'::jsonb END
      FROM due RETURNING collection_source_id
    )
    UPDATE collection_source cs SET next_due_at=now() + make_interval(secs =>
      COALESCE((schedule->>'intervalSeconds')::int,(schedule->>'cadenceSeconds')::int,3600))
    FROM enqueued WHERE cs.id=enqueued.collection_source_id`,
    [limits, sourceIds ?? null, automaticProviders, uncappedMonitorKeys, threadMonitorKeys],
  );
  const enqueuedCount = result.rowCount ?? 0;
  if (enqueuedCount > 0) await notifyChannel(pool, "collection_jobs_ready");
  return { enqueuedCount };
}
