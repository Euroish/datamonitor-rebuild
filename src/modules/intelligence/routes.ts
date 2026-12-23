import { readMonitorSync } from './sync';
import { communityReport } from './community-report';
import { readMonitorTrend, readPrecomputedOverview, readCommunityDirectory, communityDirectoryWindow, communityCollectionStates, bindExistingCommunity } from './precomputed';
import { BASELINE30 } from '../../shared/analytics-scope';
import { fail } from '../../shared/errors';
import { Type } from "@sinclair/typebox";
import type { FastifyInstance } from "fastify";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import type { Pool } from "pg";
import { IdempotencyHeaders, ParamsId } from "../../../packages/contracts/src/common";
import {
  AuthorListQuery, AuthorProfileParams, AuthorProfileQuery, CommunityDeepDiveQuery, CommunityListQuery, CommunityParams,
  IntelMonitor, MonitorCollectBody, MonitorCollectResult, MonitorCreateBody, MonitorEstimate, MonitorKind, MonitorOverviewQuery, MonitorPatchBody, MonitorPlanPreview, MonitorPostsQuery,
  MonitorFromSourceBody, MonitorReadBody, MonitorScheduleAuthorizationBody, MonitorSync, MonitorSyncQuery,
} from "../../../packages/contracts/src/intelligence";
import {
  OpenTopicListQuery, OpenTopicListResponse, OpenTopicParams, OpenTopicQuery, OpenTopicResponse,
} from "../../../packages/contracts/src/open-topics";
import type { ContentProvider } from "../../connectors/shared/content-provider.interface";
import {
  getCommunityDeepDive, getMonitorOverview, getTrackedAuthorProfile,
  listMonitorPosts, listTrackedAuthors,
} from "./analytics";
import {
  getIntelligenceOpsSummary,
  reconcileAdminMonitor,
} from "./admin-ops";
import { listOpenTopics, readOpenTopic, readOpenCommunities } from "./open-topics";
import {
  createMonitorFromSource, previewMonitorFromSource, authorizeMonitorSchedule,
  createMonitor, deleteMonitor, estimateMonitorRun, listLegacyMonitorSources, listMonitors,
  loadMonitor, markMonitorRead, previewMonitorPlan, reconcileLegacyMonitorSource, triggerMonitorCollect, updateMonitor, type AssertWritableProjectFn,
} from "./sql";

