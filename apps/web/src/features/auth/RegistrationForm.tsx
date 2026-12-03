import { useEffect, useRef, useState, type FormEvent } from "react";
import { ApiError, apiRequest } from "@/api/client";
import type { RegistrationAccepted, RegistrationFinishRequest, RegistrationStartRequest } from "@/api/contracts";
import { Button } from "@/ui/Button";
import { StateNotice } from "@/ui/StateNotice";
import { Turnstile } from "./Turnstile";

const inputClass = "h-10 w-full rounded-[var(--radius-control)] bg-[var(--color-inset)] px-3 text-[14px] text-[var(--color-ink)] outline-none ring-1 ring-transparent focus:bg-[var(--color-surface)] focus:ring-[var(--color-border-strong)]";
const labelClass = "block space-y-1.5 text-[13px] font-medium text-[var(--color-ink-secondary)]";

export function RegistrationForm({ siteKey, publicRegistration, initialEmail, onBack, onRegistered }: {
  siteKey: string;
  publicRegistration: boolean;
  initialEmail: string;
  onBack: () => void;
  onRegistered: (email: string) => void;
}) {
  const [email, setEmail] = useState(initialEmail);
  const [invite, setInvite] = useState("");
  const [proof, setProof] = useState("");
  const [proofGeneration, setProofGeneration] = useState(0);
  const [challengeId, setChallengeId] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => {
    const pending = new AbortController();
    controller.current = pending;
    return () => pending.abort();
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const signal = controller.current!.signal;
    setSubmitting(true);
    setError(null);
    try {
      if (challengeId) {
        const body: RegistrationFinishRequest = { challengeId, code, password };
        await apiRequest("/auth/email/register/finish", { method: "POST", body, signal });
        onRegistered(email.trim());
      } else {
        const body: RegistrationStartRequest = { email: email.trim(), proof, ...(invite.trim() ? { invite: invite.trim() } : {}) };
        const response = await apiRequest<RegistrationAccepted>("/auth/email/register/start", {
          method: "POST", body, signal,
        });
        setChallengeId(response.data.challengeId);
      }
    } catch (err) {
      if (signal.aborted) return;
      const details = err instanceof ApiError ? err.details as { error?: { message?: string } } : null;
      setError(details?.error?.message ?? (err instanceof ApiError ? err.message : "请求未完成，请检查网络后重试。"));
    } finally {
      if (!signal.aborted) {
        setSubmitting(false);
        setProof("");
        setProofGeneration(n => n + 1);
      }
    }
  };

  const restart = () => {
    setChallengeId(null);
    setCode("");
    setPassword("");
    setError(null);
    setProof("");
  };

  return <form data-slot="registration-form" onSubmit={event => void submit(event)} className="space-y-4">
    {error ? <div role="alert"><StateNotice kind="error" title="注册未完成" description={error} /></div> : null}
    {challengeId ? <>
      <p role="status" className="break-words text-[13px] leading-relaxed text-[var(--color-ink-secondary)]">
        如果此邮箱可以注册，你将收到验证码。请查收 {email.trim()} 的邮件。
      </p>
      <label className={labelClass}>
        <span>邮箱验证码</span>
        <input className={`${inputClass} tracking-widest tabular-nums`} type="text" inputMode="numeric" autoComplete="one-time-code"
          required pattern="[0-9]{6}" maxLength={6} value={code} onChange={event => setCode(event.target.value)} placeholder="6 位数字" />
      </label>
      <label className={labelClass}>
        <span>设置密码</span>
        <input className={inputClass} type="password" autoComplete="new-password" required maxLength={128}
          value={password} onChange={event => setPassword(event.target.value)} aria-describedby="registration-password-hint" />
      </label>
      <p id="registration-password-hint" className="text-[12px] leading-relaxed text-[var(--color-ink-muted)]">至少 15 个字符。验证码 15 分钟内有效，最多允许 5 次错误输入。</p>
      <p className="text-[12px] leading-relaxed text-[var(--color-ink-muted)]">未收到？请检查垃圾邮件，或两分钟后重新发送。重发需要再次完成安全验证。</p>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button variant="ghost" disabled={submitting} onClick={restart}>更换邮箱 / 重新发送</Button>
        <Button type="submit" variant="primary" disabled={submitting}>{submitting ? "创建中…" : "验证并创建账号"}</Button>
      </div>
    </> : <>
      <label className={labelClass}>
        <span>邮箱</span>
        <input className={inputClass} type="email" autoComplete="email" required maxLength={254} disabled={submitting}
          value={email} onChange={event => setEmail(event.target.value)} placeholder="name@example.com" />
      </label>
      <label className={labelClass}>
        <span>{publicRegistration ? "邀请码（选填）" : "邀请码"}</span>
        <input className={inputClass} type="text" autoComplete="off" required={!publicRegistration} maxLength={256} disabled={submitting}
          value={invite} onChange={event => setInvite(event.target.value)} />
      </label>
      <Turnstile key={proofGeneration} siteKey={siteKey} onProof={setProof} />
      <div className="flex items-center justify-end gap-2">
        <Button variant="ghost" disabled={submitting} onClick={onBack}>返回登录</Button>
        <Button type="submit" variant="primary" disabled={submitting || !proof}>{submitting ? "提交中…" : "发送验证码"}</Button>
      </div>
    </>}
  </form>;
}
