import type { SwitchingGraph, TextReference } from "../../../packages/contracts/src/research-findings";
import { extractSwitchingTransitions } from "../../shared/text/need-expressions";
import { sentences, type AnalyticsDocument } from "./analytics-text";

export function extractCorpusSwitchingGraph(documents: readonly AnalyticsDocument[]): {
  graph: SwitchingGraph;
  edgeNodes: Record<string, TextReference[]>;
} {
  const edgeMap = new Map<
    string,
    {
      from: string;
      to: string;
      docIds: Set<string>;
      authors: Set<string>;
      reasons: Set<string>;
      refs: TextReference[];
    }
  >();

  for (const doc of documents) {
    for (const sent of sentences(doc)) {
      for (const tr of extractSwitchingTransitions(sent.text)) {
        const fromKey = tr.from.toLowerCase();
        const toKey = tr.to.toLowerCase();
        const key = `${fromKey}->${toKey}`;
        let entry = edgeMap.get(key);
        if (!entry) {
          entry = { from: tr.from, to: tr.to, docIds: new Set(), authors: new Set(), reasons: new Set(), refs: [] };
          edgeMap.set(key, entry);
        }
        entry.docIds.add(doc.id);
        if (doc.author) entry.authors.add(`${doc.platform}:${doc.author.toLowerCase()}`);
        if (tr.reason && entry.reasons.size < 4) entry.reasons.add(tr.reason);
        if (!entry.refs.some((r) => r.contentId === doc.id)) entry.refs.push(sent.ref);
      }
    }
  }

  const nodeStats = new Map<string, { label: string; outCount: number; inCount: number; authors: Set<string> }>();
  const edgeNodes: Record<string, TextReference[]> = {};
  const edges: SwitchingGraph["edges"] = [];

  for (const [key, e] of edgeMap.entries()) {
    const count = e.docIds.size;
    edges.push({
      from: e.from,
      to: e.to,
      count,
      uniqueAuthors: e.authors.size,
      reasons: [...e.reasons],
      evidenceRefs: e.refs.slice(0, 6),
    });
    edgeNodes[`switch:${key}`] = e.refs;

    const fk = e.from.toLowerCase();
    const tk = e.to.toLowerCase();
    const fn = nodeStats.get(fk) ?? { label: e.from, outCount: 0, inCount: 0, authors: new Set() };
    fn.outCount += count;
    for (const a of e.authors) fn.authors.add(a);
    nodeStats.set(fk, fn);

    const tn = nodeStats.get(tk) ?? { label: e.to, outCount: 0, inCount: 0, authors: new Set() };
    tn.inCount += count;
    for (const a of e.authors) tn.authors.add(a);
    nodeStats.set(tk, tn);
  }

  edges.sort((a, b) => b.uniqueAuthors - a.uniqueAuthors || b.count - a.count || a.from.localeCompare(b.from));
  const nodes: SwitchingGraph["nodes"] = [...nodeStats.values()]
    .map((n) => ({
      entity: n.label,
      outCount: n.outCount,
      inCount: n.inCount,
      netFlow: n.inCount - n.outCount,
      uniqueAuthors: n.authors.size,
    }))
    .sort((a, b) => b.inCount + b.outCount - (a.inCount + a.outCount) || a.entity.localeCompare(b.entity));

  return { graph: { nodes, edges }, edgeNodes };
}