export async function intelligenceRoutes(
  app: FastifyInstance,
  pool: Pool,
  providers: ContentProvider[],
  assertWritableProject?: AssertWritableProjectFn,
) {
  const api = app.withTypeProvider<TypeBoxTypeProvider>();
  const readAuth = { auth: { access: "authenticated" as const, machineScope: "read" as const } };
  const writeAuth = { auth: { access: "viewer_write" as const, machineScope: "projects:write" as const } };
  const collectAuth = { auth: { access: "viewer_write" as const, machineScope: "collect" as const } };
  const publicTopicAuth = { auth: { access: "public_read" as const, browserOnly: true } };

  api.get('/v1/explore/overview',{
    config:{auth:{access:'public_read',browserOnly:true}},
    schema:{querystring:Type.Object({window:Type.Optional(Type.Union([Type.Literal('7d'),Type.Literal('30d'),Type.Literal('90d')]))},{additionalProperties:false})},
  },async request=>{
    const days=Number((request.query.window??'30d').slice(0,-1));
    const [states, overview] = await Promise.all([
      communityCollectionStates(pool, request.actor!, BASELINE30),
      readPrecomputedOverview(pool, request.actor!, 'baseline30', 'baseline30', days),
    ]);
    return {...overview,
      communities:BASELINE30.map(subreddit=>({subreddit,collectionState:states.get(subreddit)??'historical'}))};
  });
  api.post('/v1/intelligence/communities/:subreddit/monitor',{
    config:{auth:{access:'viewer_write',browserOnly:true}},
    schema:{params:CommunityParams,body:Type.Object({mode:Type.Literal('bind_existing')},{additionalProperties:false})},
  },request=>bindExistingCommunity(pool,request.actor!,request.params.subreddit));
  api.get("/v1/open/topics",
    { config: publicTopicAuth, schema: { querystring: OpenTopicListQuery, response: { 200: OpenTopicListResponse } } },
    (request) => listOpenTopics(pool, request.query));
  api.get("/v1/open/topics/:slug",
    { config: publicTopicAuth, schema: { params: OpenTopicParams, querystring: OpenTopicQuery, response: { 200: OpenTopicResponse } } },
    (request) => readOpenTopic(pool, request.params.slug, request.query));

  api.get("/v1/intelligence/monitors",
    { config: readAuth, schema: { querystring: Type.Object({ kind: Type.Optional(MonitorKind) }, { additionalProperties: false }),
      response: { 200: Type.Object({ monitors: Type.Array(IntelMonitor) }) } } },
    async (request) => ({ monitors: await listMonitors(pool, request.actor!, request.query.kind) }));
  api.post("/v1/intelligence/monitors/preview",
    { config: { auth: { access: "viewer_write", browserOnly: true } }, schema: { body: MonitorCreateBody, response: { 200: MonitorPlanPreview } } },
    (request) => previewMonitorPlan(pool, request.actor!, providers, request.body, assertWritableProject));
  api.post("/v1/intelligence/monitors",
    { config: { auth: { access: "viewer_write", browserOnly: true } }, schema: { body: MonitorCreateBody, response: { 200: Type.Object({ monitor: IntelMonitor }) } } },
    async (request) => ({ monitor: await createMonitor(pool, request.actor!, providers, request.body, assertWritableProject) }));
  api.post('/v1/intelligence/monitors/from-source/preview', {
    config:{auth:{access:'viewer_write',browserOnly:true}},schema:{body:MonitorFromSourceBody,response:{200:MonitorPlanPreview}},
  },request=>previewMonitorFromSource(pool,request.actor!,providers,request.body,assertWritableProject));
  api.post('/v1/intelligence/monitors/from-source', {
    config:{auth:{access:'viewer_write',browserOnly:true}},schema:{body:MonitorFromSourceBody,response:{200:Type.Object({monitor:IntelMonitor})}},
  },async request=>({monitor:await createMonitorFromSource(pool,request.actor!,providers,request.body,assertWritableProject)}));
  api.post('/v1/intelligence/monitors/:id/schedule-authorization', {
    config:{auth:{access:'admin_mfa',browserOnly:true}},schema:{params:ParamsId,body:MonitorScheduleAuthorizationBody,response:{200:Type.Object({monitor:IntelMonitor})}},
  },async request=>({monitor:await authorizeMonitorSchedule(pool,request.actor!,providers,request.params.id,request.body)}));
  api.get('/v1/intelligence/monitors/:id/sync', {
    config:readAuth,schema:{params:ParamsId,querystring:MonitorSyncQuery,response:{200:MonitorSync}},
  },request=>readMonitorSync(pool,request.actor!,request.params.id,providers,request.query.cursor));
  api.post('/v1/intelligence/monitors/:id/read', {
    config:{auth:{access:'authenticated',browserOnly:true}},
    schema:{params:ParamsId,body:MonitorReadBody,response:{200:Type.Object({monitor:IntelMonitor})}},
  },request=>markMonitorRead(pool,request.actor!,request.params.id,request.body));
  api.get("/v1/intelligence/monitors/:id",
    { config: readAuth, schema: { params: ParamsId } },
    async (request) => loadMonitor(pool, request.actor!, request.params.id));
  api.patch("/v1/intelligence/monitors/:id",
    { config: writeAuth, schema: { params: ParamsId, body: MonitorPatchBody, response: { 200: Type.Object({ monitor: IntelMonitor }) } } },
    async (request) => ({ monitor: await updateMonitor(pool, request.actor!, providers, request.params.id, request.body, assertWritableProject) }));
  api.delete("/v1/intelligence/monitors/:id",
    { config: writeAuth, schema: { params: ParamsId, body: Type.Object({ revision: Type.Integer({ minimum: 1 }) }, { additionalProperties: false }) } },
    (request) => deleteMonitor(pool, request.actor!, request.params.id, request.body.revision));
  api.post("/v1/intelligence/monitors/:id/estimate",
    { config: writeAuth, schema: { params: ParamsId, body: MonitorCollectBody, response: { 200: MonitorEstimate } } },
    (request) => estimateMonitorRun(pool, request.actor!, request.params.id, request.body, providers));
  api.post("/v1/intelligence/monitors/:id/collect",
    { config: collectAuth, schema: { params: ParamsId, headers: IdempotencyHeaders, body: MonitorCollectBody, response: { 200: MonitorCollectResult } } },
    (request) => triggerMonitorCollect(pool, request.actor!, providers, request.params.id, request.headers["idempotency-key"], request.body));
  api.get("/v1/intelligence/monitors/:id/overview",
    { config: readAuth, schema: { params: ParamsId, querystring: MonitorOverviewQuery } },
    (request) => {
      if(request.query.window){if(request.query.from||request.query.to||request.query.days||request.query.bucket)fail(422,'Choose one precomputed window');
        const days=Number(request.query.window.slice(0,-1));
        return request.query.view==='trend' ? readMonitorTrend(pool,request.actor!,request.params.id,days)
          : readPrecomputedOverview(pool,request.actor!,'monitor',request.params.id,days);}
      if(request.query.view)fail(422,'Trend view requires a fixed window');
      return getMonitorOverview(pool, request.actor!, request.params.id, request.query);
    });
  api.get("/v1/intelligence/monitors/:id/posts",
    { config: readAuth, schema: { params: ParamsId, querystring: MonitorPostsQuery } },
    (request) => listMonitorPosts(pool, request.actor!, request.params.id, request.query));
  api.get("/v1/intelligence/authors",
    { config: readAuth, schema: { querystring: AuthorListQuery } },
    (request) => listTrackedAuthors(pool, request.actor!, request.query));
  api.get("/v1/intelligence/authors/:platform/:handle",
    { config: readAuth, schema: { params: AuthorProfileParams, querystring: AuthorProfileQuery } },
    (request) => getTrackedAuthorProfile(pool, request.actor!, request.params.platform, request.params.handle, request.query));
  api.get("/v1/intelligence/communities",
    { config: {auth:{access:'public_read',machineScope:'read'}}, schema: { querystring: CommunityListQuery } },
    async (request) => {
      const { query, actor } = request;
      if (actor!.userId === '00000000-0000-0000-0000-000000000000') {
        const range = communityDirectoryWindow(query);
        return readOpenCommunities(pool, { ...query, ...(query.summary ? { range } : {}) });
      }
      if (!query.summary) return readCommunityDirectory(pool, actor!, {
        ...query, days: Number((query.window ?? '30d').slice(0, -1)),
      });
      const directory = await readCommunityDirectory(pool, actor!, { ...query, summary: true });
      // Inventory counts are distinct readable records, not the platform's reported reply count.
      for (const { summary } of directory.items) {
        Object.assign(summary, { totalCount: summary.postCount + summary.commentCount });
      }
      return directory;
    });
  api.get("/v1/intelligence/communities/:subreddit",
    { config: {auth:{access:'public_read',machineScope:'read'}}, schema: { params: CommunityParams, querystring: CommunityDeepDiveQuery } },
    (request) => {
      const {from,to,window,days,monitorId,excludeRootIds,timeBasis,evidenceKind,evidenceQuery,evidenceSort,version,day,thread,flair,utcDays,offset}=request.query;
      const guest=request.actor!.userId==='00000000-0000-0000-0000-000000000000';
      if ((timeBasis && !from) || Boolean(evidenceKind)!==Boolean(version) ||
          ((day || thread || flair || utcDays || offset!==undefined || evidenceQuery!==undefined || evidenceSort) && !evidenceKind) ||
          (evidenceKind && (!from || (guest && (evidenceKind!=='post' || flair || utcDays || evidenceQuery!==undefined || evidenceSort)))) ||
          (thread && evidenceKind!=='comment') || ((flair || utcDays) && evidenceKind!=='post'))
        fail(422,'Use an absolute community window and matching evidence filters');
      if(from || to){
        if(!from || !to || window || days || (guest && (monitorId || excludeRootIds)) || Date.parse(to)<=Date.parse(from) || Date.parse(to)-Date.parse(from)>90*86400000)
          fail(422,'Use from and to alone for a community window of up to 90 days');
        const community=request.params.subreddit.replace(/^r\//i,'').toLowerCase();
        const range={from:new Date(from).toISOString(),to:new Date(to).toISOString()};
        return guest ? readOpenCommunities(pool,{community,range,timeBasis,version,day,offset})
          : communityReport(pool,request.actor!,community,range,request.query);
      }
      if(request.actor!.userId==='00000000-0000-0000-0000-000000000000') return readOpenCommunities(pool,{community:request.params.subreddit.replace(/^r\//i,'').toLowerCase(),days:request.query.window?Number(request.query.window.slice(0,-1)):request.query.days});
      if(request.query.window){
        const community=request.params.subreddit.replace(/^r\//i,'').toLowerCase();
        const winDays=Number(request.query.window.slice(0,-1));
        if(monitorId || excludeRootIds){
          const toDate=new Date();
          const fromDate=new Date(toDate.getTime()-winDays*86400000);
          return communityReport(pool,request.actor!,community,{from:fromDate.toISOString(),to:toDate.toISOString()},request.query);
        }
        return readPrecomputedOverview(pool,request.actor!,'community',community,winDays);
      }
      return getCommunityDeepDive(pool, request.actor!, request.params.subreddit, request.query);
    });
  api.get("/v1/intelligence/admin/legacy-sources",
    { config: { auth: { access: "admin", browserOnly: true } } },
    (request) => listLegacyMonitorSources(pool, request.actor!));
  api.post("/v1/intelligence/admin/legacy-sources/:id/reconcile",
    {
      config: { auth: { access: "admin_mfa", browserOnly: true } },
      schema: {
        params: ParamsId,
        body: Type.Object({
          action: Type.Union([Type.Literal("pause_schedule"), Type.Literal("claim_monitor_managed")]),
          revision: Type.Integer({ minimum: 1 }),
        }, { additionalProperties: false }),
      },
    },
    (request) => reconcileLegacyMonitorSource(pool, request.actor!, request.params.id, request.body));
  api.get("/v1/intelligence/admin/ops-summary",
    { config: { auth: { access: "admin", browserOnly: true } } },
    () => getIntelligenceOpsSummary(pool));
  api.post("/v1/intelligence/admin/monitors/:id/reconcile",
    {
      config: { auth: { access: "admin_mfa", browserOnly: true } },
      schema: {
        params: ParamsId,
        body: Type.Object({
          action: Type.Union([Type.Literal("pause"), Type.Literal("resume"), Type.Literal("refresh_rollups")]),
          revision: Type.Integer({ minimum: 1 }),
        }, { additionalProperties: false }),
      },
    },
    (request) => reconcileAdminMonitor(pool, request.actor!, providers, request.params.id, request.body));
}
