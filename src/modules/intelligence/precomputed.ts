import { randomUUID } from 'node:crypto';
import { scopeKey } from './monitor-precompute';
import type { Pool, PoolClient } from 'pg';
import type { Actor } from '../../../packages/contracts/src/access';
import type { Scope } from '../../../packages/contracts/src/analytics-scope';
import type { Static } from '@sinclair/typebox';
import type { CommunityListQuery, MonitorTrendDto } from '../../../packages/contracts/src/intelligence';
import type { CommunityDirectory, CommunityDirectorySummary } from '../../../packages/contracts/src/community';
import { getUserRoleStatus } from '../access/index';
import { automaticRestriction, readAutomaticCollectionPolicy, contentVisibility } from '../collection/index';
import { compileAnalyticsScope, compileContentFilter, contentSourceTables, readContentRevision } from '../content/index';
import { SwrCache } from '../../shared/swr-cache';
import { BASELINE30 } from '../../shared/analytics-scope';
import { extractCooccurringTerms } from './metrics';
import { transaction } from '../../storage/db';
import { withHeavyRead } from '../../platform/heavy-sql';
import { fail } from '../../shared/errors';
import { authorizedMonitorOwner, loadMonitor } from './sql';

const GUEST='00000000-0000-0000-0000-000000000000';
type ScopeRow={key:string;audience_id:string|null;kind:'community'|'baseline30'|'monitor';subject:string;scope_json:Scope;priority:number;deep:boolean;revision:string;acl_revision:string;seeded:boolean;light_refreshed_at:Date|null;analysis_refreshed_at:Date|null;analysis_data_revision:string|null};
export type PrecomputedAnalysisBuilder=(pool:Pool,actor:Actor,scope:Scope,key:string,signal?:AbortSignal)=>Promise<{publish(db:PoolClient):Promise<unknown[]>}>;
const actorFor=async(db:Pool|PoolClient,id:string|null):Promise<Actor>=>{
  const user=id?await getUserRoleStatus(db,id):null;
  if(id&&(!user||user.status!=='active'))fail(403,'Precomputed principal is inactive');
  return {userId:id??GUEST,sessionId:GUEST,email:'',clientKind:'browser',role:user?.role==='owner'?'owner':user?.role==='admin'?'admin':'viewer',allowedSourceIds:null,scopes:[]};
};
const resolve=async(_db:Pool|PoolClient,actor:Actor)=>({visibility:contentVisibility(actor),revision:[]});
async function aclRevision(db:Pool|PoolClient){return String((await db.query('SELECT revision FROM intel_precompute_acl')).rows[0].revision);}

export async function seedPrecomputedScopes(pool:Pool){
  const scopes:Array<{audience:string|null;kind:string;subject:string;scope:Scope;priority:number;deep:boolean}>=[];
  scopes.push({audience:null,kind:'baseline30',subject:'baseline30',scope:{universe:'baseline30',communities:BASELINE30,platforms:['reddit'],window:{preset:'90d'},timeBasis:'published_at_or_first_seen'},priority:1,deep:true});
  for(const name of BASELINE30)scopes.push({audience:null,kind:'community',subject:name,scope:{universe:'authorized',communities:[name],platforms:['reddit'],window:{preset:'90d'},timeBasis:'published_at_or_first_seen'},priority:2,deep:true});
  const {rows:monitors}=await pool.query<{id:string;owner_user_id:string;source_ids:string[];communities:string[]|null;enabled:boolean}>(`SELECT m.id,m.owner_user_id,m.enabled,CASE WHEN m.config->>'bindingMode'='bind_existing' THEN m.config->'subreddits' END communities,COALESCE(array_agg(ms.collection_source_id ORDER BY ms.collection_source_id) FILTER(WHERE ms.collection_source_id IS NOT NULL),'{}') source_ids
    FROM intel_monitor m LEFT JOIN intel_monitor_source ms ON ms.monitor_id=m.id WHERE m.enabled GROUP BY m.id`);
  for(const m of monitors)scopes.push({audience:m.owner_user_id,kind:'monitor',subject:m.id,scope:{universe:'authorized',monitorIds:[m.id],sourceIds:m.source_ids,...(m.communities?{communities:m.communities}:{}),window:{preset:'90d'},timeBasis:'published_at_or_first_seen'},priority:0,deep:m.enabled});
  // Fixed-size seed batches bound startup writes; the queue itself is the resume cursor.
  for(let offset=0;offset<scopes.length;offset+=500){const rows=scopes.slice(offset,offset+500).map(s=>({...s,key:scopeKey(s.audience,s.kind,s.subject)}));
    await pool.query(`INSERT INTO intel_precompute_scope(key,audience_id,kind,subject,scope_json,priority,deep)
      SELECT v->>'key',(v->>'audience')::uuid,v->>'kind',v->>'subject',v->'scope',(v->>'priority')::int,(v->>'deep')::boolean FROM jsonb_array_elements($1) v
      ON CONFLICT(key) DO UPDATE SET scope_json=EXCLUDED.scope_json,deep=EXCLUDED.deep,priority=EXCLUDED.priority,
        minimum_read_revision=CASE WHEN intel_precompute_scope.scope_json=EXCLUDED.scope_json THEN intel_precompute_scope.minimum_read_revision ELSE intel_precompute_scope.revision+1 END,
        seeded=CASE WHEN intel_precompute_scope.scope_json=EXCLUDED.scope_json THEN intel_precompute_scope.seeded ELSE false END,
        revision=intel_precompute_scope.revision+CASE WHEN intel_precompute_scope.scope_json=EXCLUDED.scope_json THEN 0 ELSE 1 END
        WHERE (intel_precompute_scope.scope_json,intel_precompute_scope.deep,intel_precompute_scope.priority)
          IS DISTINCT FROM (EXCLUDED.scope_json,EXCLUDED.deep,EXCLUDED.priority)`,[JSON.stringify(rows)]);
  }
}

