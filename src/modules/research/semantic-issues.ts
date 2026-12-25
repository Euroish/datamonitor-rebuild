import { runAnalyticsPython } from "../../platform/analytics-python";

export const SEMANTIC_MODEL = "multilingual-minilm-l12-v2-int8-2c4055b";

// High cosine similarity alone cannot distinguish inverse operations or file formats.
const distinctions = [
  /\bimport(?:ing|ed|s)?\b|导入/iu, /\bexport(?:ing|ed|s)?\b|导出/iu,
  /\bupload(?:ing|ed|s)?\b|上传/iu, /\bdownload(?:ing|ed|s)?\b|下载/iu,
  /\blog\s*in\b|\bsign\s*in\b|登录/iu, /\blog\s*out\b|\bsign\s*out\b|登出|退出登录/iu,
  /\bcharg(?:e|ing)\b|充电/iu, /\bbattery\s+(?:life|drain\w*)\b|续航|耗电/iu,
  /\boffline\b|离线/iu, /\bonline\b|在线/iu,
];

export function issueBoundary(text: string) {
  const formats = text.toLowerCase().match(/\b(?:pdfs?|csv|xlsx?|docx?|json|png|jpeg|mp4)\b/gu) ?? [];
  const unique = new Set(formats.map(t => t === "pdfs" ? "pdf" : t));
  return distinctions.reduce((mask, pattern, bit) => pattern.test(text) ? mask | (1 << bit) : mask, 0)
    + "/" + [...unique].sort().join(",");
}

type Link = [number, number, number];
type Inference = { status: "complete"; links: Link[][]; encoded: number } | { status: "memory" };
type Issue = { key: string; seed: { ref: { text: string } } };

// Ticket suffixes and missing final punctuation change the encoder's output even for
// identical complaints. Keep source references, error codes, versions and amounts intact.
export function semanticText(source: string) {
  const cleaned = source.replace(/(?:\b(?:ticket|case)\s*(?:no\.?|id|#|:)?|工单(?:编号|号)?|编号)\s*[:：#]?\s*\d+[.。!]?\s*$/iu, "").trim();
  const text = (cleaned || source).slice(0, 1024);
  return /[.。?？!！]$/u.test(text) ? text : text + ".";
}

export async function semanticLinks<T extends Issue>(groups: T[], deadline: number) {
  const partitions = new Map<string, T[]>();
  for (const group of groups) {
    const list = partitions.get(group.key) ?? [];
    list.push(group);
    partitions.set(group.key, list);
  }
  const eligible = [...partitions.values()].filter(list => list.length > 1);
  const candidates = eligible.reduce((sum, list) => sum + list.length, 0);
  const links: { leader: T; member: T; similarity: number }[] = [];
  const result = (status: "complete" | "memory" | "timeout" | "unavailable" | "disabled" | "not_needed", encoded = 0) => ({
    links,
    semantic: { model: SEMANTIC_MODEL, status, candidates, encoded, covered: status === "complete" ? candidates : 0, merged: links.length },
  });
  if (!candidates) return result("not_needed");
  const remaining = Math.floor(deadline - performance.now());
  if (remaining <= 0) return result("timeout");
  if (!process.env.ANALYTICS_SEMANTIC_DIR) return result("disabled");
  const signal = AbortSignal.timeout(remaining);
  const input = eligible.map(list => list.map(g => semanticText(g.seed.ref.text)));
  let response: Inference;
  try {
    response = await runAnalyticsPython<Inference>("semantic", input, signal);
  } catch {
    return result(signal.aborted ? "timeout" : "unavailable");
  }
  if (response.status === "memory") return result("memory");
  for (const [i, edges] of response.links.entries()) {
    for (const [leader, member, similarity] of edges) {
      links.push({ leader: eligible[i][leader], member: eligible[i][member], similarity });
    }
  }
  return result("complete", response.encoded);
}
