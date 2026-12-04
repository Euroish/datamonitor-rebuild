import type { Static } from "@sinclair/typebox";
import type { Pool, QueryResult } from "pg";
import type { Actor } from "../../../packages/contracts/src/access";
import type { NeedBucket } from "../../../packages/contracts/src/research-findings";
import type { ResearchEvidenceExportItem, ResearchEvidenceExportQuery, ResearchEvidencePack } from "../../../packages/contracts/src/research";
import { assertBrowserExportAllowed } from "../collection/index";
import { fail } from "../../shared/errors";
import type { ResearchSampleSource } from "./sample-snapshot";
import { withResearchTaskResult } from "./tasks";

type PackHeader = Omit<ResearchEvidencePack, "items" | "complete">;
const LABELS: Record<NeedBucket, string> = {
  switching: "寻找替代 / 切换", solution_seeking: "求推荐 / 付费意愿", workflow_friction: "报错与流程卡点",
  pricing_friction: "定价与付费摩擦", comparison: "竞品对比与决策犹豫",
};

function publicUrl(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

export async function exportResearchEvidence(pool: Pool, actor: Actor, source: ResearchSampleSource, taskId: string,
  query: Static<typeof ResearchEvidenceExportQuery>, send: (chunks: AsyncIterable<string>, signal: AbortSignal) => Promise<void>, signal?: AbortSignal) {
  return withResearchTaskResult(pool, actor, source, taskId, signal, async (db, result, readSignal) => {
    await assertBrowserExportAllowed(db, actor);
    if (result.summary.taskType !== "discovery") fail(422, "Evidence export requires a discovery task");
    const summary = result.summary;
    const header: PackHeader = {
      schemaVersion: "pain-evidence-v1", task: { id: taskId, scopeKind: result.task.scopeKind, generation: result.task.retryCount },
      scope: result.scope, analysis: summary,
      coverage: { selection: "all_task_need_findings", contentCount: summary.needs.rawMatchedCount,
        findingCount: summary.needs.buckets.reduce((n, bucket) => n + bucket.rawContentCount, 0), includesDuplicates: true, truncated: false },
      caveats: [
        "This original-language evidence pack includes every need finding in the selected task, including duplicate markers. It does not impose an export row limit or remove authors, run analysis, collect data or call models.",
        "Full export of a task is not full-corpus analysis. The original scope, stratified sample, byte budget and missing-data limitations still apply; see analysis.sampling and analysis.caveats.",
        "Only public content fields, original references and authorized bounded context are exported. No raw payloads, collection credentials, session data or source configuration are included.",
        "A null radar means not in the original bounded radar, not measured zero. Link appearance is not recommendation; the original top-domain evidence is not a complete URL index.",
      ],
    };
    // Reuse the task's single authorization/input check. Only task-owned rows are streamed in the same read-only snapshot.
    const radar = new Map(summary.radar.map(row => [row.contentId, row]));
    async function* items(): AsyncGenerator<ResearchEvidenceExportItem> {
      let after: string | null = null;
      for (;;) {
        // Page only narrow IDs before loading findings. Never hash or sort all contexts/JSON at once.
        const page: QueryResult<{ content_id: string }> = await db.query(`SELECT content_id FROM intel_research_task_item
          WHERE task_id=$1 AND ($2::uuid IS NULL OR content_id>$2) ORDER BY content_id LIMIT 50`, [taskId, after]);
        if (!page.rows.length) return;
        const { rows } = await db.query<Omit<ResearchEvidenceExportItem, "radar" | "publishedAt"> & { publishedAt: Date | null }>(
          `SELECT ti.content_id AS "contentId",p.code AS platform,c.author_handle AS "authorHandle",c.community_name AS community,
            c.url,c.created_at_source AS "publishedAt",jsonb_build_object('score',c.metric_score,'comments',c.metric_comments,
              'likes',c.metric_likes,'bookmarks',c.metric_bookmarks,'upvoteRatio',c.upvote_ratio) AS metrics,ti.findings_json AS findings
           FROM intel_research_task_item ti JOIN content c ON c.id=ti.content_id JOIN source p ON p.id=c.source_id
           WHERE ti.task_id=$1 AND ti.content_id=ANY($2::uuid[]) AND jsonb_array_length(ti.findings_json)>0 ORDER BY ti.content_id`,
          [taskId, page.rows.map(row => row.content_id)]);
        for (const row of rows) {
          yield { ...row, publishedAt: row.publishedAt?.toISOString() ?? null, url: publicUrl(row.url), radar: radar.get(row.contentId) ?? null };
        }
        after = page.rows[page.rows.length - 1].content_id;
        if (page.rows.length < 50) return;
      }
    }
    await send(serializeEvidencePack(header, items(), query.format ?? "json"), readSignal);
  }, { machineScope: "export" });
}

// Source text stays literal: indented code blocks cannot inject HTML, images, headings or fenced code blocks.
const literal = (value: string) => value.split(/\r\n|\n|\r/u).map(line => `    ${line}`).join("\n");
function text(value: string) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/[\\`*_[\]{}()#+.!|~]/g, "\\$&");
}
const link = (url: string | null) => {
  const safe = publicUrl(url);
  return safe ? `[原文](<${safe.replace(/</g, "%3C").replace(/>/g, "%3E")}>)` : "未知";
};
const value = (input: number | null) => input === null ? "未知" : String(input);

function markdownHeader(pack: PackHeader): string {
  const a = pack.analysis;
  const lines = ["# 需求与痛点证据包", "", "原文证据汇编；不是自动生成的商业结论。", "",
    `- 任务：${pack.task.id}；代次：${pack.task.generation}；主体：${pack.task.scopeKind}`,
    `- 方法：${text(a.methodVersion)}；快照：${text(a.freshness.snapshotAt)}`,
    `- 授权范围：${a.totalScopedCount}；分析样本：${a.selectedCount}；样本已知作者：${a.uniqueAuthorCount}`,
    `- 完整导出本任务需求记录：${pack.coverage.contentCount}；分桶命中：${pack.coverage.findingCount}；保留重复标记，不按作者删减。`,
    "", "## 分析范围", "", literal(JSON.stringify(pack.scope, null, 2)), "", "## 分桶概览", ""];
  for (const bucket of a.needs.buckets) lines.push(`- ${LABELS[bucket.bucket]}：原始 ${bucket.rawContentCount} 条；去重 ${bucket.contentCount} 条；已知作者 ${bucket.uniqueAuthorCount}；未知作者 ${bucket.unknownAuthorCount}`);
  if (!pack.coverage.contentCount) lines.push("", "当前任务没有需求证据。");
  return lines.join("\n") + "\n";
}

function markdownItem(item: ResearchEvidenceExportItem, index: number): string {
  const lines = ["", `## ${index}. ${item.findings.map(f => LABELS[f.bucket]).join(" / ")}`, "",
    `- contentId：${item.contentId}；平台：${item.platform}；作者：${text(item.authorHandle ?? "未知")}；社区：${text(item.community ?? "未知")}`,
    `- 发布时间：${text(item.publishedAt ?? "未知")}；${link(item.url)}`,
    `- 原始指标（不跨平台混加）：score=${value(item.metrics.score)}；comments=${value(item.metrics.comments)}；likes=${value(item.metrics.likes)}；bookmarks=${value(item.metrics.bookmarks)}；upvoteRatio=${value(item.metrics.upvoteRatio)}`,
    `- 雷达：${item.radar ? `争议=${value(item.radar.controversy)}；收藏/点赞=${value(item.radar.bookmarkRatio)}` : "未入选有界雷达"}`];
  for (const growth of item.radar?.growth ?? []) lines.push(`- 观测增速：${text(growth.provider)} / ${text(growth.metric)}；${text(growth.from)} → ${text(growth.to)}；差值=${growth.delta}；每小时=${growth.perHour}；百分比=${value(growth.growthPct)}`);
  for (const finding of item.findings) {
    lines.push("", `### ${LABELS[finding.bucket]}`, "", literal(finding.excerpt.text), "",
      `- 字段：${finding.excerpt.field}；UTF-16 摘录区间：[${finding.excerpt.start}, ${finding.excerpt.end})；投影 SHA-256：${finding.excerpt.projectionSha256}`,
      `- 命中区间：[${finding.match.start}, ${finding.match.end})；复制代表：${finding.duplicateOf ?? "本条为代表"}`, "", literal(finding.match.text));
  }
  const context = item.findings[0].context;
  lines.push("", `上下文缺失：${context.contextMissing ? "是" : "否"}`);
  for (const [label, projection] of [["主帖", context.post], ["父评论", context.parent]] as const) {
    if (!projection) continue;
    lines.push("", `**${label}** · ${projection.contentId}；平台：${projection.platform}；作者：${text(projection.authorHandle ?? "未知")}；社区：${text(projection.community ?? "未知")}`, "",
      literal([projection.title, projection.body].filter(s => s !== null).join("\n")));
  }
  return lines.join("\n") + "\n";
}

export async function* serializeEvidencePack(header: PackHeader, items: AsyncIterable<ResearchEvidenceExportItem>, format: "json" | "markdown") {
  const markdown = format === "markdown";
  yield markdown ? markdownHeader(header) : `${JSON.stringify(header).slice(0, -1)},"items":[`;
  let count = 0;
  for await (const item of items) {
    yield markdown ? markdownItem(item, count + 1) : `${count ? "," : ""}${JSON.stringify(item)}`;
    count++;
  }
  if (count !== header.coverage.contentCount) fail(409, "Research evidence count changed; retry the export");
  if (!markdown) { yield '],"complete":true}\n'; return; }
  yield "\n## 口径与限制\n\n" + [...header.caveats, ...header.analysis.caveats].map(c => `- ${text(c)}`).join("\n")
    + "\n\n## 完整分析摘要（原始口径）\n\n" + literal(JSON.stringify(header.analysis, null, 2))
    + "\n\n<!-- siftline-evidence-export:complete -->\n";
}