async function seedDirty(db:PoolClient,row:ScopeRow,acl:string){
  await db.query(`INSERT INTO intel_rollup_dirty(scope_key,bucket_size,bucket_at)
    SELECT $1,'1d',at FROM generate_series(date_trunc('day',now(),'UTC')-interval '179 days',date_trunc('day',now(),'UTC'),interval '1 day') at
    UNION ALL SELECT $1,'6h',at FROM generate_series(date_bin('6 hours',now(),'2000-01-01'::timestamptz)-interval '14 days',date_bin('6 hours',now(),'2000-01-01'::timestamptz),interval '6 hours') at
    ON CONFLICT(scope_key,bucket_size,bucket_at) DO UPDATE SET revision=intel_rollup_dirty.revision+1`,[row.key]);
  await db.query('UPDATE intel_precompute_scope SET seeded=true,acl_revision=$2 WHERE key=$1',[row.key,acl]);
}
async function refreshBuckets(pool:Pool,row:ScopeRow,actor:Actor,abort?:AbortSignal){
  const {rows:dirty}=await pool.query<{bucket_at:Date;bucket_size:'1d'|'6h';revision:string}>(`SELECT * FROM intel_rollup_dirty WHERE scope_key=$1 ORDER BY bucket_at,bucket_size LIMIT 1000`,[row.key]);
  if(!dirty.length)return;
  // Each range stays <=90d. Empty buckets are published explicitly.
  for(const size of ['1d','6h'] as const){const selected=dirty.filter(d=>d.bucket_size===size),step=size==='1d'?86400000:21600000;
    for(let offset=0;offset<selected.length;){
      let end=offset+1;while(end<selected.length&&selected[end].bucket_at.getTime()-selected[offset].bucket_at.getTime()+step<=90*86400000)end++;
      const batch=selected.slice(offset,end);offset=end;abort?.throwIfAborted();
      const from=batch[0].bucket_at,to=new Date(batch.at(-1)!.bucket_at.getTime()+step);
      const result=await withHeavyRead(signal=>transaction(pool,async db=>{
        await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const scope=await compileAnalyticsScope(db,actor,{...row.scope_json,window:{from:from.toISOString(),to:to.toISOString()}},resolve);
        const {rows}=await db.query<{bucket:Date;count:number;posts:number;comments:number;articles:number;authors:number;p90:number|null;eligible:number}>(`${scope.cteSql} SELECT to_timestamp(floor(extract(epoch FROM ts)/${step/1000})*${step/1000}) bucket,
          COUNT(*)::int count,COUNT(*) FILTER(WHERE kind='post')::int posts,COUNT(*) FILTER(WHERE kind='comment')::int comments,COUNT(*) FILTER(WHERE kind='article')::int articles,
          COUNT(DISTINCT (platform,author_handle)) FILTER(WHERE author_handle IS NOT NULL)::int authors,percentile_cont(0.9) WITHIN GROUP(ORDER BY engagement_score) p90,
          COUNT(*)::int eligible FROM scoped_content GROUP BY 1`,scope.compiled.values);
        const {rows:texts}=await db.query<{bucket:Date;title:string|null;excerpt:string|null;hashtags:string[]}>(`${scope.cteSql}, ranked AS (
          SELECT to_timestamp(floor(extract(epoch FROM s.ts)/${step/1000})*${step/1000}) bucket,c.title,LEFT(c.body_text,4000) excerpt,c.hashtags,
            row_number() OVER(PARTITION BY floor(extract(epoch FROM s.ts)/${step/1000}) ORDER BY md5(s.id::text)) rank
          FROM scoped_content s JOIN content c ON c.id=s.id WHERE c.title IS NOT NULL OR c.body_text IS NOT NULL)
          SELECT * FROM ranked WHERE rank<=200`,scope.compiled.values);
        return {rows,texts};
      },signal),abort);
      const stats=new Map(result.rows.map(r=>[r.bucket.toISOString(),r]));
      const texts=new Map<string,typeof result.texts>();for(const t of result.texts){const key=t.bucket.toISOString(),list=texts.get(key)??[];list.push(t);texts.set(key,list);}
      await transaction(pool,async db=>{for(const d of batch){const s=stats.get(d.bucket_at.toISOString()),terms=extractCooccurringTerms(texts.get(d.bucket_at.toISOString())??[],[],15);
        await db.query(`INSERT INTO intel_rollup_bucket(bucket_at,bucket_size,scope_kind,scope_id,platform,post_count,comment_count,unique_authors,p90_engagement,top_terms,summary_json,eligible_document_count,method_version)
          VALUES($1,$2,$3,$4,'all',$5,$6,$7,$8,$9,$10,$11,'shared-df-v3') ON CONFLICT(bucket_at,bucket_size,scope_kind,scope_id,platform)
          DO UPDATE SET post_count=EXCLUDED.post_count,comment_count=EXCLUDED.comment_count,unique_authors=EXCLUDED.unique_authors,p90_engagement=EXCLUDED.p90_engagement,
            top_terms=EXCLUDED.top_terms,summary_json=EXCLUDED.summary_json,eligible_document_count=EXCLUDED.eligible_document_count,updated_at=now()`,
          [d.bucket_at,size,row.kind==='monitor'?'monitor':'subreddit',row.key,s?.posts??0,s?.comments??0,s?.authors??0,s?.p90??null,JSON.stringify(terms),JSON.stringify(s??{count:0,posts:0,comments:0,articles:0,authors:0,p90:null}),terms[0]?.eligibleDocumentCount??0]);
        await db.query('DELETE FROM intel_rollup_dirty WHERE scope_key=$1 AND bucket_size=$2 AND bucket_at=$3 AND revision=$4',[row.key,size,d.bucket_at,d.revision]);
      }
      await db.query('UPDATE intel_precompute_scope SET bucket_cursor=$2 WHERE key=$1',[row.key,batch.at(-1)!.bucket_at]);});
    }
  }
}

// Preserve the all-kind evidence buckets for analytics while deriving the monitor's
// daily, platform-specific post counts from the same scan (including 7d/6h).
async function monitorBuckets(db: PoolClient, scope: Awaited<ReturnType<typeof compileAnalyticsScope>>, step: number) {
  type Bucket = MonitorTrendDto['current'][number];
  const { rows } = await db.query<{
    bucket: Date; platform: Bucket['platform']; count: number; posts: number; comments: number | null;
  }>(`${scope.cteSql} SELECT to_timestamp(floor(extract(epoch FROM ts)/${step})*${step}) bucket,
      platform, COUNT(*)::int count, COUNT(*) FILTER (WHERE kind <> 'comment')::int posts,
      SUM(metric_comments) FILTER (WHERE kind <> 'comment')::float8 comments
    FROM scoped_content GROUP BY 1,2 ORDER BY 1,2`, scope.compiled.values);
  const daily = new Map<string, Bucket>();
  const timeline = new Map<number, { bucket: Date; count: number }>();
  let total = 0;
  for (const { bucket, platform, count, posts, comments } of rows) {
    total += count;
    const at = bucket.getTime();
    timeline.set(at, { bucket, count: (timeline.get(at)?.count ?? 0) + count });
    const bucketAt = new Date(Math.floor(at / 86400000) * 86400000).toISOString();
    const key = `${bucketAt}:${platform}`;
    const day = daily.get(key) ?? { bucketAt, platform, postCount: 0, sumComments: null };
    day.postCount += posts;
    if (comments !== null) day.sumComments = (day.sumComments ?? 0) + comments;
    daily.set(key, day);
  }
  return { days: [...daily.values()], timeline: [...timeline.values()], total };
}

