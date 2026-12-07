import { createHash } from "node:crypto";
import type { AnalyticsModule } from "../../../packages/contracts/src/analytics";
import type { NeedBucket, TextReference } from "../../../packages/contracts/src/research-findings";
import { tokenizeText, extractTfIdfKeywords } from "../../shared/text/analysis";
import { findCommercialNeeds } from "../../shared/text/need-expressions";
import { clauses, sentences, type AnalyticsDocument } from "./analytics-text";

export const PAIN_METHOD = "statistical-pain-clusters-v2";
type Parameters = Extract<AnalyticsModule,{id:"pain_points"}>["parameters"];
type Fields = {expectation:TextReference|null;constraint:TextReference|null;alternative:TextReference|null};
type Candidate = {doc:AnalyticsDocument;bucket:NeedBucket;ref:TextReference;terms:Set<string>;fields:Fields;duplicateOf:Candidate|null};
const patterns = {
  expectation:/\b(?:i|we)\s+(?:need|want|wish|hope|would\s+like)\b|\b(?:must|should)\s+(?:support|allow|provide|work)\b|(?:我|我们)?(?:需要|希望|想要)|最好|期望/iu,
  constraint:/\b(?:must|cannot|can['’]t|without|only|under|less\s+than|budget|limited\s+to|at\s+most)\b|必须|只能|不能|预算|不得|不超过|离线|隐私/iu,
  alternative:/\b(?:alternatives?\s+to|switch(?:ing)?\s+(?:from|to)|instead\s+of|replac(?:e|ing)|migrat(?:e|ing)\s+(?:to|from))\b|替代|平替|改用|换成|切换到/iu
};
const normalized=(text:string)=>text.normalize("NFKC").toLowerCase().replace(/[\p{P}\p{S}\s]+/gu,"");
function explicitFields(context:ReturnType<typeof sentences>):Fields {
  const fields:Fields={expectation:null,constraint:null,alternative:null};
  for(const key of Object.keys(patterns) as Array<keyof Fields>){
    for(const part of context){const match=patterns[key].exec(part.text);
      if(match&&!/\b(?:not|never|no)\s*$|(?:不|无需|不用)$/iu.test(part.text.slice(0,match.index))){fields[key]=part.ref;break;}}
  }
  return fields;
}
export function analyzePainPoints(documents:AnalyticsDocument[],parameters:Parameters){
  const candidates:Candidate[]=[];
  for(const doc of [...documents].sort((a,b)=>a.id.localeCompare(b.id))){
    const sourceSentences=sentences(doc);
    for(const part of clauses(doc))for(const hit of findCommercialNeeds(part.text,0)){
      if(parameters.intents&&!parameters.intents.includes(hit.bucket))continue;
      const cueTerms=new Set(tokenizeText(hit.text));
      const terms=new Set(tokenizeText(part.text,{maxTokensPerDoc:120}).filter(t=>!cueTerms.has(t)));
      const at=sourceSentences.findIndex(s=>s.ref.field===part.ref.field&&s.ref.start<=part.ref.start&&s.ref.end>=part.ref.end);
      const context=sourceSentences.slice(at,at+4).filter((s,i)=>s.ref.field===part.ref.field&&(i===0||findCommercialNeeds(s.text,0).length===0||patterns.alternative.test(s.text)));
      candidates.push({doc,bucket:hit.bucket,ref:part.ref,terms,fields:explicitFields(context),duplicateOf:null});
    }
  }
  const frequencies=new Map<string,number>();
  for(const c of candidates)for(const t of c.terms)frequencies.set(t,(frequencies.get(t)??0)+1);
  const weight=(term:string)=>1+Math.log((candidates.length+1)/((frequencies.get(term)??0)+1));
  function similarity(a:Set<string>,b:Set<string>){
    let intersection=0,union=0,shared=0;
    for(const t of new Set([...a,...b])){union+=weight(t);if(a.has(t)&&b.has(t)){intersection+=weight(t);shared++;}}
    return {score:union?intersection/union:0,shared};
  }
  const groups:Array<{key:string;seed:Candidate;members:Candidate[]}>=[];
  const index=new Map<string,number[]>(),exact=new Map<string,Candidate>(),membership=new Map<Candidate,number>();
  for(const c of candidates){
    const key=c.bucket+(parameters.groupByCommunity?`:${c.doc.platform}:${c.doc.community??"unknown"}`:"");
    const duplicateKey=key+":"+normalized(c.ref.text);
    c.duplicateOf=exact.get(duplicateKey)??null;
    const rare=[...c.terms].sort((a,b)=>(frequencies.get(a)??0)-(frequencies.get(b)??0)||a.localeCompare(b)).slice(0,12);
    const scores=new Map<number,number>();
    for(const term of rare)for(const id of (index.get(key+":"+term)??[]).slice(-128))scores.set(id,(scores.get(id)??0)+weight(term));
    const possible=[...scores].sort((a,b)=>b[1]-a[1]||a[0]-b[0]).slice(0,64).map(([id])=>id);
    let best:number|undefined,score=0;
    for(const id of possible){const match=similarity(c.terms,groups[id].seed.terms);
      if(match.shared>=2&&match.score>=0.22&&match.score>score){best=id;score=match.score;}
      if(!c.duplicateOf&&match.score>=0.9&&normalized(c.ref.text).length>=0.9*normalized(groups[id].seed.ref.text).length&&normalized(groups[id].seed.ref.text).length>=0.9*normalized(c.ref.text).length)c.duplicateOf=groups[id].seed;
    }
    // Exact short cues share a cluster even when no informative tokens remain.
    if(c.duplicateOf)best=membership.get(c.duplicateOf);
    if(best===undefined){best=groups.length;groups.push({key,seed:c,members:[]});
      for(const term of rare){const ids=index.get(key+":"+term)??[];ids.push(best);index.set(key+":"+term,ids);}}
    groups[best].members.push(c);membership.set(c,best);exact.set(duplicateKey,c.duplicateOf??c);
  }
  const nodes:Record<string,TextReference[]>={};
  const clusters=groups.flatMap(group=>{
    const unique=group.members.filter(c=>!c.duplicateOf);
    const contentCount=new Set(unique.map(c=>c.doc.id)).size;
    if(contentCount<(parameters.minClusterSize??1))return [];
    const terms=extractTfIdfKeywords(unique.map(c=>({clauses:[tokenizeText(c.ref.text)]})),6);
    const id=createHash("sha256").update(group.key+":"+normalized(group.seed.ref.text)).digest("hex").slice(0,16);
    const chosen:Candidate[]=[];
    while(chosen.length<3){let best:Candidate|undefined,bestScore=-Infinity;
      for(const c of unique){if(chosen.some(p=>p.doc.id===c.doc.id))continue;
        const relevance=similarity(c.terms,group.seed.terms).score;
        const redundancy=Math.max(0,...chosen.map(p=>similarity(c.terms,p.terms).score));
        const mmr=0.7*relevance-0.3*redundancy;if(mmr>bestScore){best=c;bestScore=mmr;}}
      if(!best)break;chosen.push(best);
    }
    const fields:Fields={expectation:null,constraint:null,alternative:null};
    for(const key of Object.keys(fields) as Array<keyof Fields>)fields[key]=unique.find(c=>c.fields[key])?.fields[key]??null;
    nodes[`pain:${id}`]=[...unique.map(c=>c.ref),...Object.values(fields).filter((ref):ref is TextReference=>ref!==null)];
    return [{id,bucket:group.seed.bucket,label:terms.slice(0,3).map(t=>t.term).join(" / ")||group.seed.ref.text.slice(0,80),
      summary:`${contentCount} distinct stored contents mention ${group.seed.bucket}.`,contentCount,rawContentCount:new Set(group.members.map(c=>c.doc.id)).size,
      duplicateCount:new Set(group.members.map(c=>c.doc.id)).size-contentCount,
      uniqueAuthorCount:new Set(unique.flatMap(c=>c.doc.author?[`${c.doc.platform}:${c.doc.author}`]:[])).size,
      communities:[...new Set(unique.map(c=>`${c.doc.platform}:${c.doc.community??"unknown"}`))],terms,...fields,examples:chosen.map(c=>c.ref)}];
  }).sort((a,b)=>b.contentCount-a.contentCount||a.id.localeCompare(b.id));
  return {clusters,nodes,rawMatchedCount:new Set(candidates.map(c=>c.doc.id)).size,
    deduplicatedMatchedCount:new Set(candidates.filter(c=>!c.duplicateOf).map(c=>c.doc.id)).size};
}
