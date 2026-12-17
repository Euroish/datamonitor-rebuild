import { useState } from "react";
import { EditorialBars, EditorialTrend } from "@/viz/EditorialCharts";
import { DataTable } from "@/ui/DataTable";
import {
  moduleInfo,
  stamp,
  type Result,
  type ResultModule,
  type Row,
} from "./reportModel";

type Props = {
  module: ResultModule;
  rows: Row[];
  window: Result["window"];
  table: boolean;
  selected?: string;
  open: (node: string, label: string) => void;
};
const rowLabel = (r: Row) => [r.group, r.label].filter(Boolean).join(" · ");
const rowKey = (r: Row) => JSON.stringify([r.group, r.node, r.label]);
const day = 86400000;
function timeBuckets(window: Result["window"], step: number) {
  const result = [];
  const from = Date.parse(window.from),
    to = Date.parse(window.to);
  for (let t = Math.floor(from / step) * step; t < to; t += step) {
    const bucketAt = new Date(t).toISOString();
    result.push({
      bucketAt,
      label: step === day ? bucketAt.slice(0, 10) : stamp(bucketAt),
      isPartial: t < from || t + step > to,
    });
  }
  return result;
}

function ComparisonMatrix({
  data,
  overlap,
  selected,
  choose,
  nodes,
}: {
  data: Extract<ResultModule, { moduleId: "comparison" }>["data"];
  overlap: boolean;
  selected?: string;
  nodes: Set<string>;
  choose: (node: string, label: string) => void;
}) {
  const cols = overlap
    ? data.groups
    : [...new Set(data.cells.map((c) => c.attributeId))].map((id) => ({
        id,
        label: id,
      }));
  const entries = overlap
    ? (data.overlaps ?? [])
    : data.cells.map((c) => ({
        row: c.groupId,
        column: c.attributeId,
        count: c.count,
      }));
  const max = Math.max(1, ...entries.map((e) => e.count));
  const unit = overlap
    ? "条内容"
    : data.cells[0]?.unit === "sentence"
      ? "句"
      : "条内容";
  return (
    <div
      className="rf-matrix"
      tabIndex={0}
      role="region"
      aria-label={overlap ? "样本重叠" : "属性共现"}
    >
      <table>
        <thead>
          <tr>
            <th scope="col">对象 / {unit}</th>
            {cols.map((c) => (
              <th scope="col" key={c.id}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.groups.map((g) => (
            <tr key={g.id}>
              <th scope="row">{g.label}</th>
              {cols.map((c) => {
                const count = entries.find(
                  (e) => e.row === g.id && e.column === c.id,
                )?.count;
                const node = `cell:${g.id}:${c.id}`,
                  label = `${g.label} × ${c.label}`;
                const enabled =
                  !overlap &&
                  nodes.has(node) &&
                  count !== undefined &&
                  count > 0;
                return (
                  <td
                    key={c.id}
                    data-level={
                      count == null ? "missing" : Math.ceil((count / max) * 4)
                    }
                  >
                    {enabled ? (
                      <button
                        type="button"
                        aria-label={`${label} · ${count} ${unit}，查看原文`}
                        aria-pressed={selected === node}
                        onClick={() => choose(node, label)}
                      >
                        {count.toLocaleString()}
                      </button>
                    ) : (
                      (count?.toLocaleString() ?? "—")
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ReportPlot({
  module: m,
  rows,
  window,
  table,
  selected,
  open,
}: Props) {
  const [choice, setChoice] = useState("");
  const [detail, setDetail] = useState(0);
  const title = moduleInfo[m.moduleId][0];
  const nodes = new Set(m.evidenceRefs.map((ref) => ref.nodeId));
  const canOpen = (r: Row) => !!r.node && nodes.has(r.node) && r.count > 0;
  const choose = (row: Row) => {
    if (canOpen(row)) open(row.node!, row.evidenceLabel ?? rowLabel(row));
  };
  const groups = [
    ...new Set(rows.map((r) => r.group).filter((g): g is string => !!g)),
  ];
  const group = groups.includes(choice) ? choice : groups[0];
  const shown = group ? rows.filter((r) => r.group === group) : rows;
  const active = shown.find((r) => r.node === selected && selected);
  const matrix =
    m.moduleId === "comparison" && group !== "入样" && group !== "范围内收录";
  const topic = m.moduleId === "topics" ? m.data.topics[detail] : undefined;
  const pain =
    m.moduleId === "pain_points" ? m.data.clusters[detail] : undefined;
  return (
    <div className="rf-plot">
      {groups.length > 1 && (
        <div className="rf-groups" role="group" aria-label={title + "分组"}>
          {groups.map((g) => (
            <button
              key={g}
              type="button"
              aria-pressed={g === group}
              onClick={() => setChoice(g)}
            >
              {g}
            </button>
          ))}
        </div>
      )}
      {table ? (
        <div className="rf-scroll">
          <DataTable<Row>
            ariaLabel={title + "同值表"}
            data={shown}
            getRowId={rowKey}
            activeRowId={active ? rowKey(active) : null}
            columns={[
              {
                accessorKey: "label",
                header: m.moduleId === "trends" ? "时间（UTC）" : "分组",
                cell: ({ row: { original: r } }) =>
                  canOpen(r) ? (
                    <button className="rf-link" onClick={() => choose(r)}>
                      {r.label}
                    </button>
                  ) : (
                    r.label
                  ),
              },
              {
                accessorKey: "count",
                header: `数量（${shown[0]?.unit ?? "条"}）`,
                meta: { align: "right" },
                cell: (i) => i.row.original.count.toLocaleString(),
              },
              ...(shown.some((r) => r.note)
                ? [{ accessorKey: "note", header: "说明" }]
                : []),
            ]}
          />
        </div>
      ) : m.moduleId === "trends" ? (
        <EditorialTrend
          title={title}
          metrics={[
            {
              label:
                m.parameters?.bucket === "6h" ? "每六小时收录" : "每日收录",
              unit: "条",
              total: m.data.current,
              points: rows.map((r) => ({
                label: r.label,
                bucketAt: r.node!,
                value: r.count,
                isPartial: r.partial,
                isAnomaly: r.anomaly,
                canSelect: canOpen(r),
              })),
            },
          ]}
          selected={selected}
          onSelect={(node) => choose(rows.find((r) => r.node === node)!)}
        />
      ) : matrix && m.moduleId === "comparison" ? (
        <ComparisonMatrix
          data={m.data}
          overlap={group === "样本重叠"}
          selected={selected}
          choose={open}
          nodes={nodes}
        />
      ) : (
        <>
          <p className="rf-meta">
            {group ?? title} · {shown[0]?.unit ?? "条"}
            {group?.startsWith("立场 ·")
              ? " · 选择任一立场，查看该对象所有命中分句"
              : ""}
          </p>
          <EditorialBars
            key={group}
            title={group ?? title}
            items={shown.map((r) => ({
              key: rowKey(r),
              label: r.label,
              value: r.count,
              unit: r.unit,
              canSelect: canOpen(r),
            }))}
            selected={active && !active.evidenceLabel ? rowKey(active) : null}
            onSelect={(key) => choose(shown.find((r) => rowKey(r) === key)!)}
          />
        </>
      )}
      {!table &&
        m.moduleId === "sentiment" &&
        group === "情绪" &&
        m.data.trend.length > 0 && (
          <>
            <h3>分时情绪</h3>
            <EditorialTrend
              title="分时情绪"
              metrics={(
                ["positive", "neutral", "negative", "unclassified"] as const
              ).map((k, i) => {
                const byTime = new Map(m.data.trend.map((p) => [p.bucket, p]));
                return {
                  label: ["正向", "中性", "负向", "未分类"][i]!,
                  unit: "条",
                  total:
                    m.data.counts.find((c) => c.label === k)?.count ?? null,
                  points: timeBuckets(
                    window,
                    m.parameters?.bucket === "6h" ? 21600000 : day,
                  ).map((p) => {
                    const t = byTime.get(p.bucketAt);
                    // The service emits sparse label counts within each observed bucket.
                    return { ...p, value: t ? (t[k] ?? 0) : null };
                  }),
                };
              })}
            />
          </>
        )}
      {(topic || pain) && (
        <section className="rf-detail">
          <label>
            {topic ? "主题详情" : "问题原句"}
            <select
              value={detail}
              onChange={(e) => setDetail(Number(e.target.value))}
            >
              {rows.map((r, i) => (
                <option key={r.node} value={i}>
                  {i + 1}. {r.label}
                </option>
              ))}
            </select>
          </label>
          <p className="rf-meta">{rows[detail]?.note}</p>
          {topic && m.moduleId === "topics" && (
            <>
              <p>{topic.topTerms.map((t) => t.term).join(" · ")}</p>
              {m.data.timeSeries.length > 0 && (
                <TopicDays
                  series={m.data.timeSeries.filter(
                    (t) => t.topicIndex === topic.topicIndex,
                  )}
                />
              )}
            </>
          )}
          {pain && (
            <>
              {pain.examples[0] && (
                <blockquote>{pain.examples[0].text}</blockquote>
              )}
              <dl>
                {(["expectation", "constraint", "alternative"] as const).map(
                  (k, i) => (
                    <div key={k}>
                      <dt>{["期望", "约束", "替代方案"][i]}</dt>
                      <dd>{pain[k]?.text ?? "未提及"}</dd>
                    </div>
                  ),
                )}
              </dl>
            </>
          )}
          {canOpen(rows[detail]!) && (
            <button className="rf-link" onClick={() => choose(rows[detail]!)}>
              查看这组原文
            </button>
          )}
        </section>
      )}
      {m.moduleId === "comparison" &&
        group === "入样" &&
        m.data.groups.some((g) => g.distinctiveTerms?.length) && (
          <details className="rf-case">
            <summary>各组区分词 · 组内出现比例</summary>
            {m.data.groups.map((g) => (
              <div key={g.id}>
                <strong>{g.label}</strong>
                <p>
                  {g.distinctiveTerms
                    ?.map((t) => `${t.term} ${t.inGroupPct}%`)
                    .join(" · ") || "—"}
                </p>
              </div>
            ))}
          </details>
        )}
    </div>
  );
}
function TopicDays({
  series,
}: {
  series: { bucket: string; count: number }[];
}) {
  const [show, setShow] = useState(false);
  const items = series
    .slice()
    .sort((a, b) => a.bucket.localeCompare(b.bucket))
    .map((p) => ({ key: p.bucket, label: p.bucket, value: p.count }));
  return (
    <details
      className="rf-case"
      onToggle={(e) => setShow(e.currentTarget.open)}
    >
      <summary>按日查看 · 仅列有记录的日期（UTC）</summary>
      {show && (
        <>
          <EditorialBars title="主题每日入样数" items={items} />
          <div className="rf-scroll">
            <DataTable
              ariaLabel="主题每日入样数"
              data={items}
              columns={[
                { accessorKey: "label", header: "日期" },
                { accessorKey: "value", header: "入样数（条）" },
              ]}
            />
          </div>
        </>
      )}
    </details>
  );
}