export async function refreshPrecomputedScope(pool:Pool,key:string,buildAnalysis?:PrecomputedAnalysisBuilder,abort?:AbortSignal){
  const {rows:[row]}=await pool.query<ScopeRow>('SELECT * FROM intel_precompute_scope WHERE key=$1',[key]);if(!row)return;
  const acl=await aclRevision(pool),actor=await actorFor(pool,row.audience_id);
  if(row.kind==='monitor'){
    // A binding change bumps ACL immediately, but seed enumeration runs every ten minutes.
    const live=await pool.query(`SELECT 1 FROM intel_monitor m WHERE id=$1 AND owner_user_id IS NOT DISTINCT FROM $2
      AND (enabled OR config->>'bindingMode'='bind_existing') AND ARRAY(SELECT collection_source_id FROM intel_monitor_source WHERE monitor_id=m.id ORDER BY collection_source_id)=$3::uuid[]
      AND (CASE WHEN config->>'bindingMode'='bind_existing' THEN config->'subreddits' END) IS NOT DISTINCT FROM $4::jsonb`,[row.subject,row.audience_id,row.scope_json.sourceIds,JSON.stringify(row.scope_json.communities)]);
    if(!live.rowCount)fail(409,'Monitor scope awaiting reseed');
  }
  if(!row.seeded||String(row.acl_revision)!==acl)await transaction(pool,db=>seedDirty(db,row,acl));
  await refreshBuckets(pool,row,actor,abort);
  const now=new Date(),deep=row.deep&&buildAnalysis&&(!row.analysis_refreshed_at||now.getTime()-row.analysis_refreshed_at.getTime()>=(String(row.analysis_data_revision)!==String(row.revision)?60000:15*60000));
  const responses:Array<{days:number;response:Record<string,unknown>;analysis?:Awaited<ReturnType<PrecomputedAnalysisBuilder>>}>=[];
  for(const days of [7,30,90]){
    abort?.throwIfAborted();
    const scope:Scope={...row.scope_json,window:{from:new Date(now.getTime()-days*86400000).toISOString(),to:now.toISOString()}};
    const response=await withHeavyRead(signal=>transaction(pool,async db=>{
      await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const compiled=await compileAnalyticsScope(db,actor,scope,resolve);
      const {rows:[totals]}=await db.query(`${compiled.cteSql} SELECT COUNT(*)::int total,COUNT(*) FILTER(WHERE kind='post')::int posts,
        COUNT(*) FILTER(WHERE kind='comment')::int comments,COUNT(*) FILTER(WHERE kind='article')::int articles,
        COUNT(DISTINCT (platform,author_handle)) FILTER(WHERE author_handle IS NOT NULL)::int authors,
        COUNT(*) FILTER(WHERE author_handle IS NULL)::int missingAuthors,percentile_cont(0.9) WITHIN GROUP(ORDER BY engagement_score) p90 FROM scoped_content`,compiled.compiled.values);
      const step=days===7?21600:86400;
      const currentBuckets = row.kind === 'monitor' ? await monitorBuckets(db, compiled, step) : undefined;
      const timeline = currentBuckets?.timeline ?? (await db.query<{bucket:Date;count:number}>(`${compiled.cteSql} SELECT to_timestamp(floor(extract(epoch FROM ts)/${step})*${step}) bucket,COUNT(*)::int count FROM scoped_content GROUP BY 1 ORDER BY 1`,compiled.compiled.values)).rows;
      const snapshotId='overview:'+Buffer.from(JSON.stringify([row.key,days,String(row.revision),acl,now.getTime()])).toString('base64url');
      const ref=(moduleId:string,node:unknown)=>({snapshotId,resultId:'statistics',moduleId,nodeId:Buffer.from(JSON.stringify(node)).toString('base64url')});
      const facets:Record<string,unknown>={};
      let communities: MonitorTrendDto['communities'] = [];
      for(const [name,column] of [['platform','platform'],['kind','kind'],['language','language'],['community','community_name']] as const){
        const rank = row.kind === 'monitor' && name === 'community';
        const posts = rank ? ",COUNT(*) FILTER (WHERE platform='reddit' AND kind='post')::int posts" : '';
        const {rows}=await db.query(`${compiled.cteSql} SELECT ${column} value,COUNT(*)::int count${posts} FROM scoped_content GROUP BY 1 ORDER BY count DESC,value NULLS LAST`,compiled.compiled.values);
        if (rank) communities = rows.filter(r => r.value && r.posts > 0)
          .map(r => ({ subreddit: r.value, postCount: r.posts })).sort((a,b) => b.postCount - a.postCount).slice(0,10);
        facets[name]={items:rows.slice(0,30).map(({value,count})=>({value,count,evidenceRef:ref('facets',{type:'facet',dimension:name,value})})),otherCount:rows.slice(30).reduce((n,r)=>n+r.count,0),missingCount:rows.find(r=>r.value===null)?.count??0};
      }
      const previous=await compileAnalyticsScope(db,actor,{...scope,window:{from:new Date(now.getTime()-days*2*86400000).toISOString(),to:new Date(now.getTime()-days*86400000).toISOString()}},resolve);
      const previousBuckets = row.kind === 'monitor' ? await monitorBuckets(db, previous, 86400) : undefined;
      const previousCount=previousBuckets?.total ?? Number((await db.query(`${previous.cteSql} SELECT COUNT(*)::int count FROM scoped_content`,previous.compiled.values)).rows[0].count);
      const {rows:[missing]}=await db.query<{count:number}>(`SELECT COUNT(*)::int count FROM intel_rollup_dirty WHERE scope_key=$1 AND bucket_size='1d' AND bucket_at>=$2`,[row.key,new Date(now.getTime()-days*86400000)]);
      return {schemaVersion:'analytics-v3',snapshotId,scopeKey:row.key,aclRevision:acl,dataRevision:String(row.revision),resolvedScope:scope,window:compiled.resolvedWindow,
        ...(currentBuckets && previousBuckets ? {monitorTrend:{current:currentBuckets.days,previous:previousBuckets.days,communities}} : {}),
        execution:{layer:'precomputed'},scopeCoverage:{state:'ready',totalScopedCount:totals.total,storedPosts:totals.posts,storedComments:totals.comments,storedArticles:totals.articles,missingBuckets:missing.count},
        summary:{...totals,evidenceRef:ref('evidence',{type:'scope'})},trends:{currentEvidenceRef:ref('comparison',{type:'scope'}),previousEvidenceRef:ref('comparison',{type:'previous'}),current:totals.total,previous:previousCount,deltaRatio:previousCount?(totals.total-previousCount)/Math.abs(previousCount):null,baselineState:previousCount?'ready':totals.total?'new':'flat',comparisonBasis:'stored_cohort',points:timeline.map(point=>({...point,evidenceRef:ref('trends',{type:'time',at:point.bucket.toISOString(),step:step*1000})}))},facets,
        freshness:{state:'fresh',generatedAt:now.toISOString()},modules:[]};
    },signal),abort);
    responses.push({days,response,analysis:deep?await buildAnalysis!(pool,actor,scope,`${row.key}:${days}`,abort):undefined});
  }
  abort?.throwIfAborted();
  // A concurrent content/ACL mutation keeps its dirty keys and rejects this publication.
  await transaction(pool,async db=>{
    const {rows:[gate]}=await db.query<{revision:string}>('SELECT revision FROM intel_precompute_scope WHERE key=$1 FOR UPDATE',[key]);
    if(String(gate?.revision)!==String(row.revision)||await aclRevision(db)!==acl)return;
    let missingAnalysis=false;
    for(const item of responses){if(item.analysis){item.response.modules=await item.analysis.publish(db);item.response.analysisFreshness={state:'fresh',generatedAt:now.toISOString()};}
      else {const {rows:[old]}=await db.query<{response_json:{modules:unknown[];analysisFreshness:{state:string;generatedAt?:string}};revision:string}>(`SELECT i.response_json,i.revision FROM intel_insight_snapshot i JOIN intel_precompute_scope s ON s.key=i.scope_key
          WHERE s.key=$1 AND i.window_days=$2 AND i.acl_revision=$3 AND i.revision>=s.minimum_read_revision`,[key,item.days,acl]);
        const modules=old?.response_json.modules??[];
        item.response.modules=modules;
        missingAnalysis ||= modules.length===0;
        item.response.analysisFreshness=!modules.length?{state:'not_ready'}:String(old.revision)===String(row.revision)?old.response_json.analysisFreshness:{...old.response_json.analysisFreshness,state:'stale'};
      }
      await db.query(`INSERT INTO intel_insight_snapshot(scope_key,window_days,revision,acl_revision,generated_at,response_json) VALUES($1,$2,$3,$4,$5,$6)
        ON CONFLICT(scope_key,window_days) DO UPDATE SET revision=EXCLUDED.revision,acl_revision=EXCLUDED.acl_revision,generated_at=EXCLUDED.generated_at,response_json=EXCLUDED.response_json`,[key,item.days,row.revision,acl,now,item.response]);}
    await db.query(`UPDATE intel_precompute_scope SET light_refreshed_at=$2,analysis_refreshed_at=CASE WHEN $3 THEN $2 WHEN $4 THEN NULL ELSE analysis_refreshed_at END,
      analysis_data_revision=CASE WHEN $3 THEN revision WHEN $4 THEN NULL ELSE analysis_data_revision END,error_code=NULL,retry_at=NULL WHERE key=$1`,[key,now,Boolean(deep),missingAnalysis]);
  });
}

