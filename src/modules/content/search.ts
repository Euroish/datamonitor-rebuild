import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type { Actor } from "../../../packages/contracts/src/access";
import type { QueryExpression } from "../../../packages/contracts/src/analytics-scope";
import type { Filter } from "../../../packages/contracts/src/content";
import { fail } from "../../shared/errors";
import { personalBatchSql, researchJobJoinSql } from "../../shared/research-history";
import { stripHtmlToPlainText } from "../../shared/text/html";

// Public legacy projections contain canonical fields, so any monitor or open
// discovery must embargo the entire canonical item, not just that discovery.
export function legacyPublicContentBoundary(column: "c.id" | "d.content_id" | "o.content_id") {
  return `NOT EXISTS (SELECT 1 FROM content_discovery public_d JOIN collection_source public_cs ON public_cs.id=public_d.collection_source_id WHERE public_d.content_id=${column} AND (public_cs.feed_lane='monitor_only' OR EXISTS (SELECT 1 FROM intel_open_topic_source ots WHERE ots.collection_source_id=public_cs.id)))`;
}

export interface BatchMembership {
  contains: (bind: (value: unknown) => string, column: "c.id" | "d.content_id" | "o.content_id") => string;
}

export type ContentVisibilityResolver = (
  actor: Actor,
  options?: { publicOnly?: boolean },
) => BatchMembership;

export type ScopedFilterInput = Filter & {
  researchId?: string;
  excludeContentIds?: string[];
  excludeThreadRoots?: string[];
  excludeAuthors?: string[];
  propagationMode?: "all" | "original_and_quotes" | "independent_only";
};

export interface ContentScope {
  id: string;
  revision: number;
  source_ids: string[];
  filter: Filter;
  thread_aware: boolean;
  include_push_in_trends: boolean;
  batchMembership?: BatchMembership;
}

export type ContentScopeResolver = (
  db: Pool | PoolClient,
  actor: Actor,
  projectId: string,
) => Promise<ContentScope>;

export const MAX_INDEXED_BODY_CHARS = 1500;

export function normalizePublicSearchText(value: string) {
  return value.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
}

export function publicSearchDocument(
  title: string | null,
  text: string | null,
  indexedAt: string,
) {
  const normalizedTitle = normalizePublicSearchText(stripHtmlToPlainText(title ?? ""));
  const rawBody = normalizePublicSearchText(stripHtmlToPlainText(text ?? ""));
  const normalizedText =
    rawBody.length <= MAX_INDEXED_BODY_CHARS
      ? rawBody
      : Array.from(rawBody).slice(0, MAX_INDEXED_BODY_CHARS).join("");
  return {
    normalizedTitle,
    normalizedText,
    textPresent: text !== null,
    fingerprint: createHash("sha256")
      .update(JSON.stringify([2, normalizedTitle, normalizedText, text !== null]))
      .digest("hex"),
    indexedAt,
  };
}

export function escapeLike(value: string) {
  return value.replace(/[\\%_]/g, "\\$&");
}

function buildTextPredicate(
  raw: string,
  searchScope: Filter["searchScope"],
  bind: (value: unknown) => string,
  fullText = false,
) {
  const term = normalizePublicSearchText(raw);
  if (!term || /[\u0000-\u001f]/u.test(term)) {
    fail(422, "Search terms cannot be empty or contain controls");
  }
  const pair = term.match(/[\p{L}\p{N}]{2}/u)?.[0];
  if (!pair) fail(422, "Search terms need at least two consecutive letters or digits");
  const pattern = bind(`%${escapeLike(term)}%`);
  if(fullText) {
    const fields=searchScope==='title'?['c.title']:searchScope==='text'?['c.body_text']:['c.title','c.body_text'];
    return '('+fields.map(field=>`lower(regexp_replace(normalize(COALESCE(${field},''),NFKC),'[[:space:]]+',' ','g')) LIKE ${pattern}`).join(' OR ')+')';
  }
  const phrase = `doc.search_text LIKE ${pattern}`;
  const bigram = /[\p{L}\p{N}]{3}/u.test(term)
    ? null
    : `public_search_bigrams(doc.search_text) @> ARRAY[${bind(pair)}::text]`;
  const candidate = bigram ? `(${bigram} AND ${phrase})` : phrase;
  const selected =
    searchScope === "title"
      ? "substring(doc.search_text FROM 1 FOR doc.title_length)"
      : searchScope === "text"
        ? "substring(doc.search_text FROM doc.title_length+2)"
        : null;
  return selected ? `(${candidate} AND ${selected} LIKE ${pattern})` : candidate;
}

