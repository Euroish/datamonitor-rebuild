import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { Scope } from '../../../packages/contracts/src/analytics-scope';

export const scopeKey=(audience:string|null,kind:string,subject:string)=>createHash('sha256').update(JSON.stringify([audience,kind,subject])).digest('hex');

// Queue the exact monitor scope in the same lifecycle transaction. New tracking
// becomes eligible immediately instead of waiting for the periodic seed sweep.
export async function syncMonitorPrecomputedScope(db:PoolClient,id:string) {
  const {rows:[m]}=await db.query(`SELECT m.owner_user_id,m.enabled,m.config,
    ARRAY(SELECT collection_source_id FROM intel_monitor_source WHERE monitor_id=m.id ORDER BY collection_source_id) AS sources
    FROM intel_monitor m WHERE m.id=$1`,[id]);
  const scope:Scope={universe:'authorized',monitorIds:[id],sourceIds:m.sources,
    ...(m.config.bindingMode==='bind_existing'?{communities:m.config.subreddits}:{}),
    window:{preset:'90d'},timeBasis:'published_at_or_first_seen'};
  await db.query(`INSERT INTO intel_precompute_scope(key,audience_id,kind,subject,scope_json,priority,deep)
    VALUES($1,$2,'monitor',$3,$4,0,$5) ON CONFLICT(key) DO UPDATE SET scope_json=EXCLUDED.scope_json,deep=EXCLUDED.deep,
      minimum_read_revision=CASE WHEN intel_precompute_scope.scope_json=EXCLUDED.scope_json THEN intel_precompute_scope.minimum_read_revision ELSE intel_precompute_scope.revision+1 END,
      seeded=CASE WHEN intel_precompute_scope.scope_json=EXCLUDED.scope_json THEN intel_precompute_scope.seeded ELSE false END,
      revision=intel_precompute_scope.revision+CASE WHEN intel_precompute_scope.scope_json=EXCLUDED.scope_json THEN 0 ELSE 1 END
      WHERE (intel_precompute_scope.scope_json,intel_precompute_scope.deep) IS DISTINCT FROM (EXCLUDED.scope_json,EXCLUDED.deep)`,
    [scopeKey(m.owner_user_id,'monitor',id),m.owner_user_id,id,scope,m.enabled]);
}