export async function nextPrecomputedScope(pool:Pool,turn:'light'|'analysis'|'tail'='light'){
  const {rows:[row]}=await pool.query<ScopeRow & {needs_light:boolean;run_analysis:boolean}>(`WITH eligible AS (
    SELECT s.*,
      (NOT seeded OR acl_revision<>(SELECT revision FROM intel_precompute_acl)
        OR EXISTS(SELECT 1 FROM intel_rollup_dirty d WHERE d.scope_key=s.key)
        OR light_refreshed_at IS NULL
        OR light_refreshed_at<now()-CASE WHEN priority<3 THEN interval '5 minutes' ELSE interval '24 hours' END) needs_light,
      (deep AND (analysis_refreshed_at IS NULL OR analysis_refreshed_at<now()-interval '15 minutes'
        OR (analysis_data_revision IS DISTINCT FROM revision AND analysis_refreshed_at<now()-interval '1 minute'))) needs_analysis
    FROM intel_precompute_scope s WHERE (retry_at IS NULL OR retry_at<now()) AND (
      (s.audience_id IS NULL AND (s.kind='baseline30' OR (s.kind='community' AND s.subject=ANY($2::text[])))) OR
      (s.kind='monitor' AND EXISTS (SELECT 1 FROM intel_monitor m WHERE m.id::text=s.subject AND m.owner_user_id=s.audience_id AND m.enabled)))
  ) SELECT *,needs_analysis AND light_refreshed_at IS NOT NULL AND ($1='analysis' OR NOT needs_light) AS run_analysis
    FROM eligible WHERE needs_light OR needs_analysis
    ORDER BY CASE WHEN $1='analysis' AND needs_analysis AND light_refreshed_at IS NOT NULL THEN 0
      WHEN $1='tail' AND priority=3 AND needs_light THEN 0
      WHEN priority<3 AND needs_light THEN 1 WHEN needs_light THEN 2 ELSE 3 END,
      CASE WHEN $1='analysis' AND needs_analysis THEN analysis_refreshed_at END NULLS FIRST,
      priority,light_refreshed_at NULLS FIRST,key LIMIT 1`,[turn,BASELINE30]);
  return row;
}

export function startPrecomputedWorker(pool:Pool,buildAnalysis:PrecomputedAnalysisBuilder,onError:(e:unknown)=>void){
  let stopped=false,pending:Promise<void>|undefined,lastSeed=0,nextCleanup=0,turn=0;
  const controller=new AbortController();
  const wake=()=>{if(stopped||pending)return;let more=false;pending=(async()=>{
    if(Date.now()-lastSeed>10*60000){await seedPrecomputedScopes(pool);lastSeed=Date.now();}
    const slot=turn++%6;
    const row=await nextPrecomputedScope(pool,slot===4?'analysis':slot===5?'tail':'light');
    if(row)try{await refreshPrecomputedScope(pool,row.key,row.run_analysis?buildAnalysis:undefined,controller.signal);}catch(error){if(stopped)return;await pool.query("UPDATE intel_precompute_scope SET retry_at=now()+interval '1 minute',error_code=$2 WHERE key=$1",[row.key,(error as {code?:string}).code??'refresh_failed']);onError(error);}
    // Retention is independent of snapshot invalidation. Use the leading
    // bucket_at index column and drain a backlog in bounded batches.
    if(Date.now()>=nextCleanup){
      nextCleanup=Date.now()+600_000;
      const removed=await pool.query(`DELETE FROM intel_rollup_bucket WHERE (bucket_at,bucket_size,scope_kind,scope_id,platform) IN (
        SELECT bucket_at,bucket_size,scope_kind,scope_id,platform FROM intel_rollup_bucket
        WHERE bucket_at<now()-interval '14 days' AND (bucket_size='6h' OR bucket_at<now()-interval '180 days')
        ORDER BY bucket_at LIMIT 1000)`);
      if(removed.rowCount===1000)nextCleanup=Date.now()+5000;
    }
    more=Boolean(row);
  })().catch(onError).finally(()=>{pending=undefined;if(more&&!stopped)setImmediate(wake);});};
  const timer=setInterval(wake,1000);timer.unref();wake();return {wake,async stop(){stopped=true;clearInterval(timer);controller.abort();await pending;}};
}

