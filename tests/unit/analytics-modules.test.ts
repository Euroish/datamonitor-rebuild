import test from "node:test";
import assert from "node:assert/strict";
import { runCpuJob, type AnalyticsDocument } from "../../src/modules/research/analytics-engine";
import type { TextReference } from "../../packages/contracts/src/research-findings";
import { clauses, documentReference, sentences } from "../../src/modules/research/analytics-text";
import { analyzePainPoints, analyzeSemanticPain } from "../../src/modules/research/pain-analysis";
import { semanticText } from "../../src/modules/research/semantic-issues";
import { buildSentimentOscillatorAndEmotions, evaluateTargetStances } from "../../src/modules/research/sentiment-stance";

function document(id:string,body:string,extra:Partial<AnalyticsDocument>={}):AnalyticsDocument {
  return {id,body,title:null,platform:"reddit",kind:"post",community:"tools",author:id,language:"en",domain:null,
    ts:"2026-12-01T00:00:00Z",publishedAt:null,firstSeenAt:"2026-12-01T00:00:00Z",url:null,score:1,likes:null,comments:null,engagement:1,fingerprint:id,...extra};
}

test("sentence and clause references preserve full field hashes and UTF-16 offsets beyond the preview", () => {
  const doc = document("long", "🔋".repeat(270) + " 很轻，但是续航不够。Price is fine, but delivery is slow.", { title: "🔎 Battery review. Worth it?" });
  for (const split of [sentences, clauses]) {
    const spans = split(doc);
    assert.ok(spans.some(({ ref }) => ref.field === "title"));
    assert.ok(spans.some(({ ref }) => ref.field === "body_text" && ref.start > 512));
    for (const { text, ref } of spans) {
      assert.equal(ref.text, text);
      assert.deepEqual(ref, documentReference(doc, ref.field, ref.start, ref.end));
    }
  }
});

test("encoder normalization strips only explicit trailing ticket IDs", () => {
  assert.equal(semanticText("PDF export keeps crashing Case 42"), "PDF export keeps crashing.");
  assert.equal(semanticText("导出 PDF 总是崩溃 工单编号：307"), "导出 PDF 总是崩溃.");
  for (const text of ["HTTP error 503", "Version 2.5", "$45 per seat", "容量 500", "Ticket 42 is broken"]) {
    assert.equal(semanticText(text), text + ".");
  }
});

test("semantic work respects community, operation and file-format boundaries before inference", async () => {
  const docs = [
    document("export", "PDF export keeps crashing."),
    document("import", "PDF import keeps crashing."),
    document("csv", "CSV export keeps crashing."),
    document("other", "导出 PDF 总是崩溃。", { community: "other" }),
  ];
  const result = await analyzeSemanticPain(docs, { groupByCommunity: true }, Infinity);
  assert.equal(result.semantic.status, "not_needed");
  assert.equal(result.clusters.length, 4);
  const fallback = await analyzeSemanticPain(docs, {}, 0);
  assert.equal(fallback.semantic.status, "timeout");
  assert.equal(fallback.semantic.candidates, 2);
  assert.equal(fallback.semantic.encoded, 0);
  assert.deepEqual(fallback.clusters, analyzePainPoints(docs, {}).clusters);
});

test("multilingual pain clusters keep distinct sources and spans after semantic merging", async () => {
  const texts = ["PDF export keeps crashing.", "导出 PDF 总是崩溃。", "This subscription is too expensive.", "订阅价格太贵了。",
    "I need a tool for editing PDFs.", "求推荐一个编辑 PDF 的工具。", "Invoice sync keeps crashing."];
  texts.push("PDF export keeps crashing Case 42", "导出 PDF 总是崩溃 编号42");
  const docs = texts.map((text, i) => document(String(i), text, { community: i >= 7 ? "another" : "tools" }));
  const result = await analyzeSemanticPain(docs, { minClusterSize: 2, groupByCommunity: true }, performance.now() + 30000);
  if (!process.env.ANALYTICS_SEMANTIC_DIR) {
    assert.equal(result.semantic.status, "disabled");
    assert.equal(result.semantic.encoded, 0);
    return;
  }
  assert.equal(result.semantic.status, "complete");
  assert.equal(result.semantic.merged, 4);
  assert.equal(result.semantic.covered, 8);
  assert.ok(result.semantic.encoded < result.semantic.covered);
  assert.equal(result.deduplicatedMatchedCount, docs.length);
  const pairs = result.clusters.map(c => {
    assert.equal(c.contentCount, 2);
    assert.equal(c.uniqueAuthorCount, 2);
    const refs = result.nodes[`pain:${c.id}:semantic`];
    for (const ref of refs) assert.equal(texts[Number(ref.contentId)].slice(ref.start, ref.end), ref.text);
    return refs.map(ref => ref.contentId).join(",");
  });
  assert.deepEqual(pairs.sort(), ["0,1", "2,3", "4,5", "7,8"]);
});

