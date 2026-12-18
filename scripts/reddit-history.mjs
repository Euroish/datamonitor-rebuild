// Historical complement to live Reddit collection. Enumerate a fixed UTC interval
// without listing offsets, then let the authorized ingest caller reconcile IDs.
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';

const pageSize = 100;
const iso = seconds => new Date(seconds * 1000).toISOString();
// The projected field whitelist omits removed_by_category. Read whole pages to exclude removals.

export async function* historicalPosts(subreddit, from, to) {
  const name = subreddit.toLowerCase();
  const start = Math.ceil(Date.parse(from) / 1000), end = Math.ceil(Date.parse(to) / 1000);
  if (!/^[a-z0-9_]{2,40}$/.test(name) || !(start < end)) throw Error('Expected subreddit and increasing UTC boundaries');
  // Overlap both API edges by one second, then partition locally into [lo,hi).
  // Splitting saturated pages keeps ties together, including posts in the last second.
  const todo = [];
  for(let lo=start;lo<end;) {
    const hi = Math.min(end,(Math.floor(lo/86400)+1)*86400);
    todo.push([lo,hi]);
    lo=hi;
  }
  todo.reverse();
  while (todo.length) {
    const [lo,hi] = todo.pop();
    const url = new URL('https://arctic-shift.photon-reddit.com/api/posts/search');
    url.search = new URLSearchParams({ subreddit:name, sort:'asc', limit:String(pageSize), after:String(lo-1), before:String(hi) });
    const response = await fetch(url, {redirect:'error', signal:AbortSignal.timeout(30000)});
    if (!response.ok) throw Error(`History HTTP ${response.status} at ${iso(lo)}: ${(await response.text()).slice(0,100)}`);
    const {data} = await response.json();
    if (!Array.isArray(data)) throw Error('Expected historical post list');
    if (data.length >= pageSize) {
      if (hi-lo===1) throw Error(`Unresolved archive boundary at ${iso(lo)}`);
      const split = lo+Math.floor((hi-lo)/2);
      todo.push([split,hi],[lo,split]);
    } else {
      const records = new Map();
      for (const row of data) {
        if (!Number.isInteger(row.created_utc) || !/^[a-z0-9]+$/.test(row.id) || row.subreddit?.toLowerCase()!==name)
          throw Error('Unexpected archive post identity');
        if (row.created_utc>=lo && row.created_utc<hi) records.set('t3_'+row.id,row);
      }
      const visible = [...records].filter(([,r])=>r.title && !r.removed_by_category && r.author!=='[deleted]' &&
        !['[removed]','[deleted]'].includes(r.selftext) && !['[removed]','[deleted]'].includes(r.title));
      yield {from:iso(lo),to:iso(hi),listed:records.size,excluded:records.size-visible.length,visible};
    }
    if (todo.length) await wait(3000);
  }
}

// Only call for missing IDs: an archive must never replace newer live content or a tombstone.
export function archivePost(sourceId,row,fetchedAt) {
  const community = row.subreddit.toLowerCase();
  const post = {
    platform:'reddit',kind:'post',externalId:'t3_'+row.id,publishedAt:iso(row.created_utc),
    title:row.title,text:row.selftext || null,url:`https://www.reddit.com/r/${community}/comments/${row.id}/`,
    language:null,availability:'available',references:[],media:[],
    author:row.author ? {externalId:row.author_fullname??null,handle:row.author,displayName:null,url:null} : null,
    platformDetails:{platform:'reddit',community,flair:row.link_flair_text??null,nsfw:row.over_18??null},
  };
  // Archive retrieval time is provenance, not a provider observation of live engagement.
  if (row.retrieved_on) post.platformDetails.extensions={archiveRetrievedAt:iso(row.retrieved_on)};
  const sourceObservedAt = null;
  return {...post,fetchedAt,observation:{sourceId,provider:'external_ingest',sourceObservedAt,fetchedAt,
    timeBasis:'archive_initial',maturity:'initial',metrics:{},
    evidenceKey:createHash('sha256').update(JSON.stringify(['arctic-shift',post,sourceObservedAt])).digest('hex')}};
}

// An operator supplies an inventory of canonical IDs including tombstones.
// Never use a public search result as that inventory. No credentials for a census.
async function run() {
  const [subreddit,from,to,sourceId,inventory] = process.argv.slice(2);
  const known = new Set();
  let token, destination;
  if (sourceId) {
    if (!/^[0-9a-f-]{36}$/i.test(sourceId) || !inventory) throw Error('Expected push source UUID and canonical inventory path');
    for(const id of (await readFile(inventory,'utf8')).trim().split(/\s+/)) {
      if (!/^t3_[a-z0-9]+$/.test(id)) throw Error('Expected one Reddit post ID per line');
      known.add(id);
    }
    destination = new URL(process.env.COLLECT_API_URL.replace(/\/$/,'')+'/v1/sources/'+sourceId+'/ingest');
    if (destination.protocol!=='https:' || destination.username || destination.password || destination.search || destination.hash)
      throw Error('Expected HTTPS API base');
    token = (await readFile(process.env.COLLECT_API_TOKEN_FILE,'utf8')).trim();
  }
  for await(const {visible,...window} of historicalPosts(subreddit,from,to)) {
    let added=0, existing=0;
    if(sourceId) {
      const fetchedAt=new Date().toISOString();
      let items=[];
      const send=async()=>{
        const body=JSON.stringify({items});
        const idempotency=createHash('sha256').update(body).digest('hex');
        const response=await fetch(destination,{method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),
          headers:{Authorization:'Bearer '+token,'Content-Type':'application/json','Idempotency-Key':'history:'+idempotency},body});
        if(!response.ok) throw Error('Ingest HTTP '+response.status+' at '+window.from);
        const result=await response.json();
        if(result.accepted!==items.length || result.updated) throw Error('Refresh canonical inventory before resuming at '+window.from);
        added+=result.added;
        items=[];
      };
      for(const [id,row] of visible) {
        if(known.has(id)) {existing++;continue;}
        const post=archivePost(sourceId,row,fetchedAt);
        if(Buffer.byteLength(JSON.stringify({items:[...items,post]}))>1024*1024 && items.length) await send();
        items.push(post);
      }
      if(items.length) await send();
    }
    console.log(JSON.stringify({...window,visible:visible.length,...(sourceId ? {existing,added} : {})}));
  }
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) await run();