export async function readPrecomputedOverview(pool:Pool,actor:Actor,kind:'community'|'baseline30'|'monitor',subject:string,days:number){
  if(![7,30,90].includes(days))fail(422,'Precomputed windows are 7, 30 or 90 days');
  if(actor.allowedSourceIds!==null)return {schemaVersion:'analytics-v3',scopeCoverage:{state:'restricted',counts:null,reasonCode:'custom_source_scope'},freshness:{state:'not_ready',generatedAt:null},modules:[]};
  // Community seeds use the guest principal. Authenticated readers need their live scope,
  // including authorized monitor-only and owned batches.
  if(kind==='community'&&actor.userId!==GUEST)return {schemaVersion:'analytics-v3',scopeCoverage:{state:'not_ready',counts:null,reasonCode:'public_snapshot_audience'},freshness:{state:'not_ready',generatedAt:null},modules:[]};
  const audience=kind==='monitor'?await authorizedMonitorOwner(pool,actor,subject):null,key=scopeKey(audience,kind,subject);
  return readSnapshot(pool, key, days);
}

async function readSnapshot(pool: Pool, key: string, days: number, trendOnly = false) {
  const projection = trendOnly
    ? "jsonb_build_object('monitorTrend', i.response_json->'monitorTrend', 'window', i.response_json->'window', 'freshness', i.response_json->'freshness')"
    : 'i.response_json';
  const {rows:[snapshot]}=await pool.query<{response_json:Record<string,unknown>;revision:string;current_revision:string;safe_revision:boolean;acl_revision:string;current_acl:string}>(`SELECT ${projection} AS response_json,i.revision,s.revision current_revision,i.revision>=s.minimum_read_revision safe_revision,i.acl_revision,a.revision current_acl
    FROM intel_insight_snapshot i JOIN intel_precompute_scope s ON s.key=i.scope_key CROSS JOIN intel_precompute_acl a WHERE i.scope_key=$1 AND i.window_days=$2`,[key,days]);
  if(!snapshot||String(snapshot.acl_revision)!==String(snapshot.current_acl)||!snapshot.safe_revision)return {schemaVersion:'analytics-v3',scopeKey:key,scopeCoverage:{state:'not_ready',counts:null,reasonCode:snapshot?'input_changed':'backfill_pending'},freshness:{state:'not_ready',generatedAt:null},modules:[]};
  if(String(snapshot.revision)!==String(snapshot.current_revision))return {...snapshot.response_json,freshness:{...(snapshot.response_json.freshness as object),state:'stale'}};
  return snapshot.response_json;
}

export async function readMonitorTrend(pool: Pool, actor: Actor, id: string, days: number): Promise<MonitorTrendDto> {
  // A staff viewer's live posts may differ from the owner's snapshot. Never mix
  // audiences, or reuse an unrestricted snapshot for a source-limited key.
  if (actor.allowedSourceIds === null && await authorizedMonitorOwner(pool, actor, id) === actor.userId) {
    const snapshot = await readSnapshot(pool, scopeKey(actor.userId, 'monitor', id), days, true) as {
      monitorTrend?: Pick<MonitorTrendDto, 'current' | 'previous' | 'communities'>;
      window: MonitorTrendDto['window']; freshness: { state: string; generatedAt: string };
    };
    const asOf = snapshot.freshness.generatedAt;
    if (snapshot.monitorTrend && Date.parse(asOf) >= Date.now() - 10 * 60000) {
      const { from, to } = snapshot.window;
      return { ...snapshot.monitorTrend, window: { from, to },
        freshness: { mode: 'precomputed', asOf, stale: snapshot.freshness.state === 'stale' } };
    }
  }
  return withHeavyRead(signal => transaction(pool, async db => {
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const [{ monitor, sourceIds }] = await loadMonitor(db, actor, [id]);
    const now = Date.now();
    const at = (period: number) => new Date(now - period * days * 86400000).toISOString();
    const period = async (offset: number) => {
      const compiled = await compileAnalyticsScope(db, actor, {
        universe: 'authorized', monitorIds: [id], sourceIds,
        communities: monitor.config.bindingMode === 'bind_existing' ? monitor.config.subreddits : undefined,
        timeBasis: 'published_at_or_first_seen', window: { from: at(offset+1), to: at(offset) },
      }, resolve, new Date(now), { projection: 'p.code AS platform,c.kind,COALESCE(c.created_at_source,c.first_seen_at) AS ts,c.metric_comments' });
      return (await monitorBuckets(db, compiled, 86400)).days;
    };
    return { window: { from: at(1), to: at(0) }, freshness: { mode: 'live_snapshot' as const, asOf: at(0), stale: false },
      current: await period(0), previous: await period(1), communities: [] };
  }, signal));
}

export async function precomputedEvidencePrincipal(db:PoolClient,actor:Actor,key:string){
  const {rows:[row]}=await db.query<ScopeRow>('SELECT * FROM intel_precompute_scope WHERE key=$1',[key]);
  if(!row||actor.allowedSourceIds!==null)fail(404,'Overview snapshot not found');
  if(row.kind==='monitor'){
    if(await authorizedMonitorOwner(db,actor,row.subject)!==row.audience_id)fail(409,'Monitor input changed');
  }else if(row.audience_id!==null&&row.audience_id!==actor.userId)fail(404,'Overview snapshot not found');
  const principal=row.audience_id===actor.userId?actor:await actorFor(db,row.audience_id);
  return {row,principal};
}

export async function loadPrecomputedEvidenceScope(db:PoolClient,actor:Actor,snapshotId:string){
  let token:unknown;try{token=JSON.parse(Buffer.from(snapshotId.slice('overview:'.length),'base64url').toString());}catch{fail(422,'Invalid overview snapshot');}
  if(!Array.isArray(token)||token.length!==5)fail(422,'Invalid overview snapshot');
  const [key,days,revision,acl,at]=token;
  if(typeof key!=='string'||![7,30,90].includes(days)||typeof at!=='number')fail(422,'Invalid overview snapshot');
  const {row,principal}=await precomputedEvidencePrincipal(db,actor,key);
  const {rows:[snapshot]}=await db.query<{response_json:{snapshotId:string;resolvedScope:Scope}}>('SELECT response_json FROM intel_insight_snapshot WHERE scope_key=$1 AND window_days=$2',[key,days]);
  if(!snapshot||snapshot.response_json.snapshotId!==snapshotId||String(row.revision)!==revision||await aclRevision(db)!==acl)fail(409,'Overview input changed');
  return {principal,scope:snapshot.response_json.resolvedScope};
}

type DirectoryInput = Static<typeof CommunityListQuery>;

export function communityDirectoryWindow(input: DirectoryInput) {
  if ((input.from || input.to) && (!input.summary || !input.from || !input.to || input.window || input.days))
    fail(422,'Use summary=true and from/to alone for an absolute directory window');
  if (input.timeBasis && !input.summary) fail(422,'Use summary=true with a directory clock');
  const to = input.to ? new Date(input.to).getTime() : Date.now();
  const from = input.from ? new Date(input.from).getTime() : to - (input.window ? Number(input.window.slice(0,-1)) : input.days ?? 30)*86400000;
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from || to-from > 90*86400000)
    fail(422,'Use a directory window of up to 90 days');
  return {from:new Date(from).toISOString(),to:new Date(to).toISOString(),timeBasis:input.timeBasis ?? 'published' as const};
}