test("outcome evidence separates requests, unresolved issues and successful switches", () => {
  const analyze = (suffix: string) => analyzePainPoints([
    document("a", "PDF export keeps crashing. " + suffix),
    document("b", "PDF export is broken for invoices. " + suffix),
  ], { intents: ["workflow_friction"], minClusterSize: 2 }).clusters[0];
  for (const suffix of ["", "Any alternatives to Acme?", "I switched to Beta.", "I switched to Beta but it did not help."]) {
    const cluster = analyze(suffix);
    assert.equal(cluster.disposition, "unverified_need", suffix);
    assert.equal(cluster.unmetRatio, suffix.includes("did not help") ? 1 : 0, suffix);
  }
  const successful = analyze("I switched to Beta. It fixed the issue.");
  assert.equal(successful.disposition, "has_viable_alternative");
  assert.equal(successful.unmetRatio, 0);
  const failed = analyze("I switched to Beta. Still broken.");
  assert.equal(failed.workaroundFailureCount, 2);
  assert.equal(failed.disposition, "unverified_need");
  assert.equal(failed.unmetRatio, 1);
});

test("identical complaints with different outcomes retain their evidence while reposts do not reweight the cluster", () => {
  const base = "导出报表总是崩溃。";
  const docs = [document("a", base), document("b", base + "改用新版。问题还是没解决。"),
    document("c", base + "改用新版。问题终于解决了。")];
  const analyze = (input: AnalyticsDocument[]) => analyzePainPoints(input, { intents: ["workflow_friction"] });
  const result = analyze(docs);
  const [cluster] = result.clusters;
  assert.equal(result.clusters.length, 1);
  assert.deepEqual([cluster.unknownOutcomeCount, cluster.workaroundFailureCount, cluster.successfulSwitchCount], [1, 1, 1]);
  assert.equal(cluster.unmetRatio, 0.333);
  assert.equal(cluster.disposition, "unverified_need");
  assert.deepEqual(result.nodes[`pain:${cluster.id}:outcome`].map(r => r.text), ["问题还是没解决。", "问题终于解决了。"]);
  const copies = Array.from({ length: 40 }, (_, i) => document("copy-" + i, docs[1].body!));
  const [repeated] = analyze([...copies, ...docs].reverse()).clusters;
  assert.equal(repeated.duplicateCount, copies.length);
  assert.deepEqual({ ...repeated, duplicateCount: 0, rawContentCount: 3 }, cluster);
});

test("unique ticket numbers cannot drown out a shared issue or join unrelated issues", () => {
  const docs = Array.from({ length: 150 }, (_, i) => {
    const feature = ["PDF export", "Calendar sync", "Invoice processing"][i % 3];
    return document(String(i), `${feature} ticket${i} keeps crashing.`);
  });
  const { clusters } = analyzePainPoints(docs, { minClusterSize: 2 });
  assert.deepEqual(clusters.map(c => c.contentCount), [50, 50, 50]);
  for (const cluster of clusters) {
    assert.equal(new Set(cluster.examples.map(ref => Number(ref.contentId) % 3)).size, 1);
  }
});

test("community-scoped pain clusters exclude positive evidence from unrelated communities", () => {
  const docs = [document("a", "PDF export is broken."), document("b", "PDF export keeps crashing."),
    document("c", "I love PDF export!", { community: "elsewhere" }),
    document("d", "PDF export is amazing!", { community: "elsewhere" })];
  const analyze = (groupByCommunity: boolean) => analyzePainPoints(docs, { groupByCommunity }).clusters[0];
  assert.equal(analyze(false).disposition, "conflicting_experiences");
  assert.deepEqual(analyze(true).counterExamples, []);
});

test("a second issue cannot supply the first issue's expectation or workaround", () => {
  const docs = [document("mixed", "PDF export keeps crashing, but invoice sync is broken. I need offline sync. I switched to Beta.")];
  const clusters = analyzePainPoints(docs, { intents: ["workflow_friction"] }).clusters;
  const pdf = clusters.find(c => c.examples[0].text.startsWith("PDF"))!;
  assert.equal(pdf.expectation, null);
  assert.equal(pdf.alternative, null);
  assert.equal(clusters.find(c => c !== pdf)?.expectation?.text.trim(), "I need offline sync.");
});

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

