import { randomUUID } from "node:crypto";
import type { Static } from "@sinclair/typebox";
import type { FastifyInstance } from "fastify";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import type { Pool, PoolClient } from "pg";
import type { Actor } from "../../../packages/contracts/src/access";
import { ParamsId } from "../../../packages/contracts/src/common";
import {
  SourcePreview,
  UserRssPreviewInput,
  UserRssSubscribeInput,
  UserRssSubscribeResponse,
  UserRssSubscription,
  UserRssSubscriptionList,
  UserRssSubscriptionPatch,
  type UserRssSubscriptionDto,
} from "../../../packages/contracts/src/collection";
import type { ContentProvider } from "../../connectors/shared/content-provider.interface";
import { httpsUrl } from "../../connectors/web/http";
import { notifyChannel } from "../../platform/pg-notify";
import { fail } from "../../shared/errors";
import { transaction } from "../../storage/db";
import { runBoundedSourcePreview } from "./config";
import { audit } from "./sql";

const GUEST_USER_ID = "00000000-0000-0000-0000-000000000000";
const DEFAULT_USER_CUSTOM_RSS_LIMIT = 30;
const TRACKING_QUERY_PARAMS = new Set([
  "fbclid",
  "gclid",
  "mc_cid",
  "mc_eid",
  "ref",
  "ref_src",
  "spm",
]);

export function userCustomRssLimit(configured = process.env.USER_CUSTOM_RSS_LIMIT): number {
  const parsed = Number(configured);
  if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_USER_CUSTOM_RSS_LIMIT;
  return Math.min(100, Math.floor(parsed));
}

function assertAuthenticatedUser(actor: Actor): string {
  if (!actor.userId || actor.userId === GUEST_USER_ID) {
    fail(401, "Sign in to manage custom RSS subscriptions");
  }
  return actor.userId;
}

/**
 * Canonicalizes a public HTTPS RSS/Atom URL for deduplicated shared crawling.
 * Strips fragments, default :443 port, tracking query parameters, and redundant trailing slashes.
 */
export function normalizeRssFeedUrl(raw: string): { canonicalUrl: string; normalizedKey: string } {
  const parsed = httpsUrl(raw.trim());
  if (!parsed) fail(422, "Enter a valid public HTTPS feed URL");
  parsed.hash = "";
  parsed.hostname = parsed.hostname.toLowerCase();
  if (parsed.port === "443") parsed.port = "";

  const keptParams: Array<[string, string]> = [];
  for (const [key, value] of parsed.searchParams.entries()) {
    const lower = key.toLowerCase();
    if (lower.startsWith("utm_") || TRACKING_QUERY_PARAMS.has(lower)) continue;
    keptParams.push([key, value]);
  }
  keptParams.sort(([a, av], [b, bv]) => a.localeCompare(b) || av.localeCompare(bv));
  parsed.search = "";
  for (const [k, v] of keptParams) parsed.searchParams.append(k, v);

  if (parsed.pathname.length > 1) {
    parsed.pathname = parsed.pathname.replace(/\/+$/, "") || "/";
  }
  const canonicalUrl = parsed.href;
  const normalizedKey = canonicalUrl.toLowerCase().replace(/\/+$/, "");
  return { canonicalUrl, normalizedKey };
}

function defaultLabelFromUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.replace(/^www\./i, "");
    const tail = u.pathname.replace(/^\/+|\/+$/g, "");
    return tail ? `${host}/${tail}`.slice(0, 100) : host.slice(0, 100);
  } catch {
    return "Custom RSS Feed";
  }
}

