import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  BookOpen,
  Columns2,
  Focus,
  Check,
  Clock3,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useParams } from "react-router";
import { apiRequest, getAuthGeneration } from "@/api/client";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { Button } from "@/ui/Button";
import { ReportResults } from "./ReportResults";
import {
  completeTail,
  moduleInfo,
  states,
  stamp,
  type ModuleId,
  type Run,
} from "./reportModel";
import "./report.css";

export function Component() {
  const { id } = useParams();
  const search = useLocation().state?.discoverySearch;
  const auth = useAuthSession();
  return (
    <div className="rf-page">
      <main>
        <Link to={{ pathname: "/explore", search }} className="rf-back">
          <ArrowLeft size={15} />
          返回探索
        </Link>
        {auth.status === "loading" ? (
          <p role="status">正在读取账号…</p>
        ) : auth.isAuthenticated ? (
          <Report key={id + ":" + auth.authGeneration} id={id!} />
        ) : (
          <section className="rf-sheet">
            <h1>分析报告</h1>
            <p className="rf-summary">使用创建这份报告的账号继续阅读。</p>
            <Button
              onClick={() => auth.openAuthPrompt("登录后打开自己的分析报告")}
            >
              登录查看
            </Button>
          </section>
        )}
      </main>
    </div>
  );
}
function Report({ id }: { id: string }) {
  const { authGeneration } = useAuthSession(),
    client = useQueryClient();
  const path = "/analytics/runs/" + encodeURIComponent(id),
    key = ["report-status", id, authGeneration];
  const q = useQuery({
    queryKey: key,
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }) =>
      (await apiRequest<Run>(path, { signal, authGeneration })).data,
    refetchInterval: (q) =>
      !q.state.error &&
      ["queued", "running"].includes(q.state.data?.status ?? "")
        ? 2500
        : false,
  });
  const [chosen, setChosen] = useState<ModuleId | null>(null),
    [view, setView] = useState<"focus" | "grid" | "report">("focus"),
    [retry, setRetry] = useState<ModuleId[]>([]),
    [busy, setBusy] = useState(""),
    [error, setError] = useState("");
  const pending = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      pending.current?.abort();
    },
    [],
  );
  async function action(op: "cancel" | "retry") {
    setBusy(op);
    setError("");
    try {
      const r = await apiRequest<Run>(path + "/" + op, {
        method: "POST",
        authGeneration,
        body: op === "retry" ? { modules: retry } : undefined,
      });
      client.setQueryData(key, r.data);
      setRetry([]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  async function download(format: "json" | "markdown") {
    setBusy(format);
    setError("");
    const ctl = new AbortController();
    pending.current = ctl;
    try {
      const r = await fetch("/api/v1" + path + "/export?format=" + format, {
        credentials: "same-origin",
        signal: ctl.signal,
      });
      if (!r.ok) throw Error(`导出失败（${r.status}）`);
      const blob = await r.blob();
      if (!completeTail(format, await blob.slice(-128).text()))
        throw Error("导出中断，请重新下载。");
      if (getAuthGeneration() !== authGeneration || ctl.signal.aborted) return;
      const url = URL.createObjectURL(blob),
        a = document.createElement("a");
      a.href = url;
      a.download = `openfield-${id}.${format === "json" ? "json" : "md"}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      if (!ctl.signal.aborted) setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  if (q.isError)
    return (
      <section className="rf-sheet">
        <h1>报告暂不可读</h1>
        <p>{q.error.message}</p>
        <Button onClick={() => q.refetch()}>重新读取</Button>
      </section>
    );
  if (q.isPending) return <p role="status">正在打开报告…</p>;
  const run = q.data,
    done = run.modules.filter((m) => m.status === "succeeded"),
    active = chosen ?? (done[0] ?? run.modules[0]).moduleId,
    running = ["queued", "running"].includes(run.status);
  const selected =
    view === "focus"
      ? run.modules.filter((m) => m.moduleId === active)
      : run.modules;
  return (
    <>
      <header className="rf-title">
        <div>
          <h1>分析报告</h1>
          <p>
            {stamp(run.createdAt)} UTC 创建 · {run.modules.length} 个分析模块 ·{" "}
            {stamp(run.expiresAt)} UTC 到期
          </p>
        </div>
        <div className="rf-progress" role="status">
          <span>
            {states[run.status]} · {done.length} / {run.modules.length}
          </span>
          <progress value={done.length} max={run.modules.length} />
        </div>
      </header>
      <div className="rf-tools">
        <div role="group" aria-label="阅读视图">
          {(
            [
              ["focus", "聚焦", Focus],
              ["grid", "并排", Columns2],
              ["report", "连读", BookOpen],
            ] as const
          ).map(([k, label, Icon]) => (
            <Button
              active={view === k}
              variant="ghost"
              size="sm"
              key={k}
              aria-pressed={view === k}
              onClick={() => setView(k)}
            >
              <Icon size={14} />
              {label}
            </Button>
          ))}
        </div>
        <div>
          {running ? (
            <Button
              size="sm"
              disabled={!!busy}
              onClick={() => action("cancel")}
            >
              停止未完成模块
            </Button>
          ) : (
            done.length > 0 &&
            (["markdown", "json"] as const).map((f) => (
              <Button
                size="xs"
                variant="ghost"
                key={f}
                disabled={!!busy}
                onClick={() => download(f)}
              >
                {busy === f
                  ? "正在导出…"
                  : "导出 " + (f === "markdown" ? "Markdown" : "JSON")}
              </Button>
            ))
          )}
        </div>
      </div>
      {error && <p role="alert">{error}</p>}
      {run.errorMessage && <p role="status">{run.errorMessage}</p>}
      <div className={"rf-workbench rf-" + view}>
        <nav aria-label="报告目录">
          <h2>报告目录</h2>
          {run.modules.map((m, i) => (
            <button
              className="rf-nav-item"
              aria-current={
                view === "focus" && m.moduleId === active ? "true" : undefined
              }
              key={m.moduleId}
              onClick={() => {
                if (view === "focus") setChosen(m.moduleId);
                else
                  document
                    .getElementById("result-" + m.moduleId)
                    ?.scrollIntoView({ block: "start" });
              }}
            >
              <small>{String(i + 1).padStart(2, "0")}</small>
              <span>{moduleInfo[m.moduleId][0]}</span>
              {m.status === "succeeded" ? (
                <Check size={14} aria-label="已完成" />
              ) : (
                <span className="rf-meta">{states[m.status]}</span>
              )}
            </button>
          ))}
          {!running &&
            run.modules.some((m) =>
              ["failed", "cancelled"].includes(m.status),
            ) && (
              <fieldset>
                <legend>重新运行</legend>
                {run.modules
                  .filter((m) => ["failed", "cancelled"].includes(m.status))
                  .map((m) => (
                    <label key={m.moduleId}>
                      <input
                        type="checkbox"
                        checked={retry.includes(m.moduleId)}
                        onChange={() =>
                          setRetry((v) =>
                            v.includes(m.moduleId)
                              ? v.filter((k) => k !== m.moduleId)
                              : [...v, m.moduleId],
                          )
                        }
                      />
                      {moduleInfo[m.moduleId][0]}
                    </label>
                  ))}
                <Button
                  size="sm"
                  disabled={!!busy || !retry.length}
                  onClick={() => action("retry")}
                >
                  重试所选模块
                </Button>
              </fieldset>
            )}
        </nav>
        <div className="rf-canvas" aria-label="报告内容">
          {selected.map((m) => (
            <div id={"result-" + m.moduleId} key={m.moduleId}>
              {m.status === "succeeded" && m.resultId ? (
                <ReportResults
                  key={m.resultId}
                  focus={view === "focus"}
                  id={id}
                  moduleId={m.moduleId}
                  resultId={m.resultId}
                />
              ) : (
                <section className="rf-sheet">
                  <h2>{moduleInfo[m.moduleId][0]}</h2>
                  <p className="rf-empty">
                    <Clock3 size={16} />
                    {states[m.status]}。
                    {running
                      ? "可以先阅读已完成的模块，或稍后返回此页。"
                      : "在目录中选择此模块可重新运行。"}
                  </p>
                </section>
              )}
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