export function compileQueryExpression(node: QueryExpression, bind: (value: unknown) => string, fullText = false): string {
  let leaves = 0;
  const compile = (n: QueryExpression, depth: number): string => {
    if (depth > 8) fail(422, "Query expression exceeds 8 levels");
    if (n.op === "not") return `NOT (${compile(n.arg, depth + 1)})`;
    if ("args" in n) {
      if (!n.args.length) fail(422, "Boolean query requires operands");
      return `(${n.args.map(child => compile(child, depth + 1)).join(n.op === "and" ? " AND " : " OR ")})`;
    }
    if (++leaves > 64) fail(422, "Query expression exceeds 64 leaves");
    const fields = n.fields ?? ["title", "body"];
    if (!fields.length) fail(422, "Query expression requires fields");
    return `(${fields.map(field => buildTextPredicate(n.value, field === "title" ? "title" : "text", bind, fullText)).join(" OR ")})`;
  };
  return compile(node, 1);
}

function buildSignalPredicate(signal: NonNullable<Filter["signal"]>, discoveryExpr: string) {
  const metric = (key: string) => `(latest.metrics->>'${key}')::numeric`;
  const qualifies =
    signal === "discussion"
      ? `(p.code='reddit' AND ${metric("reddit.num_comments")}>=10 OR p.code='x' AND ${metric("x.replies")}>=5)`
      : `(p.code='reddit' AND ${metric("reddit.score")} IS NOT NULL AND ${metric("reddit.num_comments")}>=GREATEST(${metric("reddit.score")},1))`;
  const observed = `EXISTS (SELECT 1 FROM (
        SELECT DISTINCT ON (o.collection_source_id,o.provider) o.metrics FROM content_observation o
        WHERE o.content_id=c.id AND EXISTS (SELECT 1 FROM content_discovery d JOIN collection_source cs ON cs.id=d.collection_source_id
          WHERE ${discoveryExpr} AND d.collection_source_id=o.collection_source_id)
        ORDER BY o.collection_source_id,o.provider,o.source_observed_at DESC NULLS LAST,o.fetched_at DESC,o.id DESC
      ) latest WHERE ${qualifies})`;
  return signal === "pain"
    ? `(doc.search_text ~ '(frustrat|doesn.t work|broken|pain point|workaround|不好用|报错|卡住|痛点)' OR ${observed})`
    : observed;
}