test("evidence roles intersect polarity and preserve stable paging for tied items", async () => {
  const documents = [document("b", "Awful update."), document("a", "Terrible update."), document("c", "Excellent update.")];
  const page = (after?: string) => runCpuJob({ documents, module: { id: "evidence",
    parameters: { role: "counter", polarity: "con", limit: 1, after } } });
  const first = await page();
  assert.equal(first.data.total, 2);
  assert.equal(first.data.next, "a");
  const last = await page("a");
  assert.equal(last.data.next, null);
  assert.equal((last.data.items as Array<{ reference: TextReference }>)[0].reference.contentId, "b");
  const contradictory = await runCpuJob({ documents, module: { id: "evidence", parameters: { role: "counter", polarity: "pro" } } });
  assert.equal(contradictory.data.total, 0);
});

test("compact stance evidence decodes to the same source spans and empty buckets as full evidence", async () => {
  const documents = [document("positive", "Alpha is great."), document("negative", "😀 Alpha is fast, but crashes constantly.")];
  const module = { id: "sentiment" as const, parameters: { stanceTargets: ["Alpha", "Missing"] } };
  const full = await runCpuJob({ documents, module });
  const packed = await runCpuJob({ documents, module, compactNodes: true });
  assert.deepEqual(Object.keys(packed.nodes).sort(), Object.keys(full.nodes).sort());
  for (const [key, entries] of Object.entries(packed.compactNodes!)) {
    const refs = entries.map(entry => typeof entry === "number" ? documentReference(documents[entry])
      : documentReference(documents[entry[0]], entry[1] ? "body_text" : "title", entry[2], entry[3]));
    assert.deepEqual(refs, full.nodes[key], key);
  }
});

test("explicit comparisons assign opposite stances and abstain on negation or questions", () => {
  for (const [text, a, b] of [
    ["Alpha is better than Beta.", "support", "oppose"],
    ["Beta is worse than Alpha.", "support", "oppose"],
    ["I prefer Beta over Alpha.", "oppose", "support"],
    ["Alpha比Beta更差。", "oppose", "support"],
    ["Alpha is not better than Beta.", "unclassified", "unclassified"],
    ["Is Alpha better than Beta?", "unclassified", "unclassified"],
  ] as const) {
    const { stance } = evaluateTargetStances([document("cmp", text)], { stanceTargets: ["Alpha", "Beta"] });
    assert.equal(stance[0].counts[a], 1, text);
    assert.equal(stance[1].counts[b], 1, text);
  }
});

test("contrast evidence includes the decisive clause, and never borrows a different named subject", () => {
  const body = "😀 Alpha is excellent, but crashes constantly.";
  const { nodes } = evaluateTargetStances([document("x", body), document("y", "Alpha is excellent, but Beta is terrible.")],
    { stanceTargets: ["Alpha"] });
  assert.equal(nodes["stance:Alpha:oppose"][0].text, body);
  assert.equal(nodes["stance:Alpha:support"][0].contentId, "y");
});

