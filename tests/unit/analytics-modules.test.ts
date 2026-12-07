import test from "node:test";
import assert from "node:assert/strict";
import { runCpuJob, type AnalyticsDocument } from "../../src/modules/research/analytics-engine";
import type { TextReference } from "../../packages/contracts/src/research-findings";

function document(id:string,body:string):AnalyticsDocument {
  return {id,body,title:null,platform:"reddit",kind:"post",community:"tools",author:id,language:"en",domain:null,
    ts:"2026-12-01T00:00:00Z",publishedAt:null,firstSeenAt:"2026-12-01T00:00:00Z",url:null,score:1,likes:null,comments:null,engagement:1,fingerprint:id};
}

test("pain points separate issues within an intent, deduplicate, and retain explicit source fields",async()=>{
  const text="PDF export keeps crashing for large reports. I need offline PDF export. It must run without uploading files. I am switching to LocalPDF.";
  const documents=[document("e1",text),document("e2","PDF export is broken for large reports."),document("e3","Large PDF report export keeps crashing."),document("copy",text),
    document("b1","Invoice sync keeps crashing for billing accounts."),document("b2","Invoice sync is broken for billing accounts.")];
  const result=await runCpuJob({module:{id:"pain_points",parameters:{intents:["workflow_friction"],minClusterSize:2,groupByCommunity:true}},documents});
  const clusters=result.data.clusters as Array<{id:string;contentCount:number;rawContentCount:number;expectation:TextReference|null;constraint:TextReference|null;alternative:TextReference|null;examples:TextReference[]}>;
  assert.equal(clusters.length,2);assert.deepEqual(clusters.map(c=>c.contentCount).sort(),[2,3]);
  const pdf=clusters.find(c=>c.rawContentCount===4)!;
  assert.ok(pdf.expectation?.text.includes("I need offline PDF export"));
  assert.ok(pdf.constraint?.text.includes("without uploading files"));
  assert.ok(pdf.alternative?.text.includes("switching to LocalPDF"));
  for(const ref of [...Object.values(result.nodes).flat(),...clusters.flatMap(c=>[c.expectation,c.constraint,c.alternative,...c.examples].filter((r):r is TextReference=>r!==null))]){
    const source=documents.find(d=>d.id===ref.contentId)!;assert.equal((ref.field==="title"?source.title:source.body)?.slice(ref.start,ref.end),ref.text);
  }
  const filtered=await runCpuJob({module:{id:"pain_points",parameters:{intents:["workflow_friction"],minClusterSize:4}},documents});
  assert.deepEqual(filtered.data.clusters,[]);
});

test("stance scores only the target clause and combines conflicting target clauses as mixed",async()=>{
  const result=await runCpuJob({module:{id:"sentiment",parameters:{stanceTargets:["Alpha","Beta","甲产品","乙产品"]}},documents:[
    document("split","Alpha is excellent, but Beta is terrible."),
    document("mixed","Alpha is awful; Alpha is great."),
    document("zh","😀甲产品优秀，但是乙产品糟糕。"),
    document("empty","")
  ]});
  const stance=result.data.stance as Array<{target:string;counts:Record<string,number>;evidence:Array<{reference:TextReference;rule:string}>}>;
  assert.deepEqual(stance.find(s=>s.target==="Alpha")!.counts,{support:1,oppose:0,mixed:1,unclassified:0});
  assert.equal(stance.find(s=>s.target==="Beta")!.counts.oppose,1);
  assert.equal(stance.find(s=>s.target==="甲产品")!.counts.support,1);
  assert.equal(stance.find(s=>s.target==="乙产品")!.counts.oppose,1);
  for(const s of stance)for(const e of s.evidence){
    assert.equal(e.rule,"target_clause_lexicon");
    const source=s.target==="甲产品"||s.target==="乙产品"?"😀甲产品优秀，但是乙产品糟糕。":e.reference.contentId==="split"?"Alpha is excellent, but Beta is terrible.":"Alpha is awful; Alpha is great.";
    assert.equal(source.slice(e.reference.start,e.reference.end),e.reference.text);
  }
});
