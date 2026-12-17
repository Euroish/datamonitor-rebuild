import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, ChevronRight } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { apiRequest, createIdempotencyKey } from "@/api/client";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { Drawer } from "@/ui/Drawer";
import { Button } from "@/ui/Button";
import {
  moduleInfo,
  states,
  stamp,
  type Run,
  type ModuleId,
} from "./reportModel";
import "./report.css";

type Schema = {
  type?: string;
  minimum?: number;
  maximum?: number;
  anyOf?: { const: string }[];
  items?: { anyOf?: { const: string }[] };
};
type Catalog = {
  modules: {
    id: ModuleId;
    parametersSchema: { properties: Record<string, Schema> };
  }[];
  budgets: { sampleLimit: { default: number; min: number; max: number } };
};
type Scope = {
  universe: string;
  timeBasis: string;
  window: { preset: string } | { from: string; to: string };
  communities?: string[];
  platforms?: string[];
  monitorIds?: string[];
  sourceIds?: string[];
  batchIds?: string[];
  query?: unknown;
  filters: object;
};
const labels: Record<string, string> = {
  bucket: "时间粒度",
  baseline: "对比窗口",
  anomalySensitivity: "异动灵敏度",
  dimensions: "统计维度",
  limit: "展示条数",
  numTopics: "主题数量",
  maxVocab: "词表上限",
  phraseLength: "短语长度",
  languages: "语言代码",
  stanceTargets: "立场对象",
  minClusterSize: "每组最少条数",
  groupByCommunity: "按社区分别分组",
  unit: "共现单位",
  sort: "原文排序",
  kinds: "内容类型",
};
const choices: Record<string, string> = {
  "6h": "每六小时",
  "1d": "每天",
  previous_window: "上一窗口",
  none: "无",
  sentence: "句",
  document: "条内容",
  score: "互动量",
  time: "时间",
  relevance: "相关度",
  post: "帖子",
  comment: "评论",
  article: "文章",
  community: "社区",
  platform: "平台",
  kind: "内容类型",
  domain: "域名",
  language: "语言",
  author: "作者",
  intent: "意图",
};
function Parameter({ id, name, s }: { id: ModuleId; name: string; s: Schema }) {
  const key = id + "." + name;
  if (!labels[name]) return null;
  const select = s.anyOf ?? s.items?.anyOf;
  return (
    <label className="rf-field">
      {labels[name]}
      {select ? (
        <select
          name={key}
          multiple={!!s.items}
          required={name === "dimensions"}
          defaultValue={
            s.items ? (name === "dimensions" ? ["platform", "kind"] : []) : ""
          }
        >
          {!s.items && <option value="">使用默认值</option>}
          {select.map((v) => (
            <option key={v.const} value={v.const}>
              {choices[v.const] ?? v.const}
            </option>
          ))}
        </select>
      ) : s.type === "boolean" ? (
        <input type="checkbox" name={key} />
      ) : s.type === "number" || s.type === "integer" ? (
        <input
          name={key}
          type="number"
          min={s.minimum}
          max={s.maximum}
          step={s.type === "integer" ? 1 : "any"}
          placeholder={`${s.minimum}–${s.maximum}`}
        />
      ) : (
        <input name={key} placeholder="多个值用逗号分隔" maxLength={240} />
      )}
    </label>
  );
}
export function ReportComposer({
  scope,
  onClose,
  initialModules = ["trends", "facets"],
  question,
  sourceLabel,
  supplementBatchId,
  windows,
}: {
  scope: Scope;
  onClose: () => void;
  initialModules?: ModuleId[];
  question?: string;
  sourceLabel?: string;
  supplementBatchId?: string;
  windows?: { from: string; to: string }[];
}) {
  const { authGeneration } = useAuthSession(),
    navigate = useNavigate();
  const location = useLocation();
  const catalog = useQuery({
    queryKey: ["report-catalog", authGeneration],
    queryFn: async ({ signal }) =>
      (
        await apiRequest<Catalog>("/analytics/modules", {
          signal,
          authGeneration,
        })
      ).data,
  });
  const [selected, setSelected] = useState<ModuleId[]>(initialModules);
  const [customize, setCustomize] = useState(!question);
  const [part, setPart] = useState(0);
  const window = windows?.[part] ?? scope.window;
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const last = useRef({ body: "", key: "" });
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!catalog.data || busy) return;
    setError("");
    const fields = new FormData(e.currentTarget);
    const modules = catalog.data.modules
      .filter((m) => selected.includes(m.id))
      .map(({ id, parametersSchema }) => {
        const parameters: Record<string, unknown> = {};
        for (const [k, s] of Object.entries(parametersSchema.properties)) {
          const v = fields
            .getAll(id + "." + k)
            .map(String)
            .map((x) => x.trim())
            .filter(Boolean);
          if (!v.length) continue;
          parameters[k] =
            s.type === "array"
              ? v.flatMap((t) =>
                  t
                    .split(/[,，]/)
                    .map((x) => x.trim())
                    .filter(Boolean),
                )
              : s.type === "boolean"
                ? true
                : s.type === "number" || s.type === "integer"
                  ? Number(v[0])
                  : v[0];
        }
        if (id === "comparison") {
          const names = ["left", "right"].map((k) =>
              String(fields.get(k)).trim(),
            ),
            attr = String(fields.get("attribute")).trim();
          if (!attr || names.some((n) => !n) || names[0] === names[1])
            return null;
          parameters.groups = names.map((label, i) => ({
            id: "g" + i,
            label,
            aliases: [label],
          }));
          parameters.attributes = [{ id: attr, aliases: [attr] }];
        }
        return { id, parameters };
      });
    if (modules.includes(null)) {
      setError("请填写两个不同的对象和一个比较属性。");
      return;
    }
    const body = {
      scope: { ...scope, window },
      supplementBatchId,
      modules,
      sampling: {
        mode: "stratified",
        sampleLimit: Number(fields.get("budget")),
      },
    };
    const encoded = JSON.stringify(body);
    if (last.current.body !== encoded)
      last.current = { body: encoded, key: createIdempotencyKey("report") };
    setBusy(true);
    try {
      const { data } = await apiRequest<Run>("/analytics/runs", {
        authGeneration,
        method: "POST",
        body,
        idempotencyKey: last.current.key,
      });
      navigate("/explore/runs/" + data.runId, {
        state: question ? { discoverySearch: location.search } : undefined,
      });
    } catch (err) {
      setBusy(false);
      setError((err as Error).message);
    }
  }
  return (
    <Drawer
      open
      onOpenChange={(v) => {
        if (!v && !busy) onClose();
      }}
      title={question ?? "组合分析报告"}
      size="wide"
      footer={
        <div className="flex items-center justify-between gap-3">
          <span className="text-sm">已选 {selected.length} 项</span>
          <Button
            form="report-recipe"
            type="submit"
            variant="primary"
            disabled={busy || !catalog.data || !selected.length}
          >
            {busy ? "正在创建…" : "生成报告"}
            <ChevronRight size={15} />
          </Button>
        </div>
      }
    >
      <p className="rf-meta pb-4">
        {scope.batchIds
          ? scope.batchIds.length > 1
            ? "所选批次合并去重"
            : "仅本批次"
          : supplementBatchId
            ? "来源存量与本次补采"
            : scope.monitorIds
              ? "当前监测"
              : scope.sourceIds
                ? "来源已有内容"
                : "已收录内容"}{" "}
        ·{" "}
        {sourceLabel ??
          [
            scope.communities?.join("、") || "全部社区",
            scope.platforms?.join("、") || "全部平台",
          ].join(" · ")}{" "}
        ·{" "}
        {"preset" in window ? (
          "近 " + parseInt(window.preset) + " 天"
        ) : windows && windows.length > 1 ? (
          <label>
            分析时段（每段最多 90 天）{" "}
            <select
              value={part}
              onChange={(e) => setPart(Number(e.target.value))}
            >
              {windows.map((w, i) => (
                <option key={w.from} value={i}>
                  {stamp(w.from)} 至 {stamp(w.to)} UTC
                </option>
              ))}
            </select>
          </label>
        ) : (
          stamp(window.from) + " 至 " + stamp(window.to) + " UTC"
        )}
        {scope.query ? " · 已应用关键词" : ""}
      </p>
      {catalog.isError ? (
        <Button onClick={() => catalog.refetch()}>
          模块目录读取失败 · 重试
        </Button>
      ) : catalog.isPending ? (
        <p role="status">正在读取可用模块…</p>
      ) : (
        <form id="report-recipe" onSubmit={submit}>
          {question && <>
            <p className="rf-meta">按发布时段重新核对授权库存。趋势与分布统计整个范围，主题、需求和立场来自抽样文本。仅生成报告。</p>
            <button type="button" className="my-3 text-sm underline" onClick={() => setCustomize(!customize)}>
              {customize ? "收起未选模块" : "自定义模块与抽样上限"}
            </button>
          </>}
          {catalog.data.modules.filter(m => customize || selected.includes(m.id)).map(({ id, parametersSchema }) => (
            <section key={id} className="rf-choice">
              <label>
                {customize && <input
                  type="checkbox"
                  checked={selected.includes(id)}
                  onChange={() =>
                    setSelected((v) =>
                      v.includes(id) ? v.filter((x) => x !== id) : [...v, id],
                    )
                  }
                />}
                <span>
                  <strong>{moduleInfo[id][0]}</strong>
                  <small>{moduleInfo[id][1]}</small>
                </span>
              </label>
              {selected.includes(id) && (
                <details open={id === "comparison" || undefined}>
                  <summary>分析参数</summary>
                  <div className="rf-fields">
                    {id === "comparison" &&
                      ["left", "right", "attribute"].map((v, i) => (
                        <label className="rf-field" key={v}>
                          {["对象一", "对象二", "比较属性"][i]}
                          <input required maxLength={100} name={v} />
                        </label>
                      ))}
                    {Object.entries(parametersSchema.properties).map(
                      ([k, s]) => (
                        <Parameter key={k} id={id} name={k} s={s} />
                      ),
                    )}
                  </div>
                </details>
              )}
            </section>
          ))}
          <label className="rf-field mt-5" hidden={!customize}>
            文本抽样上限
            <input
              type="number"
              name="budget"
              required
              defaultValue={catalog.data.budgets.sampleLimit.default}
              min={catalog.data.budgets.sampleLimit.min}
              max={catalog.data.budgets.sampleLimit.max}
            />
          </label>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
    </Drawer>
  );
}
export function ReportHistory() {
  const { authGeneration } = useAuthSession();
  const location = useLocation();
  const q = useQuery({
    queryKey: ["report-history", authGeneration],
    staleTime: 0,
    queryFn: async ({ signal }) =>
      (
        await apiRequest<{ items: Run[] }>("/analytics/runs?limit=12", {
          signal,
          authGeneration,
        })
      ).data,
  });
  return (
    <section className="rf-history">
      <h2>最近的分析报告</h2>
      {q.isError ? (
        <Button onClick={() => q.refetch()}>读取失败 · 重试</Button>
      ) : q.isPending ? (
        <p>正在读取报告…</p>
      ) : q.data.items.length ? (
        <div className="max-h-60 overflow-y-auto">
          {q.data.items.map((r) => (
            <Link to={"/explore/runs/" + r.runId} key={r.runId} state={{ discoverySearch: location.search }}>
              <span>
                {moduleInfo[r.modules[0].moduleId][0]}
                {r.modules.length > 1 ? `等 ${r.modules.length} 项` : ""}
              </span>
              <small>
                {stamp(r.createdAt)} UTC · {states[r.status]}
              </small>
              <ArrowUpRight size={15} />
            </Link>
          ))}
        </div>
      ) : (
        <p className="rf-meta">选择分析模块后，生成的报告会保存在这里。</p>
      )}
    </section>
  );
}
