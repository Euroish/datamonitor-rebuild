import { fail } from "../../shared/errors";
import type { AnalyticsModule, ModuleId } from "../../../packages/contracts/src/analytics";
import type { TextReference, DeepResearchDocument } from "../../../packages/contracts/src/research-findings";
import { literalPattern } from "../../shared/text/features";
import { scoreBilingualSentiment } from "../../shared/text/sentiment";
import { tokenizeClauses, extractTfIdfKeywords, computeDistinctiveTermsForGroups } from "../../shared/text/analysis";
import { runSentimentAnalysisTask, runTopicDiscoveryTask, TOPIC_ALGO_VERSION, SENTIMENT_ALGO_VERSION } from "./algorithms";
import { analyzeDeepDiscovery } from "./findings-analysis";
import { analyzePainPoints, PAIN_METHOD } from "./pain-analysis";
import { clauses, sentences, documentReference, type AnalyticsDocument } from "./analytics-text";
export { documentReference, type AnalyticsDocument } from "./analytics-text";

export const MODULE_ORDER: ModuleId[] = ["trends", "facets", "topics", "sentiment", "pain_points", "comparison", "evidence"];
export const MODULE_METHODS: Record<ModuleId, string> = { trends: "sql-count-mad-v1", facets: "sql-facets-v1", topics: TOPIC_ALGO_VERSION+'-fulltext-v3',
  sentiment: SENTIMENT_ALGO_VERSION+"-clause-stance-v2", pain_points: PAIN_METHOD, comparison: "literal-cooccurrence-v1", evidence: "utf16-projection-v1" };