function mapSubscriptionRow(row: import("pg").QueryResultRow): UserRssSubscriptionDto {
  const url = typeof row.target?.url === "string" ? row.target.url : String(row.normalized_feed_url ?? "");
  return {
    id: row.id,
    sourceId: row.collection_source_id,
    url,
    label: row.custom_label ?? row.source_label,
    customLabel: row.custom_label ?? null,
    sourceGroup: row.source_group ?? null,
    locale: row.locale ?? null,
    state: row.state,
    lastSuccessAt: row.last_success_at instanceof Date ? row.last_success_at.toISOString() : null,
    subscriberManaged: Boolean(row.user_managed),
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function buildQuota(used: number, limit: number) {
  return { used, limit, remaining: Math.max(0, limit - used) };
}

async function querySubscriptionById(
  db: Pool | PoolClient,
  userId: string,
  subscriptionId: string,
): Promise<UserRssSubscriptionDto | undefined> {
  const { rows: [row] } = await db.query(
    `SELECT sub.id, sub.collection_source_id, sub.custom_label, sub.created_at, sub.updated_at,
            cs.label AS source_label, cs.target, cs.normalized_feed_url, cs.source_group,
            cs.locale, cs.state, cs.last_success_at, cs.user_managed
     FROM user_source_subscription sub
     JOIN collection_source cs ON cs.id = sub.collection_source_id
     WHERE sub.id = $1 AND sub.user_id = $2`,
    [subscriptionId, userId],
  );
  return row ? mapSubscriptionRow(row) : undefined;
}

export async function listUserRssSubscriptions(
  pool: Pool,
  actor: Actor,
  limit = userCustomRssLimit(),
): Promise<Static<typeof UserRssSubscriptionList>> {
  const userId = assertAuthenticatedUser(actor);
  const { rows } = await pool.query(
    `SELECT sub.id, sub.collection_source_id, sub.custom_label, sub.created_at, sub.updated_at,
            cs.label AS source_label, cs.target, cs.normalized_feed_url, cs.source_group,
            cs.locale, cs.state, cs.last_success_at, cs.user_managed
     FROM user_source_subscription sub
     JOIN collection_source cs ON cs.id = sub.collection_source_id
     WHERE sub.user_id = $1
     ORDER BY sub.created_at DESC, sub.id`,
    [userId],
  );
  const items = rows.map(mapSubscriptionRow);
  return { items, quota: buildQuota(items.length, limit) };
}

export async function subscribeUserRss(
  pool: Pool,
  actor: Actor,
  providers: ContentProvider[],
  input: Static<typeof UserRssSubscribeInput>,
  limit = userCustomRssLimit(),
): Promise<Static<typeof UserRssSubscribeResponse>> {
  const userId = assertAuthenticatedUser(actor);
  const feedProvider = providers.find((p) => p.capability.provider === "feed" && p.capability.platform === "web");
  if (!feedProvider) fail(503, "RSS feed provider is unavailable");

  const { canonicalUrl, normalizedKey } = normalizeRssFeedUrl(input.url);
  // Enforce provider-level allowlist / validation rules identically to admin RSS sources.
  const validatedTarget = feedProvider.normalizeTarget({ type: "feed", url: canonicalUrl }, "article");
  const customLabel = input.label?.trim() || null;
  const fallbackLabel = customLabel ?? defaultLabelFromUrl(canonicalUrl);

  const outcome = await transaction(pool, async (client) => {
    // Serialize per-user quota checks AND shared-URL creation to eliminate TOCTOU races.
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`user_rss_sub:${userId}`]);
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`shared_rss_url:${normalizedKey}`]);

    const { rows: existingSources } = await client.query<{
      id: string;
      state: string;
      user_managed: boolean;
      normalized_feed_url: string | null;
    }>(
      `SELECT id, state, user_managed, normalized_feed_url
       FROM collection_source
       WHERE primary_provider = 'feed'
         AND state <> 'archived'
         AND (normalized_feed_url = $1 OR LOWER(REGEXP_REPLACE(SPLIT_PART(target->>'url', '#', 1), '/+$', '')) = $1)
       ORDER BY created_at ASC, id ASC
       LIMIT 1
       FOR UPDATE`,
      [normalizedKey],
    );

    let sourceId = existingSources[0]?.id;
    let sharedSourceReused = Boolean(sourceId);
    let wakeWorker = false;

    if (sourceId) {
      const existing = existingSources[0];
      const existingSub = (
        await client.query<{ id: string }>(
          "SELECT id FROM user_source_subscription WHERE user_id = $1 AND collection_source_id = $2 FOR UPDATE",
          [userId, sourceId],
        )
      ).rows[0];

      if (existingSub) {
        if (customLabel !== null) {
          await client.query(
            "UPDATE user_source_subscription SET custom_label = $2, updated_at = NOW() WHERE id = $1",
            [existingSub.id, customLabel],
          );
        }
        const used = Number(
          (await client.query<{ cnt: string }>("SELECT COUNT(*)::text AS cnt FROM user_source_subscription WHERE user_id = $1", [userId])).rows[0]?.cnt ?? 0,
        );
        const subscription = (await querySubscriptionById(client, userId, existingSub.id))!;
        return { subscription, sharedSourceReused: true, alreadySubscribed: true, quota: buildQuota(used, limit), wakeWorker: false };
      }

      // Check per-user quota before attaching a new subscription.
      const usedBefore = Number(
        (await client.query<{ cnt: string }>("SELECT COUNT(*)::text AS cnt FROM user_source_subscription WHERE user_id = $1", [userId])).rows[0]?.cnt ?? 0,
      );
      if (usedBefore >= limit) {
        fail(409, `Custom RSS subscription limit reached (${limit})`);
      }

      // Reactivate a previously orphaned user-managed source if paused; never touch admin/built-in source state.
      if (existing.user_managed && existing.state === "paused") {
        await client.query(
          `UPDATE collection_source
           SET state = 'active',
               normalized_feed_url = COALESCE(normalized_feed_url, $2),
               schedule = jsonb_set(COALESCE(schedule, '{"intervalSeconds":3600}'::jsonb), '{enabled}', 'true'::jsonb, true),
               next_due_at = NOW(),
               revision = revision + 1,
               updated_at = NOW()
           WHERE id = $1`,
          [sourceId, normalizedKey],
        );
        wakeWorker = true;
      } else if (!existing.normalized_feed_url) {
        await client.query(
          "UPDATE collection_source SET normalized_feed_url = $2 WHERE id = $1 AND normalized_feed_url IS NULL",
          [sourceId, normalizedKey],
        );
      }
    } else {
      const usedBefore = Number(
        (await client.query<{ cnt: string }>("SELECT COUNT(*)::text AS cnt FROM user_source_subscription WHERE user_id = $1", [userId])).rows[0]?.cnt ?? 0,
      );
      if (usedBefore >= limit) {
        fail(409, `Custom RSS subscription limit reached (${limit})`);
      }

      sourceId = randomUUID();
      sharedSourceReused = false;
      wakeWorker = true;
      const inserted = await client.query(
        `INSERT INTO collection_source(
           id, platform_id, primary_provider, label, target, content_kind, delivery_mode,
           fallback_provider, created_at, updated_at, schedule, next_due_at, tier,
           owner_entity_id, source_group, tags, locale, fetch_policy, feed_lane,
           quality_grade, usage_domain, monitor_managed, user_managed, normalized_feed_url
         )
         SELECT $1, id, 'feed', $2, $3::jsonb, 'article', 'pull',
                NULL, NOW(), NOW(), '{"enabled":true,"intervalSeconds":3600}'::jsonb, NOW(), 'T2',
                NULL, $4, ARRAY['custom-rss']::text[], $5, '{}'::jsonb, 'news',
                NULL, 'feed', FALSE, TRUE, $6
         FROM source WHERE code = 'web'
         RETURNING id`,
        [
          sourceId,
          fallbackLabel,
          JSON.stringify(validatedTarget),
          input.sourceGroup ?? null,
          input.locale ?? null,
          normalizedKey,
        ],
      );
      if (!inserted.rowCount) fail(500, "Web platform source record is missing");
    }

    const subId = randomUUID();
    await client.query(
      `INSERT INTO user_source_subscription(id, user_id, collection_source_id, custom_label, created_at, updated_at)
       VALUES ($1, $2, $3, $4, NOW(), NOW())`,
      [subId, userId, sourceId, customLabel],
    );
    await audit(client, actor, "source.subscription.create", sourceId);
    const usedAfter = Number(
      (await client.query<{ cnt: string }>("SELECT COUNT(*)::text AS cnt FROM user_source_subscription WHERE user_id = $1", [userId])).rows[0]?.cnt ?? 0,
    );
    const subscription = (await querySubscriptionById(client, userId, subId))!;
    return { subscription, sharedSourceReused, alreadySubscribed: false, quota: buildQuota(usedAfter, limit), wakeWorker };
  });

  if (outcome.wakeWorker && feedProvider.capability.enabled) {
    await notifyChannel(pool, "collection_jobs_ready");
  }

  return {
    subscription: outcome.subscription,
    sharedSourceReused: outcome.sharedSourceReused,
    alreadySubscribed: outcome.alreadySubscribed,
    quota: outcome.quota,
  };
}

