import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import type { CollectionSource } from "@contracts/collection";
import { ApiError, apiRequest } from "@/api/client";
import { providerBudgetBounds } from "@contracts/collection-budget";
import type { PlanPolicyInput } from "@contracts/collection";
import type { Static } from "@sinclair/typebox";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { Button } from "@/ui/Button";

type Usage = {
  bypassPlanLimits: boolean;
  resetsAtUtc: string;
  myUsage: { resourcesReserved: number; requestsExecuted: number };
  effectivePolicy: {
    dailyResources: number | null;
    minScheduleIntervalHours: number;
    allowAutoSchedule: boolean;
  };
};
type Key = {
  id: string;
  label: string;
  scopes: string[];
  allowed_source_ids: string[] | null;
  expires_at: string;
};
type Budget = {
  provider: string;
  enabled: boolean;
  daily_requests: number;
  requests_today: number;
  monthly_requests: number;
  requests_month: number;
  resources_today: number;
  resources_month: number;
  daily_resources: number | null;
  monthly_resources: number | null;
  minimum_interval_ms: number;
  revision: number;
};
const permissions = {
  read: "读取",
  collect: "提交采集",
  export: "导出",
  ingest: "写入内容",
  "sources:write": "管理来源",
  "projects:write": "管理项目",
};
function usePersonal<T>(path: string, enabled = true) {
  const { authGeneration } = useAuthSession();
  return useQuery({
    queryKey: ["account", authGeneration, path],
    enabled,
    retry: false,
    queryFn: async ({ signal }) =>
      (await apiRequest<T>(path, { authGeneration, signal })).data,
  });
}
export function Operations({ staff }: { staff: boolean }) {
  const allowance = usePersonal<Usage>("/quotas/summary?mine=true");
  const usage = allowance.data;
  const { user } = useAuthSession();
  return (
    <div className="account-ops">
      <section>
        <h2>采集与额度</h2>
        {usage ? (
          <>
            <p>
              今日已预留 {usage.myUsage.resourcesReserved.toLocaleString()} /{" "}
              {usage.effectivePolicy.dailyResources?.toLocaleString() ?? "不限"}{" "}
              条 · 已执行 {usage.myUsage.requestsExecuted} 次请求
            </p>
            <p>
              {usage.bypassPlanLimits
                ? "按系统渠道预算采集，个人不限额"
                : usage.effectivePolicy.allowAutoSchedule
                  ? "自动采集最短间隔 " +
                    usage.effectivePolicy.minScheduleIntervalHours +
                    " 小时"
                  : "当前方案支持手动监测"}{" "}
              · 额度每日 00:00 UTC 重置
            </p>
          </>
        ) : (
          <p>{allowance.isError ? "读取个人额度失败" : "正在读取额度…"}</p>
        )}
        <nav className="flex flex-wrap gap-5">
          <a href="/monitors">管理监测</a>
          <a href="/explore?view=collect">采集与调度状态</a>
        </nav>
      </section>
      {staff && (
        <>
          <PurchaseLedger />
          <BudgetControls />
          {user?.role === "owner" && <PlanControls />}
          <MachineKeys />
        </>
      )}
    </div>
  );
}
type Receipt = {
  dispatchId: string;
  jobId: string;
  label: string | null;
  provider: string;
  unit: string;
  day: string;
  reserved: string;
  actual: string | null;
  status: string | null;
  phase: string | null;
  runId: string | null;
  batchId: string | null;
};
type Ledger = {
  accounts: {
    account: string;
    unit: string;
    dailyLimit: string;
    settled: string;
    unsettled: string;
    remaining: string;
  }[];
  receipts: Receipt[];
  unresolved: {
    jobId: string;
    provider: string;
    label: string;
    createdAt: string;
  }[];
};
function PurchaseLedger() {
  const { authGeneration } = useAuthSession();
  const [open, setOpen] = useState(false);
  const ledger = usePersonal<Ledger>("/sources/purchases", open);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  async function settle(event: FormEvent<HTMLFormElement>, r: Receipt) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const invoiceReference = String(form.get("reference")).trim();
    if (!invoiceReference || saving) return;
    setSaving(true);
    setNotice("");
    try {
      await apiRequest("/source-jobs/" + r.jobId + "/reconcile", {
        method: "POST",
        authGeneration,
        body: {
          dispatchId: r.dispatchId,
          unit: r.unit,
          actual: Number(form.get("actual")),
          invoiceReference,
        },
      });
      await ledger.refetch();
      setNotice("已登记账单 · " + r.label);
    } catch (e) {
      setNotice(
        e instanceof ApiError && e.status === 409
          ? "回执状态已变化，请刷新账目。"
          : e instanceof Error
            ? e.message
            : "登记失败",
      );
    } finally {
      setSaving(false);
    }
  }
  return (
    <section>
      <details onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary>采购与对账</summary>
        <div className="ops-row">
          <span>内部日预算 · UTC 00:00 重置</span>
          <Button
            size="sm"
            disabled={ledger.isFetching || saving}
            onClick={() => void ledger.refetch()}
          >
            刷新账目
          </Button>
        </div>
        {ledger.isError ? (
          <p role="alert">读取账目失败</p>
        ) : ledger.isPending ? (
          <p>正在读取账目…</p>
        ) : (
          <>
            {ledger.data.accounts.map((a) => (
              <div key={a.account} className="ops-rule">
                <div className="ops-row">
                  <b>
                    {a.account} · {a.unit}
                  </b>
                  <strong>可用 {a.remaining}</strong>
                </div>
                <div className="ops-counts">
                  <span>每日上限 {a.dailyLimit}</span>
                  <span>今日已结算 {a.settled}</span>
                  <span>跨日累计待结算 {a.unsettled}</span>
                </div>
              </div>
            ))}
            {ledger.data.accounts.length === 0 && <p>尚未设置付费账户。</p>}
            {ledger.data.unresolved.length > 0 && (
              <details className="ops-rule">
                <summary>
                  扣费状态未知 · {ledger.data.unresolved.length} 笔
                </summary>
                <p>
                  以下任务已隔离。请按任务编号核对供应商记录，避免重复扣费。
                </p>
                {ledger.data.unresolved.map((j) => (
                  <div key={j.jobId} className="py-2">
                    {j.provider} · {j.label} · {j.createdAt.slice(0, 10)}
                    <small className="block">{j.jobId}</small>
                  </div>
                ))}
              </details>
            )}
            <p>最近 100 笔回执，待结算优先。仅按供应商账单登记实际费用。</p>
            {notice && <p role="status">{notice}</p>}
            {ledger.data.receipts.map((r) => (
              <details key={r.dispatchId} className="ops-rule">
                <summary>
                  {r.label ?? r.provider} ·{" "}
                  {r.actual === null
                    ? "预留 " + r.reserved
                    : "实付 " + r.actual}{" "}
                  {r.unit}
                </summary>
                <p>
                  {r.day} · {r.provider} · 预留 {r.reserved} {r.unit}
                </p>
                <small>
                  任务 {r.jobId}
                  <br />
                  回执 {r.dispatchId}
                  {r.runId && (
                    <>
                      <br />
                      Run {r.runId}
                    </>
                  )}
                  {r.batchId && (
                    <>
                      <br />
                      采购批次 {r.batchId}
                    </>
                  )}
                </small>
                {r.actual === null &&
                  r.status === "succeeded" &&
                  r.phase === "committed" &&
                  r.runId && (
                    <form
                      className="ops-settings"
                      onSubmit={(e) => void settle(e, r)}
                    >
                      <label>
                        账单实付（{r.unit}）
                        <input
                          type="number"
                          name="actual"
                          min={0}
                          max={1000000000}
                          step="0.000001"
                          required
                        />
                      </label>
                      <label>
                        账单凭证编号
                        <input
                          type="text"
                          name="reference"
                          maxLength={160}
                          required
                          pattern={String.raw`.*\S.*`}
                        />
                      </label>
                      <Button type="submit" disabled={saving} variant="primary">
                        确认登记实付金额
                      </Button>
                    </form>
                  )}
              </details>
            ))}
          </>
        )}
      </details>
    </section>
  );
}
type Plan = Required<Static<typeof PlanPolicyInput>> & {
  planTier: "free" | "pro";
};
const amount = (n: number | null) => (n === null ? "不限" : n.toLocaleString());
function numberField(
  name: string,
  label: string,
  value: number | null,
  bounds: { minimum: number; maximum: number },
  optional = false,
) {
  return (
    <label>
      {label}
      <input
        type="number"
        name={name}
        min={bounds.minimum}
        max={bounds.maximum}
        required={!optional}
        defaultValue={value ?? ""}
        placeholder={optional ? "不限" : undefined}
      />
    </label>
  );
}
function optionalLimit(data: FormData, key: string) {
  const value = data.get(key);
  return value === "" ? null : Number(value);
}
function SettingsForm({
  path,
  children,
  values,
  refresh,
  close,
}: {
  path: string;
  children: React.ReactNode;
  values: (form: FormData) => object;
  refresh: () => Promise<unknown>;
  close: () => void;
}) {
  const { authGeneration } = useAuthSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = values(new FormData(event.currentTarget));
    setBusy(true);
    setError("");
    try {
      await apiRequest(path, { method: "PUT", body, authGeneration });
      await refresh();
      close();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        setConflict(true);
        setError("设置已被其他人更新。请重新载入后编辑。");
      } else
        setError(
          e instanceof ApiError && e.status === 403
            ? "请重新登录并完成管理员验证。"
            : e instanceof Error
              ? e.message
              : "保存失败",
        );
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit} className="ops-settings">
      <fieldset
        disabled={busy || conflict}
        className="grid min-w-0 gap-4 sm:grid-cols-2"
      >
        {children}
      </fieldset>
      {error && <span role="alert">{error}</span>}
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" disabled={busy} onClick={close}>
          取消
        </Button>
        {conflict ? (
          <Button
            size="sm"
            type="button"
            onClick={async () => {
              await refresh();
              close();
            }}
          >
            重新载入
          </Button>
        ) : (
          <Button size="sm" type="submit" variant="primary" disabled={busy}>
            {busy ? "保存中…" : "保存设置"}
          </Button>
        )}
      </div>
    </form>
  );
}
function BudgetControls() {
  const budgets = usePersonal<{ budgets: Budget[] }>("/sources/budgets");
  const [edit, setEdit] = useState<Budget>();

  return (
    <section>
      <details>
        <summary>渠道预算与用量</summary>
        <p>
          所有账号共享渠道预算。资源上限留空表示不限，填 0
          表示暂停。付费渠道另按采购批次和金额上限执行。
        </p>
        {budgets.isError ? (
          <p role="alert">读取渠道用量失败</p>
        ) : budgets.isPending ? (
          <p>正在读取渠道…</p>
        ) : (
          budgets.data.budgets.map((row) => {
            const b = edit?.provider === row.provider ? edit : null;
            return (
              <div key={row.provider} className="ops-rule">
                <div className="ops-row">
                  <b>
                    {row.provider} · {row.enabled ? "启用" : "停用"}
                  </b>

                  {!b && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!!edit}
                      onClick={() => {
                        setEdit(row);
                      }}
                    >
                      调整预算
                    </Button>
                  )}
                </div>
                <div className="ops-counts">
                  <span>
                    今日请求 {amount(row.requests_today)} /{" "}
                    {amount(row.daily_requests)}
                  </span>
                  <span>
                    本月请求 {amount(row.requests_month)} /{" "}
                    {amount(row.monthly_requests)}
                  </span>
                  <span>
                    今日资源 {amount(row.resources_today)} /{" "}
                    {amount(row.daily_resources)}
                  </span>
                  <span>
                    本月资源 {amount(row.resources_month)} /{" "}
                    {amount(row.monthly_resources)}
                  </span>
                </div>
                {b && (
                  <SettingsForm
                    path={"/sources/budgets/" + b.provider}
                    refresh={budgets.refetch}
                    close={() => setEdit(undefined)}
                    values={(f) => ({
                      revision: b.revision,
                      enabled: f.has("enabled"),
                      dailyRequests: Number(f.get("dailyRequests")),
                      monthlyRequests: Number(f.get("monthlyRequests")),
                      dailyResources: optionalLimit(f, "dailyResources"),
                      monthlyResources: optionalLimit(f, "monthlyResources"),
                      minimumIntervalMs: Number(f.get("minimumIntervalMs")),
                    })}
                  >
                    <label className="sm:col-span-2">
                      <input
                        type="checkbox"
                        name="enabled"
                        defaultChecked={b.enabled}
                      />
                      启用 {b.provider}
                    </label>
                    {numberField(
                      "dailyRequests",
                      "每日请求",
                      b.daily_requests,
                      providerBudgetBounds.dailyRequests,
                    )}
                    {numberField(
                      "monthlyRequests",
                      "每月请求",
                      b.monthly_requests,
                      providerBudgetBounds.monthlyRequests,
                    )}
                    {numberField(
                      "dailyResources",
                      "每日资源",
                      b.daily_resources,
                      providerBudgetBounds.dailyResources,
                      true,
                    )}
                    {numberField(
                      "monthlyResources",
                      "每月资源",
                      b.monthly_resources,
                      providerBudgetBounds.monthlyResources,
                      true,
                    )}
                    {numberField(
                      "minimumIntervalMs",
                      "最短请求间隔（毫秒）",
                      b.minimum_interval_ms,
                      providerBudgetBounds.minimumIntervalMs,
                    )}
                  </SettingsForm>
                )}
              </div>
            );
          })
        )}
      </details>
    </section>
  );
}
function PlanControls() {
  const [open, setOpen] = useState(false);
  const plans = usePersonal<{ planPolicies: Plan[] }>("/quotas/summary", open);
  const [edit, setEdit] = useState<Plan>();
  return (
    <section>
      <details onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary>套餐与调度限制</summary>
        <p>
          修改影响该套餐下的成员。个人覆盖优先，Owner
          单独按系统预算执行。每日上限留空表示不限，填 0 表示暂停。
        </p>
        {plans.isError ? (
          <p role="alert">读取套餐失败</p>
        ) : (
          plans.data?.planPolicies.map((row) => {
            const p = edit?.planTier === row.planTier ? edit : null;
            return (
              <div key={row.planTier} className="ops-rule">
                <div className="ops-row">
                  <b>
                    {row.planTier.toUpperCase()} · 每日资源{" "}
                    {amount(row.dailyResources)}
                  </b>
                  {!p && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!!edit}
                      onClick={() => setEdit(row)}
                    >
                      编辑套餐
                    </Button>
                  )}
                </div>
                <div className="ops-counts">
                  <span>
                    {row.manualCollectEnabled
                      ? "手动单批 " + amount(row.maxBatchLimit) + " 条"
                      : "手动采集关闭"}
                  </span>
                  <span>
                    {row.allowAutoSchedule
                      ? "最多 " +
                        row.maxScheduledTasks +
                        " 个监测 · 最短 " +
                        row.minScheduleIntervalHours +
                        " 小时"
                      : "自动采集关闭"}
                  </span>
                </div>
                {p && (
                  <SettingsForm
                    path={"/quotas/plans/" + p.planTier}
                    refresh={plans.refetch}
                    close={() => setEdit(undefined)}
                    values={(f) =>
                      ({
                        revision: p.revision,
                        allowedProviders: p.allowedProviders,
                        allowedSourceIds: p.allowedSourceIds,
                        manualCollectEnabled: f.has("manualCollectEnabled"),
                        allowAutoSchedule: f.has("allowAutoSchedule"),
                        dailyRequests: optionalLimit(f, "dailyRequests"),
                        dailyResources: optionalLimit(f, "dailyResources"),
                        maxBatchLimit: Number(f.get("maxBatchLimit")),
                        maxCommentsPerPost: Number(f.get("maxCommentsPerPost")),
                        maxScheduledTasks: Number(f.get("maxScheduledTasks")),
                        minScheduleIntervalHours: Number(
                          f.get("minScheduleIntervalHours"),
                        ),
                      }) satisfies Static<typeof PlanPolicyInput>
                    }
                  >
                    <label>
                      <input
                        type="checkbox"
                        defaultChecked={p.manualCollectEnabled}
                        name="manualCollectEnabled"
                      />
                      允许手动采集
                    </label>
                    <label>
                      <input
                        type="checkbox"
                        defaultChecked={p.allowAutoSchedule}
                        name="allowAutoSchedule"
                      />
                      允许自动采集
                    </label>
                    {numberField(
                      "dailyRequests",
                      "每日请求",
                      p.dailyRequests,
                      { minimum: 0, maximum: 100000 },
                      true,
                    )}
                    {numberField(
                      "dailyResources",
                      "每日资源",
                      p.dailyResources,
                      { minimum: 0, maximum: 10000000 },
                      true,
                    )}
                    {numberField("maxBatchLimit", "单批条数", p.maxBatchLimit, {
                      minimum: 1,
                      maximum: 10000,
                    })}
                    {numberField(
                      "maxCommentsPerPost",
                      "每帖评论数",
                      p.maxCommentsPerPost,
                      { minimum: 0, maximum: 500 },
                    )}
                    {numberField(
                      "maxScheduledTasks",
                      "同时开启的监测数",
                      p.maxScheduledTasks,
                      { minimum: 0, maximum: 100 },
                    )}
                    {numberField(
                      "minScheduleIntervalHours",
                      "最短调度间隔（小时）",
                      p.minScheduleIntervalHours,
                      { minimum: 1, maximum: 168 },
                    )}
                  </SettingsForm>
                )}
              </div>
            );
          })
        )}
      </details>
    </section>
  );
}
function MachineKeys() {
  const { authGeneration } = useAuthSession();
  const keys = usePersonal<{ keys: Key[] }>("/access/keys");
  const [open, setOpen] = useState(false);
  const sources = usePersonal<{ sources: CollectionSource[] }>(
    "/sources?state=active",
    open,
  );
  const [term, search] = useState("");
  const [ids, setIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [secret, setSecret] = useState("");
  const [copied, setCopied] = useState(false);
  const [revoke, setRevoke] = useState("");
  const visible = (sources.data?.sources ?? []).filter((s) =>
    [s.label, s.primaryProvider, s.platform]
      .join(" ")
      .toLowerCase()
      .includes(term.trim().toLowerCase()),
  );
  async function change(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      if (event) {
        const form = new FormData(event.currentTarget);
        const label = String(form.get("label")).trim();
        const scopes = form.getAll("scope");
        if (!label || !scopes.length || !ids.length) {
          setError("请填写名称，并选择权限和来源。");
          return;
        }
        const result = await apiRequest<{ token: string }>("/access/keys", {
          method: "POST",
          authGeneration,
          body: {
            label,
            scopes,
            allowedSourceIds: ids,
            expiresInDays: Number(form.get("days")),
          },
        });
        setSecret(result.data.token);
        setCopied(false);
        setOpen(false);
        setIds([]);
        search("");
      } else {
        await apiRequest("/access/keys/" + revoke, {
          method: "DELETE",
          authGeneration,
        });
        setRevoke("");
      }
      await keys.refetch();
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失败，请重新加载账户。");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section>
      <div className="ops-row">
        <h2>机器密钥 · Machine Key</h2>
        {!secret && (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => {
              setOpen(!open);
              setError("");
              setRevoke("");
            }}
          >
            {open ? "取消" : "新建密钥"}
          </Button>
        )}
      </div>
      <p>供外部程序访问指定来源。网页创建监测和手动采集直接使用当前账号。</p>
      {open && (
        <form onSubmit={change} autoComplete="off">
          <fieldset disabled={busy} className="grid min-w-0 gap-4">
            <label>
              密钥名称
              <input
                name="label"
                required
                maxLength={100}
                placeholder="例如：每周数据导出"
              />
            </label>
            <label>
              有效天数
              <input
                name="days"
                type="number"
                min={1}
                max={90}
                defaultValue={30}
                required
              />
            </label>
            <fieldset>
              <legend>权限</legend>
              <div className="flex flex-wrap gap-x-4 gap-y-2">
                {Object.entries(permissions).map(([value, label]) => (
                  <label key={value}>
                    <input
                      type="checkbox"
                      name="scope"
                      value={value}
                      defaultChecked={value === "read"}
                    />
                    {label}
                  </label>
                ))}
              </div>
            </fieldset>
            <label>
              授权来源 · 已选 {ids.length}
              <input
                type="search"
                placeholder="按名称、平台或渠道搜索"
                value={term}
                onChange={(e) => search(e.target.value)}
              />
            </label>
            <div className="flex flex-wrap gap-4">
              <button
                type="button"
                onClick={() =>
                  setIds([...new Set([...ids, ...visible.map((s) => s.id)])])
                }
              >
                全选当前结果 ({visible.length})
              </button>
              <button type="button" onClick={() => setIds([])}>
                清空选择
              </button>
            </div>
            <div className="max-h-52 overflow-y-auto">
              {sources.isError
                ? "来源读取失败"
                : sources.isPending
                  ? "正在读取来源…"
                  : visible.map((s) => (
                      <label key={s.id} className="py-1">
                        <input
                          type="checkbox"
                          checked={ids.includes(s.id)}
                          onChange={(e) =>
                            setIds(
                              e.target.checked
                                ? [...ids, s.id]
                                : ids.filter((id) => id !== s.id),
                            )
                          }
                        />
                        {s.label} · {s.primaryProvider}
                      </label>
                    ))}
            </div>
            <Button type="submit" variant="primary" disabled={busy}>
              {busy ? "创建中…" : "创建密钥"}
            </Button>
          </fieldset>
        </form>
      )}
      {secret && (
        <div>
          <label>
            仅本次可复制，请保存到密钥管理器
            <input type="password" autoComplete="off" readOnly value={secret} />
          </label>
          <div className="mt-3 flex gap-2">
            <Button
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(secret);
                  setCopied(true);
                  setError("");
                } catch {
                  setError("请允许浏览器访问剪贴板后重试。");
                }
              }}
            >
              {copied ? "已复制" : "复制密钥"}
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                setSecret("");
                setError("");
              }}
            >
              关闭
            </Button>
          </div>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {keys.isError ? (
        <p role="alert">读取密钥失败</p>
      ) : keys.isPending ? (
        <p>正在读取密钥…</p>
      ) : !keys.data.keys.length ? (
        <p>当前账号还没有机器密钥。</p>
      ) : (
        keys.data.keys.map((k) => (
          <div className="ops-row" key={k.id}>
            <div className="min-w-0">
              <b>{k.label}</b>
              <small className="block">
                {k.scopes.join(" · ")} ·{" "}
                {k.allowed_source_ids === null
                  ? "全部来源"
                  : k.allowed_source_ids.length + " 个来源"}{" "}
                · {new Date(k.expires_at).toLocaleDateString()}{" "}
                {Date.parse(k.expires_at) < Date.now() ? "已到期" : "到期"}
              </small>
            </div>
            {revoke === k.id ? (
              <div className="flex gap-2">
                <Button disabled={busy} size="sm" onClick={() => void change()}>
                  确认撤销
                </Button>
                <Button
                  disabled={busy}
                  size="sm"
                  variant="ghost"
                  onClick={() => setRevoke("")}
                >
                  取消
                </Button>
              </div>
            ) : (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy || open || !!secret}
                onClick={() => setRevoke(k.id)}
              >
                撤销
              </Button>
            )}
          </div>
        ))
      )}
    </section>
  );
}