function normalizeCommunityName(raw: string) {
  return raw.trim().replace(/^r\//i, "").toLowerCase();
}

function applyScopeFilter(
  filter: ScopedFilterInput,
  bind: (value: unknown) => string,
  discoveryExpr: string,
  firstSeen: string,
  where: string[],
  fullText = false,
): boolean {
  let needsSearchDocument = false;
  if (filter.platform) where.push(`p.code=${bind(filter.platform)}`);
  if (filter.platforms !== undefined) where.push(`p.code=ANY(${bind(filter.platforms)}::text[])`);
  if (filter.kind) where.push(`c.kind=${bind(filter.kind)}`);
  if (filter.kinds !== undefined) where.push(`c.kind=ANY(${bind(filter.kinds)}::text[])`);
  if (filter.availableOnly) where.push("c.availability='available'");
  if (filter.flair) where.push(`c.platform_details->>'flair'=${bind(filter.flair)}`);
  if (filter.community) where.push(`c.community_name=${bind(normalizeCommunityName(filter.community))}`);
  if (filter.communities !== undefined) {
    where.push(`c.community_name=ANY(${bind(filter.communities.map(normalizeCommunityName))}::text[])`);
  }
  if (filter.language) where.push(`c.language=${bind(filter.language)}`);
  if (filter.languages !== undefined) where.push(`c.language=ANY(${bind(filter.languages)}::text[])`);
  if (filter.hasMedia !== undefined) {
    where.push(filter.hasMedia ? "jsonb_array_length(c.content_media)>0" : "jsonb_array_length(c.content_media)=0");
  }
  const tsCol = filter.timeBasis === "collected" ? firstSeen
    : filter.timeBasis === "published_at_or_first_seen" ? `COALESCE(c.created_at_source,${firstSeen})` : "c.created_at_source";
  if (filter.from) where.push(`${tsCol}>=${bind(filter.from)}::timestamptz`);
  if (filter.utcDays) where.push(`to_char(${tsCol} AT TIME ZONE 'UTC','YYYY-MM-DD')=ANY(${bind(filter.utcDays.split(","))}::text[])`);
  if (filter.to) where.push(`${tsCol}<${bind(filter.to)}::timestamptz`);
  if (filter.from && filter.to && Date.parse(filter.from) >= Date.parse(filter.to)) {
    fail(422, "from must precede to");
  }
  const pred = (raw: string) => {
    if(!fullText) needsSearchDocument = true;
    return buildTextPredicate(raw, filter.searchScope, bind, fullText);
  };
  if (filter.query) where.push(pred(filter.query));
  if (filter.expression) {
    if(!fullText) needsSearchDocument = true;
    where.push(compileQueryExpression(filter.expression, bind, fullText));
  }
  if (filter.domains) where.push(`c.external_domain=ANY(${bind(filter.domains)}::text[])`);
  if (filter.authors) where.push(`(${filter.authors.length ? filter.authors.map(author => {
    if (!author.id && !author.handle) fail(422, "Author requires id or handle");
    return `(p.code=${bind(author.platform)}${author.id ? ` AND c.author_external_id=${bind(author.id)}` : ""}${author.handle ? ` AND c.author_handle=${bind(author.handle)}` : ""})`;
  }).join(" OR ") : "FALSE"})`);
  for (const [key, column] of [["minScore", "metric_score"], ["minLikes", "metric_likes"], ["minNativeComments", "metric_comments"]] as const) {
    if (filter[key] !== undefined) where.push(`(c.${column}>=${bind(filter[key])}${filter.metricMissing === "include" ? ` OR c.${column} IS NULL` : ""})`);
  }
  if (filter.anyTerms?.length) where.push(`(${filter.anyTerms.map(pred).join(" OR ")})`);
  for (const term of filter.allTerms ?? []) where.push(pred(term));
  for (const term of filter.exclusions ?? []) where.push(`NOT (${pred(term)})`);
  if (filter.signal) {
    if (filter.signal === "pain") needsSearchDocument = true;
    where.push(buildSignalPredicate(filter.signal, discoveryExpr));
  }
  if (filter.excludeContentIds?.length) {
    where.push(`NOT (c.id=ANY(${bind(filter.excludeContentIds)}::uuid[]))`);
  }
  if (filter.excludeThreadRoots?.length) {
    const rootsParam = bind(filter.excludeThreadRoots);
    where.push(`NOT (
      c.external_id=ANY(${rootsParam}::text[])
      OR c.id::text=ANY(${rootsParam}::text[])
      OR EXISTS (
        SELECT 1 FROM jsonb_array_elements(c.content_references) ref_ex(v)
        WHERE ref_ex.v->>'relation' IN ('thread_root','reply_to','repost')
          AND (
            ref_ex.v->>'externalId'=ANY(${rootsParam}::text[])
            OR ref_ex.v->>'externalId' IN (SELECT rc.external_id FROM content rc WHERE rc.id::text=ANY(${rootsParam}::text[]))
          )
      )
    )`);
  }
  if (filter.excludeAuthors?.length) {
    const cleanAuthors = filter.excludeAuthors.map(a => a.trim().replace(/^(?:@|u\/)/i, "").toLowerCase()).filter(Boolean);
    if (cleanAuthors.length) {
      where.push(`(c.author_handle IS NULL OR NOT (lower(c.author_handle)=ANY(${bind(cleanAuthors)}::text[])))`);
    }
  }
  if (filter.propagationMode === "independent_only") {
    where.push(`COALESCE((c.platform_details->>'isRepost')::boolean,false)=false AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(c.content_references) rp_ex(v) WHERE rp_ex.v->>'relation'='repost')`);
  }
  return needsSearchDocument;
}

export function compileContentFilter(
  actor: Pick<Actor, "allowedSourceIds"> & Partial<Pick<Actor, "role" | "userId" | "clientKind">>,
  requestFilter: ScopedFilterInput,
  projectSourceIds?: readonly string[],
  projectFilter: ScopedFilterInput = {},
  pullOnly = false,
  batchMembership?: BatchMembership,
  fullText = false,
  firstSeenMode: "scalar" | "join" = "scalar",
) {
  const values: unknown[] = [];
  const bind = (value: unknown) => {
    values.push(value);
    return `$${values.length}`;
  };
  // Resolve the complete group once per SQL statement, without clipping it to
  // the manual batch picker limit. An unknown (or foreign) group is an empty array.
  let researchBatchIds: string | undefined;
  if (requestFilter.researchId !== undefined) {
    if (actor.clientKind !== "browser" || !actor.userId) fail(403, "Research history requires a browser session");
    const user = `${bind(actor.userId)}::uuid`;
    researchBatchIds = `ARRAY(SELECT cb.id FROM source_collection_job j
      JOIN collection_batch cb ON cb.job_id=j.id AND cb.collection_source_id=j.collection_source_id
      JOIN collection_source cs ON cs.id=j.collection_source_id JOIN source p ON p.id=cs.platform_id
      ${researchJobJoinSql("TRUE", user)}
      WHERE j.requested_by_user_id=${user} AND cb.discarded_at IS NULL AND ${personalBatchSql(user)}
        AND research.id=${bind(requestFilter.researchId)})`;
  }
  const discovery = ["d.content_id=c.id"];
  if (actor.allowedSourceIds !== null) {
    discovery.push(`d.collection_source_id=ANY(${bind(actor.allowedSourceIds)}::uuid[])`);
  }
  if (projectSourceIds) {
    discovery.push(`d.collection_source_id=ANY(${bind(projectSourceIds)}::uuid[])`);
  }
  if (batchMembership) discovery.push(batchMembership.contains(bind, "d.content_id"));
  const sourceFilters: string[] = [];
  if (pullOnly) sourceFilters.push("cs.delivery_mode='pull'");
  for (const scope of [projectFilter, requestFilter]) {
    if (scope.deliveryMode) sourceFilters.push(`cs.delivery_mode=${bind(scope.deliveryMode)}`);
  }
  const visible = [...discovery, ...sourceFilters].join(" AND ");
  for (const scope of [projectFilter, requestFilter]) {
    if (scope.sourceId) discovery.push(`d.collection_source_id=${bind(scope.sourceId)}::uuid`);
    if (scope.sourceIds) discovery.push(`d.collection_source_id=ANY(${bind(scope.sourceIds)}::uuid[])`);
    if (scope.batchIds || scope.researchId !== undefined) {
      const batchConds = [
        "b.discarded_at IS NULL",
        "b.collection_source_id=d.collection_source_id",
      ];
      if (scope.batchIds) batchConds.push(`b.id=ANY(${bind(scope.batchIds)}::uuid[])`);
      if (scope.researchId !== undefined) batchConds.push(`b.id=ANY(${researchBatchIds})`);
      if (!actor.role || actor.role === "viewer") {
        batchConds.push(`(b.visibility='shared' OR b.created_by_user_id=${bind(actor.userId ?? null)}::uuid)`);
      }
      discovery.push(
        `EXISTS (SELECT 1 FROM collection_batch_item i JOIN collection_batch b ON b.id=i.batch_id WHERE i.content_id=d.content_id AND ${batchConds.join(" AND ")})`,
      );
    }
    if (scope.sourceGroup) sourceFilters.push(`cs.source_group=${bind(scope.sourceGroup)}`);
    if (scope.tier) sourceFilters.push(`cs.tier=${bind(scope.tier)}`);
  }
  const discoveryExpr = [...discovery, ...sourceFilters].join(" AND ");
  // Discovery has a non-null source FK. Only source metadata filters require a join.
  const tables = sourceFilters.length
    ? "content_discovery d JOIN collection_source cs ON cs.id=d.collection_source_id"
    : "content_discovery d";
  // A facet range can reference the same scoped minimum in both bounds, the
  // UTC-day filter and the bucket. first_fetched_at is NOT NULL, so a null
  // minimum means there was no authorized discovery, even on a dated item.
  const discoveryJoin = firstSeenMode === "join"
    ? `JOIN LATERAL (SELECT MIN(d.first_fetched_at) AS first_seen FROM ${tables}
        WHERE ${discoveryExpr}) discovery_time ON true`
    : "";
  const firstSeenExpression = discoveryJoin ? "discovery_time.first_seen"
    : `(SELECT MIN(d.first_fetched_at) FROM ${tables} WHERE ${discoveryExpr})`;
  const where = discoveryJoin ? ["discovery_time.first_seen IS NOT NULL"] : [
    // Keep complete-manifest authorization parameterized by the current content
    // PK: flattening a large batch into a nested-loop semi-join repeats the batch.
    `EXISTS(SELECT 1 FROM ${tables} WHERE ${discoveryExpr}${fullText?' OFFSET 0':''})`,
  ];
  let needsSearchDocument = false;
  for (const filter of [projectFilter, requestFilter]) {
    if (applyScopeFilter(filter, bind, discoveryExpr, firstSeenExpression, where, fullText)) needsSearchDocument = true;
  }
  const timeBasis = requestFilter.timeBasis ?? projectFilter.timeBasis;
  const timeExpression = timeBasis === "collected" ? firstSeenExpression
    : timeBasis === "published_at_or_first_seen" ? `COALESCE(c.created_at_source,${firstSeenExpression})` : "c.created_at_source";
  return {
    discoveryJoin,
    researchBatchIds,
    firstSeenExpression,
    timeExpression,
    text: where.join(" AND "),
    values,
    discovery: discoveryExpr,
    visible,
    needsSearchDocument,
  };
}

export function filterSignature(
  actor: Pick<Actor, "allowedSourceIds" | "role" | "userId">,
  filter: Filter,
  project?: { id: string; revision: number },
) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        actor.allowedSourceIds,
        actor.role === "viewer" ? actor.userId : "staff",
        project,
        Object.entries(filter).sort(([a], [b]) => a.localeCompare(b)),
      ]),
    )
    .digest("hex");
}