type DirectoryOverview = { subreddit: string; overview: Record<string, unknown> };
type LegacyDirectory = { items: (DirectoryOverview & { collectionState: string })[]; nextCursor: string | null };
type DirectoryPage = { nextCursor: string | null } & (
  { window: CommunityDirectory['window']; items: { subreddit: string; summary: CommunityDirectorySummary }[] }
  | { items: DirectoryOverview[] }
);
const directoryCaches = new WeakMap<Pool, SwrCache<DirectoryPage>>();

export async function readCommunityDirectory(pool:Pool,actor:Actor,input:DirectoryInput & {summary:true}):Promise<CommunityDirectory>;
export async function readCommunityDirectory(pool:Pool,actor:Actor,input:DirectoryInput):Promise<CommunityDirectory | LegacyDirectory>;
export async function readCommunityDirectory(pool:Pool,actor:Actor,input:DirectoryInput):Promise<CommunityDirectory | LegacyDirectory>{
  const range = communityDirectoryWindow(input);
  // Resolve the current binding on every read. The scope-only overload skips watchlist deltas and targets.
  const monitor = input.monitorId ? (await loadMonitor(pool, actor, [input.monitorId]))[0] : undefined;
  const sourceIds = monitor?.sourceIds;
  const filter = monitor?.monitor.config.bindingMode === 'bind_existing' ? { communities: monitor.monitor.config.subreddits } : {};
  const load = () => queryDirectoryPage(pool, actor, input, range, sourceIds, filter);
  let page: DirectoryPage;
  if (actor.userId === GUEST) {
    page = await load();
  } else {
    let cache = directoryCaches.get(pool);
    if (!cache) {
      cache = new SwrCache({ maxEntries: 64, freshMs: 10_000, staleMs: 30_000 });
      directoryCaches.set(pool, cache);
    }
    const key = JSON.stringify([await readContentRevision(pool), actor.userId, actor.role, actor.clientKind,
      actor.allowedSourceIds, sourceIds, filter, input]);
    // Keep a relative window and its counts together, including during background refresh.
    page = await cache.get(key, load);
  }
  const states = page.items.length ? await communityCollectionStates(pool, actor, page.items.map(r => r.subreddit)) : new Map<string, 'historical'>();
  const state = (name: string) => states.get(name) ?? 'historical' as const;
  if ('window' in page) return { ...page, items: page.items.map(r => ({
    ...r, collectionState: state(r.subreddit), summary: { ...r.summary },
  })) };
  return { ...page, items: page.items.map(r => ({ ...r, collectionState: state(r.subreddit) })) };
}