export async function updateUserRssSubscription(
  pool: Pool,
  actor: Actor,
  subscriptionId: string,
  patch: Static<typeof UserRssSubscriptionPatch>,
): Promise<UserRssSubscriptionDto> {
  const userId = assertAuthenticatedUser(actor);
  const nextLabel = patch.customLabel === null ? null : patch.customLabel.trim();
  if (patch.customLabel !== null && !nextLabel) fail(422, "Custom label cannot be blank");
  const { rowCount } = await pool.query(
    "UPDATE user_source_subscription SET custom_label = $3, updated_at = NOW() WHERE id = $1 AND user_id = $2",
    [subscriptionId, userId, nextLabel],
  );
  if (!rowCount) fail(404, "Subscription not found");
  const updated = await querySubscriptionById(pool, userId, subscriptionId);
  if (!updated) fail(404, "Subscription not found");
  return updated;
}

export async function unsubscribeUserRss(
  pool: Pool,
  actor: Actor,
  subscriptionId: string,
  limit = userCustomRssLimit(),
): Promise<{ deleted: true; sourcePaused: boolean; quota: ReturnType<typeof buildQuota> }> {
  const userId = assertAuthenticatedUser(actor);
  return transaction(pool, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`user_rss_sub:${userId}`]);
    const { rows: [previewSub] } = await client.query<{
      collection_source_id: string;
      normalized_feed_url: string | null;
    }>(
      `SELECT sub.collection_source_id, cs.normalized_feed_url
       FROM user_source_subscription sub
       JOIN collection_source cs ON cs.id = sub.collection_source_id
       WHERE sub.id = $1 AND sub.user_id = $2`,
      [subscriptionId, userId],
    );
    if (!previewSub) fail(404, "Subscription not found");
    if (previewSub.normalized_feed_url) {
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`shared_rss_url:${previewSub.normalized_feed_url}`]);
    }
    const { rows: [sub] } = await client.query<{
      id: string;
      collection_source_id: string;
      user_managed: boolean;
      state: string;
    }>(
      `SELECT sub.id, sub.collection_source_id, cs.user_managed, cs.state
       FROM user_source_subscription sub
       JOIN collection_source cs ON cs.id = sub.collection_source_id
       WHERE sub.id = $1 AND sub.user_id = $2
       FOR UPDATE OF cs`,
      [subscriptionId, userId],
    );
    if (!sub) fail(404, "Subscription not found");
    await client.query("DELETE FROM user_source_subscription WHERE id = $1 AND user_id = $2", [subscriptionId, userId]);

    let sourcePaused = false;
    if (sub.user_managed && sub.state === "active") {
      const remaining = Number(
        (await client.query<{ cnt: string }>(
          "SELECT COUNT(*)::text AS cnt FROM user_source_subscription WHERE collection_source_id = $1",
          [sub.collection_source_id],
        )).rows[0]?.cnt ?? 0,
      );
      if (remaining === 0) {
        await client.query(
          `UPDATE collection_source
           SET state = 'paused',
               schedule = jsonb_set(COALESCE(schedule, '{}'::jsonb), '{enabled}', 'false'::jsonb, true),
               next_due_at = NULL,
               revision = revision + 1,
               updated_at = NOW()
           WHERE id = $1 AND user_managed = TRUE`,
          [sub.collection_source_id],
        );
        sourcePaused = true;
      }
    }

    await audit(client, actor, "source.subscription.delete", sub.collection_source_id);
    const used = Number(
      (await client.query<{ cnt: string }>("SELECT COUNT(*)::text AS cnt FROM user_source_subscription WHERE user_id = $1", [userId])).rows[0]?.cnt ?? 0,
    );
    return { deleted: true as const, sourcePaused, quota: buildQuota(used, limit) };
  });
}