test("unclassified volume cannot create sentiment reversals or reset moving averages", () => {
  const docs = [0, 0, 0, 0, 1, 2, 3, 3, 3, 3, 4, 4, 4, 4].map((day, i) => document(String(i), "", { ts: `2026-12-0${day + 1}T00:00:00Z` }));
  const items = docs.map((d, i) => ({ contentId: d.id, sentimentLabel: i < 6 ? "positive" : i < 10 ? "unclassified" : "negative",
    sentimentScore: i < 6 ? 0.8 : i < 10 ? 0 : -0.8 }));
  const { oscillator } = buildSentimentOscillatorAndEmotions(items, new Map(docs.map(d => [d.id, d])), 86400000);
  assert.deepEqual(oscillator.map(b => b.emaFast), [0.8, 0.8, 0.8, 0.8, 0]);
  assert.deepEqual(oscillator.map(b => b.volumeSentimentDivergence), [null, null, null, null, "bearish"]);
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

test("zero-anaphora contrastive stance, auto-target discovery, per-polarity nodes, and TradingView oscillator",async()=>{
  const docs=[
    document("z1","Astra is fast on demos, but crashes constantly and feels unusable in production.",{ts:"2026-12-01T00:00:00Z",score:40,engagement:40}),
    document("z2","Astra keeps crashing and losing data during production deploys.",{ts:"2026-12-02T00:00:00Z",score:25,engagement:25}),
    document("z3","Zephyr works great and stays super reliable with zero issues!",{ts:"2026-12-03T00:00:00Z",score:60,engagement:60}),
    document("z4","Zephyr is seamless, fast, and affordable for daily teams.",{ts:"2026-12-04T00:00:00Z",score:55,engagement:55}),
    document("z5","Zephyr upgrade was smooth and accurate across benchmarks.",{ts:"2026-12-04T12:00:00Z",score:30,engagement:30}),
  ];
  const result=await runCpuJob({module:{id:"sentiment",parameters:{}},documents:docs});
  const stance=result.data.stance as Array<{target:string;discoverySource?:string;counts:{support:number;oppose:number;mixed:number;unclassified:number}}>;
  const astra=stance.find(s=>s.target.toLowerCase()==="astra");
  const zephyr=stance.find(s=>s.target.toLowerCase()==="zephyr");
  assert.ok(astra && astra.discoverySource==="auto_entity");
  assert.equal(astra.counts.support,0,"Zero-anaphora post-contrast failure must not score Astra as support");
  assert.ok(astra.counts.oppose>=1);
  assert.ok(zephyr && zephyr.counts.support>=3);
  assert.ok(result.nodes[`stance:${zephyr.target}:support`]?.length>=3);
  assert.ok(result.nodes[`stance:${astra.target}:oppose`]?.length>=1);

  const osc=result.data.oscillator as Array<{bucket:string;netSentimentIndex:number;emaFast:number;emaSlow:number}>;
  assert.ok(Array.isArray(osc) && osc.length>=3);
  assert.ok(osc[0].netSentimentIndex<0);
  assert.ok(osc.at(-1)!.netSentimentIndex>0);
  const emotions=result.data.emotions as Array<{tone:string;count:number}>;
  assert.ok(emotions.some(e=>e.tone==="frustration" && e.count>=1));
  assert.ok(emotions.some(e=>e.tone==="praise" && e.count>=1));
});

test("comparison counts authors only for retained evidence, including overlapping groups", async () => {
  const documents = [
    document("switch", "I switched from HydroFlask to Owala because the lid leaks."),
    document("review", "Owala never leaks. Owala never leaks.", { author: "Reviewer" }),
    document("reply", "Owala never leaks.", { author: "reviewer" }),
  ];
  for (const unit of ["sentence", "document"] as const) {
    const result = await runCpuJob({ documents, module: { id: "comparison", parameters: {
      unit, polarityBreakdown: false,
      groups: [{ id: "old", label: "Old", aliases: ["HydroFlask"] }, { id: "new", label: "New", aliases: ["Owala"] }],
      attributes: [{ id: "seal", aliases: ["leaks"] }, { id: "lid", aliases: ["lid"] }],
    } } });
    const cells = result.data.cells as Array<{ count: number; uniqueAuthors: number; unknownCount: number }>;
    const expected = unit === "sentence" ? 3 : 2;
    assert.deepEqual(cells.map(c => [c.count, c.uniqueAuthors, c.unknownCount]),
      [[1, 1, 1], [1, 1, 1], [expected, 1, expected], [0, 0, 0]]);
    assert.deepEqual(result.nodes["cell:old:seal"].map(r => r.contentId), ["switch"]);
    assert.deepEqual(result.nodes["cell:new:seal"].map(r => r.contentId),
      unit === "sentence" ? ["review", "review", "reply"] : ["review", "reply"]);
  }
});

test("water-bottle product selection roles, incidental quarantine, switchingGraph, and polarity comparison matrix",async()=>{
  const docs=[
    document("w1","I am looking for a bottle that must have no straw and fits in dishwashers. HydroFlask gasket leaks everywhere.",{ts:"2026-12-01T00:00:00Z",score:35}),
    document("w2","HydroFlask keeps leaking in my gym bag and smells musty. Switched from HydroFlask to Owala last month because of leaks.",{ts:"2026-12-08T00:00:00Z",score:50}),
    document("w3","Replaced my HydroFlask with an Owala bottle — Owala is completely leakproof, strawless chug mode works great and easy to clean.",{ts:"2026-12-15T00:00:00Z",score:42}),
    document("w4","Should I switch from HydroFlask to Yeti for camping?",{ts:"2026-12-16T00:00:00Z",score:5}),
    document("inc","This hiking backpack side pocket fits a 1L water bottle and umbrella easily.",{ts:"2026-12-16T02:00:00Z",score:12}),
  ];
  const pain=await runCpuJob({module:{id:"pain_points",parameters:{minClusterSize:2}},documents:docs});
  assert.equal(pain.data.incidentalQuarantinedCount,1);
  const roles=pain.data.selectionRoles as Array<{role:string;contentCount:number}>;
  assert.ok(roles.some(r=>r.role==="hard_constraint" && r.contentCount>=1));
  assert.ok(roles.some(r=>r.role==="failure_defect" && r.contentCount>=2));
  assert.ok(roles.some(r=>r.role==="incidental_mention" && r.contentCount===1));

  const graph=pain.data.switchingGraph as {edges:Array<{from:string;to:string;count:number}>;nodes:Array<{entity:string;netFlow:number}>};
  const edge=graph.edges.find(e=>e.from.toLowerCase()==="hydroflask" && e.to.toLowerCase()==="owala");
  assert.ok(edge && edge.count===2);
  assert.ok(!graph.edges.some(e=>e.to.toLowerCase()==="yeti"),"Hypothetical question must not emit a switching edge");
  assert.ok(graph.nodes.find(n=>n.entity.toLowerCase()==="owala")!.netFlow>0);
  assert.ok(graph.nodes.find(n=>n.entity.toLowerCase()==="hydroflask")!.netFlow<0);

  const comp=await runCpuJob({
    module:{
      id:"comparison",
      parameters:{
        groups:[
          {id:"hydro",label:"HydroFlask",aliases:["hydroflask"]},
          {id:"owala",label:"Owala",aliases:["owala"]},
        ],
        attributes:[
          {id:"seal",aliases:["leak","leaking","leaks","leakproof"],hardConstraint:true},
        ],
      },
    },
    documents:docs,
  });
  const cells=comp.data.cells as Array<{groupId:string;attributeId:string;satisfiedCount:number;conflictCount:number;status:string}>;
  const hydroSeal=cells.find(c=>c.groupId==="hydro" && c.attributeId==="seal")!;
  const owalaSeal=cells.find(c=>c.groupId==="owala" && c.attributeId==="seal")!;
  assert.ok(hydroSeal.conflictCount>=2);
  assert.equal(hydroSeal.status,"eliminated_hard_constraint");
  assert.ok(owalaSeal.satisfiedCount>=1);
  assert.equal(owalaSeal.status,"satisfied");
  assert.ok((comp.nodes["cell:hydro:seal:conflict"]?.length??0)>=2);
});

test("X propagation stitches chronological author self-threads, isolates reposts from NLP fit, and preserves UTF-16 spans",async()=>{
  const root=document("x_root","Step 0: Setting up zero-downtime Postgres logical replication.",{
    externalId:"tw_100",platform:"x",author:"db_architect",ts:"2026-12-01T10:00:00Z",likes:120,engagement:120,
  });
  const selfReplies=Array.from({length:5},(_,i)=>document(`x_self_${i+1}`,`Step ${i+1}: Configure wal_level=logical and verify slot lag metrics under load.`,{
    externalId:`tw_10${i+1}`,platform:"x",kind:"comment",author:"db_architect",
    ts:`2026-12-01T10:0${i+1}:00Z`,likes:30,engagement:30,
    references:[{kind:"post",externalId:"tw_100",relation:"thread_root"},{kind:"post",externalId:`tw_10${i}`,relation:"reply_to"}],
  }));
  const quote=document("x_quote","Disagree — logical replication broke our DDL migrations and caused terrible outages.",{
    externalId:"tw_200",platform:"x",author:"sre_skeptic",ts:"2026-12-01T12:00:00Z",likes:45,engagement:45,
    platformDetails:{platform:"x",isQuote:true,quotedText:"Step 0: Setting up zero-downtime Postgres logical replication. Super seamless and great!"},
    references:[{kind:"post",externalId:"tw_100",relation:"quote"}],
  });
  const reposts=Array.from({length:25},(_,i)=>document(`x_rt_${i}`,"RT @db_architect: Step 0: Setting up zero-downtime Postgres logical replication.",{
    externalId:`tw_rt_${i}`,platform:"x",author:`fan_${i}`,ts:"2026-12-01T14:00:00Z",likes:0,reposts:1,engagement:1,
    platformDetails:{platform:"x",isRepost:true},
    references:[{kind:"post",externalId:"tw_100",relation:"repost"}],
  }));
  const allDocs=[root,...selfReplies,quote,...reposts];
  const sent=await runCpuJob({module:{id:"sentiment",parameters:{stanceTargets:["logical replication"]}},documents:allDocs,propagationMode:"original_and_quotes"});
  const prop=sent.data.xPropagation as {originalThreads:number;stitchedSelfReplies:number;quoteCommentaries:number;repostAmplifications:number};
  assert.equal(prop.originalThreads,1);
  assert.equal(prop.stitchedSelfReplies,5);
  assert.equal(prop.quoteCommentaries,1);
  assert.equal(prop.repostAmplifications,25);
  // Only 2 NLP-fitted units (1 stitched self-thread + 1 quote rebuttal), not 32!
  assert.equal(sent.data.sampleCount,2);
  assert.equal(sent.data.eligibleLanguageCount,2);
  const stance=(sent.data.stance as Array<{target:string;counts:{oppose:number};evidence:Array<{reference:TextReference}>}>)[0];
  assert.equal(stance.counts.oppose,1,"Quote commentary must score quoter rebuttal rather than quoted praise");
  for(const ref of Object.values(sent.nodes).flat()){
    const src=allDocs.find(d=>d.id===ref.contentId)!;
    assert.equal((ref.field==="title"?src.title:src.body)?.slice(ref.start,ref.end),ref.text);
  }
});

test("topics do not invent phrases across titles and excluded seed terms", async () => {
  const documents = ["audio", "battery", "focus", "sensor"].flatMap((feature, i) =>
    Array.from({ length: 6 }, (_, j) => document(`${i}-${j}`, `${feature} camera error${i} repair${i}`, { title: `brand${i}` })));
  const result = await runCpuJob({ module: { id: "topics", parameters: { numTopics: 4, phraseLength: 3 } },
    seedTerms: ["camera"], documents, compactNodes: true });
  const topics = result.data.topics as Array<{ topicIndex: number; docCount: number; topTerms: { term: string }[] }>;
  assert.equal(topics.length, 4);
  for (const topic of topics) {
    const phrases = topic.topTerms.map(t => t.term).filter(t => t.includes(" "));
    assert.equal(phrases.length, 1);
    assert.match(phrases[0], /^error(\d) repair\1$/);
    assert.equal(result.compactNodes![`topic:${topic.topicIndex}`].length, topic.docCount);
  }
});

test("NMF topics auto-selects k via NPMI coherence, prunes subsumed unigrams, excludes seed terms, and emits momentum",async()=>{
  const batteryDocs=Array.from({length:12},(_,i)=>document(`bat_${i}`,"Camera battery life drains fast during 4K recording and overheating shuts down video capture.",{
    ts:i<3?"2026-12-01T00:00:00Z":"2026-12-10T00:00:00Z",score:20+i,author:`u_bat_${i%6}`,
  }));
  const lensDocs=Array.from({length:12},(_,i)=>document(`lens_${i}`,"Camera autofocus hunting in low light portraits and prime lens sharpness at wide aperture.",{
    ts:"2026-12-02T00:00:00Z",score:15+i,author:`u_lens_${i%5}`,
  }));
  const appDocs=Array.from({length:12},(_,i)=>document(`app_${i}`,"Camera bluetooth mobile app pairing fails on firmware transfer and wifi raw sync disconnects.",{
    ts:"2026-12-05T00:00:00Z",score:10+i,author:`u_app_${i%4}`,
  }));
  const res=await runCpuJob({
    module:{id:"topics",parameters:{phraseLength:2,excludeSeedTerms:true}},
    documents:[...batteryDocs,...lensDocs,...appDocs],
    seedTerms:["camera"],
  });
  assert.ok((res.data.autoSelectedK as number)>=2 && (res.data.autoSelectedK as number)<=5);
  assert.equal(typeof res.data.npmiCoherence,"number");
  const topics=res.data.topics as Array<{label:string;topTerms:Array<{term:string}>;momentum:{status:string;sparkline:Array<{bucket:string;count:number}>};engagement:{sumScore:number|null;uniqueAuthors:number};sentiment:{positive:number;negative:number}}>;
  assert.ok(topics.length>=2);
  for(const t of topics){
    assert.ok(!t.topTerms.some(x=>x.term==="camera"),"Seed query term 'camera' should be excluded from topic descriptors");
    assert.ok(Array.isArray(t.momentum.sparkline) && t.momentum.sparkline.length>0);
    assert.ok((t.engagement.sumScore??0)>0 && t.engagement.uniqueAuthors>=2);
  }
});