async function queryDirectoryPage(pool: Pool, actor: Actor, input: DirectoryInput, range: CommunityDirectory['window'],
  sourceIds: string[] | undefined, filter: { communities?: string[] }): Promise<DirectoryPage> {
  const compiled=compileContentFilter(actor,filter,sourceIds,{},false,contentVisibility(actor));
  const useServerSort = Boolean(input.summary && input.sort);
  const queryAfter = useServerSort ? '' : (input.after ?? '');
  const queryLimit = useServerSort ? 500 : (input.limit ?? 100) + 1;
  const values=[...compiled.values,queryAfter,`%${(input.search??'').replace(/[\\%_]/g,'\\$&').toLowerCase()}%`,queryLimit];
  // Start at the source's discovery index and stop on its first visible match.
  // Keep the PK lookup correlated: otherwise PostgreSQL can rescan all content
  // for each source to evaluate the case-insensitive community comparison.
  const direct = `EXISTS (SELECT 1 FROM content_discovery d
    CROSS JOIN LATERAL (SELECT id,community_name,source_id FROM content WHERE id=d.content_id OFFSET 0) c
    WHERE d.collection_source_id=cs.id AND lower(c.community_name)=lower(cs.target->>'community')
      AND ${compiled.discovery} ${filter.communities ? 'AND ' + compiled.text : ''}
      ${input.view === 'historical' ? 'AND c.source_id=cs.platform_id' : ''} OFFSET 0)`;
  const {rows}=await pool.query<{subreddit:string}>(input.view==='historical'
    ? `WITH names AS MATERIALIZED (
        SELECT DISTINCT c.community_name FROM content c WHERE c.source_id=(SELECT id FROM source WHERE code='reddit')
          AND lower(c.community_name)>$${values.length-2} AND lower(c.community_name) LIKE $${values.length-1}),
      direct AS MATERIALIZED (
        SELECT DISTINCT lower(cs.target->>'community') subreddit FROM collection_source cs
        WHERE cs.platform_id=(SELECT id FROM source WHERE code='reddit') AND cs.target->>'type'='community'
          AND ${direct})
      SELECT DISTINCT lower(n.community_name) subreddit FROM names n
      WHERE NOT EXISTS (SELECT 1 FROM direct WHERE direct.subreddit=lower(n.community_name))
        AND EXISTS (SELECT 1 FROM ${contentSourceTables} WHERE c.source_id=(SELECT id FROM source WHERE code='reddit')
          AND c.community_name=n.community_name AND ${compiled.text})
      ORDER BY subreddit LIMIT $${values.length}`
    : `SELECT DISTINCT lower(cs.target->>'community') subreddit FROM collection_source cs
      WHERE cs.platform_id=(SELECT id FROM source WHERE code='reddit') AND cs.target->>'type'='community'
        AND lower(cs.target->>'community')>$${values.length-2} AND lower(cs.target->>'community') LIKE $${values.length-1}
        AND ${direct}
      ORDER BY subreddit LIMIT $${values.length}`,values);
  const candidates = useServerSort ? rows : rows.slice(0, input.limit ?? 100);
  if(input.summary){
    if(!candidates.length) return {window:range,items:[],nextCursor:null};
    // community_name is normalized on write; keep the indexed column bare.
    const prevFromIso = new Date(2 * Date.parse(range.from) - Date.parse(range.to)).toISOString();
    const scope=compileContentFilter(actor,{...filter,communities:candidates.map(r=>r.subreddit),platform:'reddit',kinds:['post','comment'],availableOnly:true,timeBasis:range.timeBasis},sourceIds,{},false,contentVisibility(actor));
    const bind=(value:unknown)=>'$'+scope.values.push(value);
    const prevFromP=bind(prevFromIso),from=bind(range.from),to=bind(range.to);
    const {rows:summaries}=await pool.query<{subreddit:string;p90_eng:number|null;sum_score:number;active_days:number;controversy:number|null;titles:string[]|null;summary:CommunityDirectorySummary}>(`WITH sample AS MATERIALIZED (
      SELECT c.id,c.community_name subreddit,c.kind,c.author_handle,c.metric_score,c.upvote_ratio,
        c.created_at_source,${scope.timeExpression} ts,c.engagement_score,c.velocity_score,c.title IS NOT NULL has_title
      FROM ${contentSourceTables} WHERE ${scope.text}
        AND ${scope.timeExpression}>=${prevFromP}::timestamptz AND ${scope.timeExpression}<${to}::timestamptz
    ), daily AS MATERIALIZED (
      SELECT subreddit,(ts AT TIME ZONE 'UTC')::date AS day,
        count(*) FILTER(WHERE kind='post') posts,count(*) FILTER(WHERE kind='comment') comments,
        max(created_at_source) FILTER(WHERE kind='post') post_published,
        max(created_at_source) FILTER(WHERE kind='comment') comment_published
      FROM sample WHERE ts>=${from}::timestamptz GROUP BY 1,2
    ), totals AS MATERIALIZED (
      SELECT subreddit,sum(posts)::int posts,sum(comments)::int comments,max(post_published) post_published,max(comment_published) comment_published,
        count(*) FILTER(WHERE posts>0)::int active_days,
        coalesce(jsonb_agg(jsonb_build_object('day',day,'postCount',posts) ORDER BY day) FILTER(WHERE posts>0),'[]'::jsonb) trend
      FROM daily GROUP BY subreddit
    ), stats AS MATERIALIZED (
      SELECT subreddit,
        count(*) FILTER(WHERE ts<${from}::timestamptz AND kind='post')::int prev_posts,
        count(DISTINCT author_handle) FILTER(WHERE ts>=${from}::timestamptz AND author_handle IS NOT NULL)::int unique_authors,
        coalesce(sum(metric_score) FILTER(WHERE ts>=${from}::timestamptz AND kind='post' AND metric_score IS NOT NULL),0)::float8 sum_score,
        ${input.sort==='heat' ? `percentile_cont(0.9) WITHIN GROUP(ORDER BY engagement_score) FILTER(WHERE ts>=${from}::timestamptz AND kind='post')` : 'NULL'}::float8 p90_eng,
        ${input.sort==='controversial' ? `avg(1.0-abs(upvote_ratio-0.5)*2.0) FILTER(WHERE ts>=${from}::timestamptz AND kind='post')` : 'NULL'}::float8 controversy
      FROM sample GROUP BY subreddit
    ), posts AS MATERIALIZED (
      SELECT subreddit,id,ts,metric_score,engagement_score,velocity_score,has_title FROM sample
      WHERE ts>=${from}::timestamptz AND kind='post'
    ), representatives AS (
      SELECT DISTINCT ON(subreddit) subreddit,id FROM posts
      ORDER BY subreddit,engagement_score+0.5*velocity_score DESC,ts DESC,id
    ), top_drivers AS (
      SELECT DISTINCT ON(subreddit) subreddit,id AS driver_id,metric_score AS driver_score FROM posts
      WHERE metric_score IS NOT NULL
      ORDER BY subreddit,metric_score DESC,ts DESC,id
    ), ranked_titles AS (
      SELECT subreddit,id,row_number() OVER(PARTITION BY subreddit ORDER BY engagement_score DESC,id) rn
      FROM posts WHERE has_title
    ), terms AS (
      SELECT t.subreddit,array_agg(left(c.title,160) ORDER BY t.rn) titles
      FROM ranked_titles t JOIN content c ON c.id=t.id WHERE t.rn<=15 GROUP BY t.subreddit
    )
    SELECT st.subreddit,st.p90_eng,st.sum_score,coalesce(s.active_days,0)::int active_days,st.controversy,terms.titles,
      jsonb_build_object('postCount',coalesce(s.posts,0),'commentCount',coalesce(s.comments,0),
        'previousPostCount',coalesce(st.prev_posts,0),
        'deltaPct',CASE WHEN coalesce(st.prev_posts,0)>0 THEN round(((coalesce(s.posts,0)-st.prev_posts)::numeric/st.prev_posts)*100,2)::float8 END,
        'uniqueAuthors',coalesce(st.unique_authors,0),
        'topDriver',CASE WHEN td.driver_id IS NOT NULL THEN jsonb_build_object('postId',td.driver_id,'title',cd.title,
          'scoreSharePct',CASE WHEN coalesce(st.sum_score,0)>0 THEN round((greatest(td.driver_score,0)::numeric/st.sum_score::numeric)*100,2)::float8 END) END,
        'latestPostPublishedAt',s.post_published,'latestCommentPublishedAt',s.comment_published,
        'representativePost',CASE WHEN r.id IS NOT NULL THEN jsonb_build_object('id',r.id,'title',c.title) END,
        'trend',coalesce(s.trend,'[]'::jsonb)) summary
      FROM stats st LEFT JOIN totals s USING(subreddit) LEFT JOIN terms USING(subreddit)
      LEFT JOIN representatives r USING(subreddit) LEFT JOIN top_drivers td USING(subreddit)
      LEFT JOIN content c ON c.id=r.id LEFT JOIN content cd ON cd.id=td.driver_id`,scope.values);
    const emptySummary=():CommunityDirectorySummary=>({postCount:0,commentCount:0,previousPostCount:0,deltaPct:null,uniqueAuthors:0,topDriver:null,topTerms:[],latestPostPublishedAt:null,latestCommentPublishedAt:null,representativePost:null,trend:[]});
    const byName=new Map(summaries.map(r=>[r.subreddit,r]));
    const ordered = candidates.map(r => {
      const hit = byName.get(r.subreddit);
      return { subreddit: r.subreddit, summary: hit?.summary ?? emptySummary(), p90: hit?.p90_eng ?? 0, sumScore: hit?.sum_score ?? 0, activeDays: hit?.active_days ?? 0, controversy: hit?.controversy ?? null };
    });
    if (useServerSort) {
      ordered.sort((a, b) => {
        const score = (x: typeof a) => {
          switch (input.sort) {
            case 'posts': return x.summary.postCount;
            case 'comments': return x.summary.commentCount;
            case 'rising': return (x.summary.postCount - (x.summary.previousPostCount ?? 0)) * 1000 + (x.summary.deltaPct ?? 0);
            case 'consistent': return x.activeDays * 10000 + (x.summary.uniqueAuthors ?? 0);
            case 'controversial': return (x.controversy ?? Math.min(1, x.summary.commentCount / Math.max(x.sumScore + 5, 1))) * 10000 + x.summary.commentCount;
            default: return x.p90 * 100 + Math.log1p(Math.max(0, x.sumScore));
          }
        };
        return score(b) - score(a) || a.subreddit.localeCompare(b.subreddit);
      });
    }
    const startIdx = useServerSort && input.after ? ordered.findIndex(x => x.subreddit === input.after) + 1 : 0;
    const pageLimit = input.limit ?? 100;
    const pageSlice = useServerSort ? ordered.slice(startIdx, startIdx + pageLimit) : ordered;
    const pageNext = useServerSort
      ? (startIdx + pageSlice.length < ordered.length ? pageSlice.at(-1)!.subreddit : null)
      : (rows.length > candidates.length ? candidates.at(-1)!.subreddit : null);
    return { window: range, nextCursor: pageNext, items: pageSlice.map(({ subreddit, summary }) => {
      const titles = byName.get(subreddit)?.titles ?? [];
      const docs = titles.map(title => ({ title, excerpt: null, hashtags: [] }));
      const topTerms = docs.length ? extractCooccurringTerms(docs, [subreddit], 3).map(t => t.term) : [];
      return { subreddit, summary: { ...summary, topTerms } };
    }) };
  }
  const selected=candidates;
  const nextCursor=rows.length>selected.length?selected.at(-1)!.subreddit:null;
  const days=input.window?Number(input.window.slice(0,-1)):input.days??30;
  if(![7,30,90].includes(days))fail(422,'Precomputed windows are 7, 30 or 90 days');
  // Fetch all snapshots in one query. Authenticated readers retain their audience/restriction response.
  const overviews=new Map<string,Record<string,unknown>>();
  if(actor.allowedSourceIds===null && actor.userId===GUEST && selected.length){
    const {rows:snapshots}=await pool.query<{subject:string;response_json:Record<string,unknown>;safe_revision:boolean;acl_revision:string;current_acl:string;revision:string;current_revision:string}>(`
      SELECT s.subject,i.response_json,i.revision,i.acl_revision,s.revision current_revision,
        i.revision>=s.minimum_read_revision safe_revision,a.revision current_acl
      FROM intel_precompute_scope s JOIN intel_insight_snapshot i ON i.scope_key=s.key CROSS JOIN intel_precompute_acl a
      WHERE s.audience_id IS NULL AND s.kind='community' AND s.subject=ANY($1::text[]) AND i.window_days=$2`,[selected.map(r=>r.subreddit),days]);
    for(const s of snapshots){
      const key=scopeKey(null,'community',s.subject);
      overviews.set(s.subject,String(s.acl_revision)!==String(s.current_acl)||!s.safe_revision
        ? {schemaVersion:'analytics-v3',scopeKey:key,scopeCoverage:{state:'not_ready',counts:null,reasonCode:'input_changed'},freshness:{state:'not_ready',generatedAt:null},modules:[]}
        : String(s.revision)!==String(s.current_revision)?{...s.response_json,freshness:{...(s.response_json.freshness as object),state:'stale'}}:s.response_json);
    }
  }
  return {items:selected.map(r=>({subreddit:r.subreddit,overview:overviews.get(r.subreddit)??{
    schemaVersion:'analytics-v3',...(actor.allowedSourceIds===null&&actor.userId===GUEST?{scopeKey:scopeKey(null,'community',r.subreddit)}:{}),
    scopeCoverage:{state:actor.allowedSourceIds!==null?'restricted':'not_ready',counts:null,reasonCode:actor.allowedSourceIds!==null?'custom_source_scope':actor.userId!==GUEST?'public_snapshot_audience':'backfill_pending'},
    freshness:{state:'not_ready',generatedAt:null},modules:[]}})),nextCursor};
}
export async function bindExistingCommunity(pool:Pool,actor:Actor,raw:string){
  const subreddit=raw.replace(/^r\//i,'').toLowerCase();
  return transaction(pool,async db=>{
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended('community-bind:' || $1 || ':' || $2,0))",[actor.userId,subreddit]);
    const {rows:[old]}=await db.query<{id:string;enabled:boolean}>(`SELECT id,enabled FROM intel_monitor WHERE owner_user_id=$1 AND kind='community_bundle'
      AND config->>'bindingMode'='bind_existing' AND config->'subreddits'=to_jsonb(ARRAY[$2::text]) ORDER BY created_at LIMIT 1`,[actor.userId,subreddit]);
    if(old)return {monitorId:old.id,scopeKey:scopeKey(actor.userId,'monitor',old.id),enabled:old.enabled};
    const compiled=compileContentFilter(actor,{communities:[subreddit]},undefined,{},false,contentVisibility(actor));
    const {rows}=await db.query<{id:string}>(`SELECT DISTINCT d.collection_source_id id FROM content c
      JOIN content_discovery d ON d.content_id=c.id JOIN collection_source cs ON cs.id=d.collection_source_id
      JOIN source p ON p.id=c.source_id WHERE ${compiled.text} AND ${compiled.discovery}`,compiled.values);
    if(!rows.length)fail(404,'Community stored content not found');
    const id=randomUUID();
    await db.query(`INSERT INTO intel_monitor(id,owner_user_id,kind,name,config,schedule_interval_hours,daily_item_budget,enabled)
      VALUES($1,$2,'community_bundle',$3,$4,24,NULL,false)`,[id,actor.userId,`r/${subreddit}`,{platforms:['reddit'],subreddits:[subreddit],bindingMode:'bind_existing'}]);
    await db.query(`INSERT INTO intel_monitor_source(monitor_id,collection_source_id,role,target_label)
      SELECT $1,id,'bundle_member',$3 FROM unnest($2::uuid[]) id`,[id,rows.map(r=>r.id),`r/${subreddit}`]);
    await db.query(`INSERT INTO intel_monitor_target(id,monitor_id,target_kind,target_value,platform)
      VALUES($1,$2,'subreddit',$3,'reddit')`,[randomUUID(),id,subreddit]);
    return {monitorId:id,scopeKey:scopeKey(actor.userId,'monitor',id),enabled:false};
  });
}