export function subscriptionRoutes(app: FastifyInstance, pool: Pool, providers: ContentProvider[]) {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();

  api.get(
    "/v1/sources/subscriptions",
    {
      config: { auth: { access: "authenticated" } },
      schema: { response: { 200: UserRssSubscriptionList } },
    },
    (request) => listUserRssSubscriptions(pool, request.actor!),
  );

  api.post(
    "/v1/sources/subscriptions/preview",
    {
      config: {
        rateLimit: { max: 10, timeWindow: "1 minute" },
        auth: { access: "viewer_write" },
      },
      schema: { body: UserRssPreviewInput, response: { 200: SourcePreview } },
    },
    async (request, reply) => {
      const userId = assertAuthenticatedUser(request.actor!);
      const { canonicalUrl } = normalizeRssFeedUrl(request.body.url);
      const result = await runBoundedSourcePreview(
        providers,
        {
          platform: "web",
          primaryProvider: "feed",
          deliveryMode: "pull",
          contentKind: "article",
          label: defaultLabelFromUrl(canonicalUrl),
          target: { type: "feed", url: canonicalUrl },
          feedLane: "news",
        },
        userId,
      );
      if ("busy" in result) {
        reply.header("Retry-After", "3");
        fail(429, "Another feed preview is in progress; retry shortly");
      }
      return result;
    },
  );

  api.post(
    "/v1/sources/subscriptions",
    {
      config: {
        rateLimit: { max: 45, timeWindow: "1 minute" },
        auth: { access: "viewer_write" },
      },
      schema: { body: UserRssSubscribeInput, response: { 200: UserRssSubscribeResponse } },
    },
    (request) => subscribeUserRss(pool, request.actor!, providers, request.body),
  );

  api.patch(
    "/v1/sources/subscriptions/:id",
    {
      config: { auth: { access: "viewer_write" } },
      schema: { params: ParamsId, body: UserRssSubscriptionPatch, response: { 200: UserRssSubscription } },
    },
    (request) => updateUserRssSubscription(pool, request.actor!, request.params.id, request.body),
  );

  api.delete(
    "/v1/sources/subscriptions/:id",
    {
      config: { auth: { access: "viewer_write" } },
      schema: { params: ParamsId },
    },
    (request) => unsubscribeUserRss(pool, request.actor!, request.params.id),
  );
}