export type ModuleOutput = { data: Record<string, unknown>; nodes: Record<string, TextReference[]>; assignments?: Array<{ contentId: string; sentimentLabel?: string; sentimentScore?: number; topicIndex?: number | null; topicScore?: number | null }> };
function literal(text: string, aliases: string[]) { return new RegExp(literalPattern(aliases),"iu").test(text); }
export async function runCpuJob(job: { module: AnalyticsModule; documents: AnalyticsDocument[]; exact?: Record<string, unknown> }): Promise<ModuleOutput> {
  const { module, documents } = job;
  const nodes: Record<string, TextReference[]> = { scope: documents.map(d => documentReference(d)) };
  const documentById=new Map(documents.map(d=>[d.id,d]));
  const docs = documents.map(d => ({ id: d.id, platform: d.platform, title: d.title, text: d.body ?? "", bucket: d.ts?.slice(0,10) ?? null,
    targetKeys: d.community ? [{ key:d.community,label:d.community }] : [], engagementScore:d.engagement }));
  if (module.id === "topics") {
    const result = await runTopicDiscoveryTask(docs, { ...module.parameters, lang:"en", maxTokensPerDoc:Number.MAX_SAFE_INTEGER });
    for (const topic of result.summary.topics) nodes[`topic:${topic.topicIndex}`] = result.items.filter(i => i.topicIndex===topic.topicIndex)
      .map(i => documentReference(documentById.get(i.contentId)!));
    const trend = new Map<string,number>();
    for (const item of result.items) {
      const doc = documentById.get(item.contentId)!;
      if (doc.ts && item.topicIndex !== null) { const key=`${doc.ts.slice(0,10)}:${item.topicIndex}`; trend.set(key,(trend.get(key)??0)+1); }
    }
    return { data:{ ...result.summary, fitPopulation: documents.length, assignedPopulation: documents.length-result.summary.unassignedCount,
      timeSeries:[...trend].map(([key,count])=>({ bucket:key.slice(0,10),topicIndex:Number(key.slice(11)),count })) }, nodes, assignments:result.items };
  }
  if (module.id === "sentiment") {
    const selected = documents.filter(d=>!module.parameters.languages || module.parameters.languages.includes(d.language ?? "unknown"));
    const selectedIds=new Set(selected.map(d=>d.id));
    const result = await runSentimentAnalysisTask(docs.filter(d=>selectedIds.has(d.id)),{lang:"en"});
    for (const label of ["positive","negative","neutral","unclassified"]) nodes[`sentiment:${label}`] = result.items.filter(i=>i.sentimentLabel===label)
      .map(i=>documentReference(documentById.get(i.contentId)!));
    const stance = (module.parameters.stanceTargets ?? []).map(target => {
      const counts={support:0,oppose:0,mixed:0,unclassified:0};
      const evidence = selected.flatMap(doc=> {
        const matched=clauses(doc).filter(s=>literal(s.text,[target])); if(!matched.length)return [];
        const labels=matched.map(s=>scoreBilingualSentiment(s.text).label);
        const label=labels.includes("positive") && labels.includes("negative") ? "mixed" : labels.includes("positive") ? "support" : labels.includes("negative") ? "oppose" : "unclassified";
        counts[label]++;
        return matched.map(s=>({ contentId:doc.id,label,rule:"target_clause_lexicon",reference:s.ref }));
      });
      nodes[`stance:${target}`]=evidence.map(e=>e.reference);
      return { target,counts,evidence:evidence.slice(0,20) };
    });
    const step=module.parameters.bucket==="6h"?21600000:86400000;
    const distribution=new Map<string,Record<string,number>>();
    for(const item of result.items){const d=documentById.get(item.contentId)!;if(!d.ts)continue;
      const key=new Date(Math.floor(Date.parse(d.ts)/step)*step).toISOString();const point=distribution.get(key)??{};
      point[item.sentimentLabel!]=(point[item.sentimentLabel!]??0)+1;distribution.set(key,point);}
    return {data:{...result.summary,...job.exact,trend:[...distribution].sort(([a],[b])=>a.localeCompare(b)).map(([bucket,counts])=>({bucket,...counts})),stance,
      filteredPopulation:documents.length,eligibleLanguageCount:selected.length},nodes,assignments:result.items};
  }
  if (module.id === "pain_points") {
    const deep: DeepResearchDocument[] = documents.map(d=>({id:d.id,platform:d.platform,title:d.title,body_text:d.body,author_handle:d.author,
      community:d.community,kind:d.kind,publishedAt:d.publishedAt,firstSeenAt:d.firstSeenAt,timestamp:d.ts,url:d.url,
      metrics:{score:d.score,comments:d.comments,likes:d.likes,bookmarks:null,upvoteRatio:null},accountCreatedAt:null,
      context:{post:null,parent:null,contextMissing:d.kind==="comment"},observations:[]}));
    const result=analyzeDeepDiscovery({documents:deep,windows:{from:null,to:null,splitAt:null,platforms:[]},totalScopedCount:documents.length,
      snapshotAt:"frozen",dataVersion:"frozen",truncatedByByteBudget:false});
    const p=module.parameters;
    const pain=analyzePainPoints(documents,p);
    const buckets=result.summary.needs.buckets.filter(b=>!p.intents||p.intents.includes(b.bucket));
    Object.assign(nodes,pain.nodes);
    for(const bucket of buckets)nodes[`need:${bucket.bucket}`]=result.items.flatMap(i=>i.findings.filter(f=>f.bucket===bucket.bucket&&!f.duplicateOf).map(f=>f.excerpt));
    const communities = p.groupByCommunity ? buckets.flatMap(b=>{
      const counts=new Map<string,number>(); for(const item of result.items)for(const f of item.findings)
        if(f.bucket===b.bucket&&!f.duplicateOf) counts.set(f.community??"unknown",(counts.get(f.community??"unknown")??0)+1);
      return [...counts].map(([community,count])=>({bucket:b.bucket,community,count}));
    }) : undefined;
    return {data:{...result.summary.needs,buckets,communities,clusters:pain.clusters,rawMatchedCount:pain.rawMatchedCount,
      deduplicatedMatchedCount:pain.deduplicatedMatchedCount,duplicateCount:pain.rawMatchedCount-pain.deduplicatedMatchedCount},nodes};
  }
  if (module.id === "comparison") {
    const p=module.parameters;
    if(documents.length*p.groups.length*Math.max(1,p.attributes?.length??0)>2000000)fail(422,"Comparison exceeds 2 million document/group/attribute operations; reduce sampleLimit or groups");
    const groups=p.groups.map(g=>({ ...g, members:documents.filter(d=>(!g.communities||g.communities.includes(d.community??""))&&
      (!g.aliases||literal(`${d.title??""}\n${d.body??""}`,g.aliases))) }));
    const attributes=p.attributes??[];
    const cells=groups.flatMap(g=>attributes.map(a=>{
      const matches=g.members.flatMap(d=>{
        if(p.unit==="document")return literal(`${d.title??""}\n${d.body??""}`,a.aliases)?[documentReference(d)]:[];
        return sentences(d).filter(s=>literal(s.text,a.aliases)&&(!g.aliases||literal(s.text,g.aliases))).map(s=>s.ref);
      });
      nodes[`cell:${g.id}:${a.id}`]=matches;
      return {groupId:g.id,attributeId:a.id,count:p.unit==="document"?new Set(matches.map(m=>m.contentId)).size:matches.length,unit:p.unit??"sentence"};
    }));
    for(const g of groups)nodes[`group:${g.id}`]=g.members.map(d=>documentReference(d));
    const tokenSets=documents.map(d=>new Set(tokenizeClauses(`${d.title??""} ${d.body??""}`).flat()));
    const indices=new Map(documents.map((d,i)=>[d.id,i]));
    const distinctive=computeDistinctiveTermsForGroups(groups.map(g=>({objectKey:g.id,label:g.label,docIndices:g.members.map(d=>indices.get(d.id)!)})),tokenSets);
    const groupData=groups.map(g=>({id:g.id,label:g.label,selectedCount:g.members.length,selectedShare:g.members.length/Math.max(1,documents.length),distinctiveTerms:distinctive.find(d=>d.objectKey===g.id)?.distinctiveTerms,
      terms:extractTfIdfKeywords(g.members.map(d=>({clauses:tokenizeClauses(`${d.title??""} ${d.body??""}`)})),12)}));
    const overlaps=groups.flatMap(a=>groups.map(b=>({row:a.id,column:b.id,count:a.members.filter(d=>b.members.some(m=>m.id===d.id)).length})));
    return {data:{groups:groupData,cells,overlaps,cooccurrencePopulation:"selected_texts",...job.exact},nodes};
  }
  if (module.id === "evidence") {
    let selected=documents.filter(d=>!module.parameters.kinds||module.parameters.kinds.includes(d.kind as "post"));
    const sort=module.parameters.sort??"relevance";
    selected=selected.sort((a,b)=>sort==="time"?(b.ts??"").localeCompare(a.ts??"")||a.id.localeCompare(b.id):b.engagement-a.engagement||a.id.localeCompare(b.id));
    const after=module.parameters.after;
    const start=after?selected.findIndex(d=>d.id===after)+1:0;
    const page=selected.slice(start,start+(module.parameters.limit??20));
    return {data:{total:selected.length,items:page.map(d=>({...d,reference:documentReference(d)})),next:page.length&&start+page.length<selected.length?page.at(-1)!.id:null},nodes};
  }
  // SQL modules carry complete-scope counts. Evidence nodes explicitly contain selected inputs.
  if(module.id==="trends")for(const d of documents){if(!d.ts)continue;const step=module.parameters.bucket==="6h"?21600000:86400000;
    const key="bucket:"+new Date(Math.floor(Date.parse(d.ts)/step)*step).toISOString();(nodes[key]??=[]).push(documentReference(d));}
  if(module.id==="facets")for(const dimension of module.parameters.dimensions)for(const d of documents){
    const value=dimension==="intent"?[]:[dimension==="community"?d.community:dimension==="author"?`${d.platform}:${d.author??"unknown"}`:d[dimension]];
    for(const v of value)(nodes[`facet:${dimension}:${v??"unknown"}`]??=[]).push(documentReference(d));}
  return {data:job.exact!,nodes};
}