export function decodeCursor(
  cursor: string,
  signature: string,
): { time: string | null; id: string; eng?: number; com?: number; lik?: number } {
  try {
    const data = JSON.parse(Buffer.from(cursor, "base64url").toString());
    const validOptInt = (v: unknown) => v === undefined || (typeof v === "number" && Number.isInteger(v));
    if (
      typeof data.signature !== "string" || !/^[a-f0-9-]{36}$/.test(data.id) ||
      (data.time !== null && !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(data.time)) ||
      !validOptInt(data.eng) || !validOptInt(data.com) || !validOptInt(data.lik)
    ) {
      throw Error();
    }
    if (data.signature !== signature) fail(409, "cursor_scope_changed");
    return data;
  } catch (error) {
    if ((error as { statusCode?: number }).statusCode === 409) throw error;
    return fail(422, "Invalid cursor");
  }
}

export const contentColumns = `c.*,p.code AS platform,to_char(c.created_at_source,'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_time`;
export const contentSourceTables = "content c JOIN source p ON p.id=c.source_id";
export const contentTables = `${contentSourceTables} LEFT JOIN public_content_search_document doc ON doc.content_id=c.id`;

function latestObservations(discovery: string, from: string) {
  return `SELECT DISTINCT ON(o.content_id,o.collection_source_id,o.provider) o.content_id,
    jsonb_build_object('sourceId',o.collection_source_id,'provider',o.provider,'sourceObservedAt',o.source_observed_at,
      'fetchedAt',o.fetched_at,'timeBasis',o.time_basis,'maturity',o.maturity,'metrics',o.metrics,'evidenceKey',o.evidence_key) AS payload
    FROM ${from}
    AND EXISTS (SELECT 1 FROM content_discovery d JOIN collection_source cs ON cs.id=d.collection_source_id
      WHERE ${discovery} AND d.collection_source_id=o.collection_source_id)
    ORDER BY o.content_id,o.collection_source_id,o.provider,o.source_observed_at DESC NULLS LAST,o.fetched_at DESC,o.id DESC`;
}