export async function communityCollectionStates(pool:Pool,actor:Actor,names:string[]){
  const {rows}=await pool.query<{name:string;id:string;primary_provider:string;blocked:boolean;scheduled:boolean}>(
    `SELECT lower(cs.target->>'community') name,cs.id,cs.primary_provider,cs.automatic_collection_blocked blocked,
      cs.state='active' AND cs.delivery_mode='pull' AND cs.schedule @> '{"enabled":true}' AND cs.next_due_at IS NOT NULL AS scheduled
    FROM collection_source cs WHERE cs.target->>'type'='community'
      AND lower(cs.target->>'community')=ANY($1::text[]) AND ($2::uuid[] IS NULL OR cs.id=ANY($2))
      AND ($3::boolean OR NOT EXISTS(SELECT 1 FROM collection_batch b WHERE b.collection_source_id=cs.id AND b.visibility='private' AND b.created_by_user_id<>$4 AND b.discarded_at IS NULL))
    `,[names,actor.allowedSourceIds,actor.role!=='viewer',actor.userId]);
  const worker = rows.some(row => row.scheduled && !row.blocked) ? await readAutomaticCollectionPolicy(pool) : undefined;
  const priority = { paused: 0, blocked: 1, offline: 2, provider_disabled: 3, excluded: 4, manual_only: 5, collecting: 6 };
  const states = new Map<string, keyof typeof priority>();
  for (const row of rows) {
    const state = row.blocked ? 'blocked' : !row.scheduled ? 'paused'
      : !worker ? 'offline' : automaticRestriction(worker,row.primary_provider,row.id)?.status ?? 'collecting';
    const prior = states.get(row.name);
    if (!prior || priority[state] > priority[prior]) states.set(row.name,state);
  }
  return states;
}
