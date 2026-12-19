import { useParams } from "react-router";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { Button } from "@/ui/Button";
import { ReportRunWorkspace } from "./ReportRunWorkspace";

export function Component() {
  const { id } = useParams();
  const auth = useAuthSession();

  if (auth.status === "loading") {
    return <p role="status" className="p-6 text-sm text-[var(--color-ink-secondary)]">正在读取账号状态…</p>;
  }

  if (!auth.isAuthenticated) {
    return (
      <section className="m-6 rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-elevated)] p-6 text-sm">
        <h1 className="text-[16px] font-semibold text-[var(--color-ink)]">深度分析报告</h1>
        <p className="mt-1 mb-3 text-[var(--color-ink-secondary)]">请登录创建该报告的账号后继续查看全套图表与证据。</p>
        <Button onClick={() => auth.openAuthPrompt("登录后打开分析报告")}>登录查看</Button>
      </section>
    );
  }

  return <ReportRunWorkspace key={`${id}:${auth.authGeneration}`} id={id!} />;
}