export function contentSelect(discovery: string, extraColumns = "", needsSearchDocument = false) {
  const latest = latestObservations(discovery, "content_observation o WHERE o.content_id=c.id");
  const tables = needsSearchDocument ? contentTables : contentSourceTables;
  return `SELECT ${contentColumns},COALESCE((SELECT jsonb_agg(payload) FROM (${latest}) snapshots),'[]'::jsonb) AS observations${extraColumns}
    FROM ${tables}`;
}

export function pageObservations(
  discovery: string,
  orderBy = "c.created_at_source DESC NULLS LAST,c.id DESC",
) {
  const latest = latestObservations(discovery, "page c JOIN content_observation o ON o.content_id=c.id WHERE TRUE");
  return `SELECT c.*,COALESCE(o.observations,'[]'::jsonb) AS observations
    FROM page c LEFT JOIN (
      SELECT content_id,jsonb_agg(payload ORDER BY payload->>'sourceId',payload->>'provider') AS observations
      FROM (${latest}) snapshots GROUP BY content_id
    ) o ON o.content_id=c.id ORDER BY ${orderBy}`;
}

export function contentCandidateTables(candidateIds: string, needsSearchDocument: boolean) {
  // Keep the PK lookup parameterized by the bounded candidate set; outer
  // predicates still enforce the original discovery/batch ACL.
  return `${candidateIds} candidate CROSS JOIN LATERAL (
    SELECT * FROM content WHERE id=candidate.id OFFSET 0
  ) c JOIN source p ON p.id=c.source_id${needsSearchDocument ? ' LEFT JOIN public_content_search_document doc ON doc.content_id=c.id' : ''}`;
}
export function matchingNodes(compiled: ReturnType<typeof compileContentFilter>, threadAware: boolean, candidateIds?: string) {
  const tables = candidateIds ? contentCandidateTables(candidateIds,compiled.needsSearchDocument)
    : compiled.needsSearchDocument ? contentTables : contentSourceTables;
  return `SELECT c.id,${compiled.timeExpression} AS created_at_source,c.kind,p.code AS platform,
      ${threadAware ? "COALESCE(root.id,c.id) AS anchor_id,root.id IS NULL AND ref.value IS NOT NULL AS context_missing" : "c.id AS anchor_id,FALSE AS context_missing"}
    FROM ${tables} ${compiled.discoveryJoin}
    ${threadAware ? `LEFT JOIN LATERAL (
        SELECT value FROM jsonb_array_elements(c.content_references) r(value)
        WHERE value->>'relation'='thread_root' LIMIT 1
      ) ref ON true
      LEFT JOIN LATERAL (
        SELECT c.id FROM content c WHERE c.source_id=p.id AND c.kind=ref.value->>'kind' AND c.external_id=ref.value->>'externalId'
        AND EXISTS (SELECT 1 FROM content_discovery d JOIN collection_source cs ON cs.id=d.collection_source_id WHERE ${compiled.visible})
      ) root ON true` : ""}
    WHERE ${compiled.text}`;
}

export function matchedAnchors(compiled: ReturnType<typeof compileContentFilter>, threadAware: boolean) {
  if (!threadAware) return { cte: "", joins: "", where: compiled.text, columns: "" };
  return {
    cte: `WITH anchors AS MATERIALIZED (
      SELECT anchor_id AS id, BOOL_OR(context_missing) AS context_missing
      FROM (${matchingNodes(compiled, true)}) matched GROUP BY anchor_id
    )`,
    joins: "JOIN anchors ON anchors.id=c.id",
    where: "TRUE",
    columns: ", anchors.context_missing",
  };
}
