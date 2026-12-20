import type { PoolClient } from "pg";
import type { Actor } from "../../../packages/contracts/src/access";
import type { Scope } from "../../../packages/contracts/src/analytics-scope";
import { compileContentFilter } from "../content/index";
import { resolveAnalyticsScopeAccess } from "./scope";

export async function analyticsEvidenceContext(db:PoolClient,actor:Actor,scope:Scope,ids:string[]){
  const access=await resolveAnalyticsScopeAccess(db,actor,scope);
  const base=compileContentFilter(actor,{sourceIds:scope.sourceIds,batchIds:scope.batchIds,researchId:scope.researchId},access.sourceIds,{},access.pullOnly,access.visibility);
  const idsParam=`$${base.values.length+1}`;
  const parents=await db.query<{child_id:string;relation:string;content_id:string;kind:string;title:string|null;body:string|null;score:number|null}>(
    `SELECT child.id child_id,r.v->>'relation' relation,c.id content_id,c.kind,c.title,LEFT(c.body_text,800) body,c.metric_score score
     FROM content child CROSS JOIN LATERAL jsonb_array_elements(child.content_references) r(v)
     JOIN content c ON c.source_id=child.source_id AND c.kind=r.v->>'kind' AND c.external_id=r.v->>'externalId'
     JOIN source p ON p.id=c.source_id
     WHERE child.id=ANY(${idsParam}::uuid[]) AND r.v->>'relation' IN ('reply_to','thread_root')
       AND c.availability='available' AND ${base.text}`,[...base.values,ids]);
  const comments=await db.query<{root_id:string;content_id:string;title:string|null;body:string|null;score:number|null;total:number}>(
    `WITH comments AS (
       SELECT root.id root_id,c.id content_id,c.title,LEFT(c.body_text,800) body,c.metric_score score,
         COUNT(*) OVER(PARTITION BY root.id)::int total,
         ROW_NUMBER() OVER(PARTITION BY root.id ORDER BY c.metric_score DESC NULLS LAST,c.id) rank
       FROM content root JOIN content c ON c.source_id=root.source_id AND c.kind='comment'
         AND c.content_references @> jsonb_build_array(jsonb_build_object('relation','thread_root','kind',root.kind,'externalId',root.external_id))
       JOIN source p ON p.id=c.source_id
       WHERE root.id=ANY(${idsParam}::uuid[]) AND c.availability='available' AND ${base.text})
     SELECT * FROM comments WHERE rank<=5`,[...base.values,ids]);
  return new Map(ids.map(id=>[id,{parents:parents.rows.filter(r=>r.child_id===id).map(r=>({...r,contextOnly:true})),
    storedComments:comments.rows.filter(r=>r.root_id===id),storedCommentCount:comments.rows.find(r=>r.root_id===id)?.total??0}]));
}
