import { CheckCircle2, Mail } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ApiError, apiRequest } from "@/api/client";
import type {
  RegistrationAccepted,
  RegistrationFinishRequest,
  RegistrationStartRequest,
} from "@/api/contracts";
import { Badge } from "@/ui/Badge";
import { Button } from "@/ui/Button";
import { StateNotice } from "@/ui/StateNotice";
import { Turnstile } from "./Turnstile";

const inputClass =
  "h-10 w-full rounded-[var(--radius-control)] bg-[var(--color-inset)] px-3 text-[14px] text-[var(--color-ink)] outline-none ring-1 ring-transparent focus:bg-[var(--color-surface)] focus:ring-[var(--color-border-strong)]";
const labelClass = "block space-y-1.5 text-[13px] font-medium text-[var(--color-ink-secondary)]";
const MIN_PASSWORD_LEN = 15;
const RESEND_COOLDOWN_SEC = 120;

export function RegistrationForm({
  siteKey,
  publicRegistration,
  initialEmail,
  onBack,
  onRegistered,
}: {
  siteKey: string;
  publicRegistration: boolean;
  initialEmail: string;
  onBack: () => void;
  onRegistered: (email: string) => void;
}) {
  const [email, setEmail] = useState(initialEmail);
  const [invite, setInvite] = useState("");
  const [proof, setProof] = useState("");
  const [verificationRequested, setVerificationRequested] = useState(false);
  const [proofGeneration, setProofGeneration] = useState(0);
  const [challengeId, setChallengeId] = useState<string | null>(null);
  const [cooldownSec, setCooldownSec] = useState(0);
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

  useEffect(() => {
    if (cooldownSec <= 0) return;
    const timer = window.setInterval(() => {
      setCooldownSec((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldownSec]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    if (!challengeId && !proof) {
      setVerificationRequested(true);
      return;
    }
    setVerificationRequested(false);
    const signal = controller.current!.signal;
    if (challengeId && password.length < MIN_PASSWORD_LEN) {
      setError(`密码至少需要 ${MIN_PASSWORD_LEN} 个字符（当前 ${password.length} 个）。`);
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      if (challengeId) {
        const body: RegistrationFinishRequest = { challengeId, code: code.trim(), password };
        await apiRequest("/auth/email/register/finish", { method: "POST", body, signal });
        onRegistered(email.trim());
      } else {
        const body: RegistrationStartRequest = {
          email: email.trim(),
          proof,
          ...(invite.trim() ? { invite: invite.trim() } : {}),
        };
        const response = await apiRequest<RegistrationAccepted>("/auth/email/register/start", {
          method: "POST",
          body,
          signal,
        });
        setChallengeId(response.data.challengeId);
        setCooldownSec(RESEND_COOLDOWN_SEC);
      }
    } catch (err) {
      if (signal.aborted) return;
      const details = err instanceof ApiError ? (err.details as { error?: { message?: string } }) : null;
      setError(
        details?.error?.message ??
          (err instanceof ApiError ? err.message : "请求未完成，请检查网络后重试。"),
      );
    } finally {
      if (!signal.aborted) {
        setSubmitting(false);
        setProof("");
        setProofGeneration((n) => n + 1);
      }
    }
  };

  const restart = () => {
    setChallengeId(null);
    setCooldownSec(0);
    setCode("");
    setPassword("");
    setError(null);
    setProof("");
  };

  const passwordReady = password.length >= MIN_PASSWORD_LEN;

  return (
    <form
      data-slot="registration-form"
      onSubmit={(event) => void submit(event)}
      className="space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Badge variant={publicRegistration ? "positive" : "accent"}>
          {publicRegistration ? "邮箱注册" : "邀请码注册"}
        </Badge>
        <span className="text-[11.5px] text-[var(--color-ink-muted)] tabular-nums">
          {challengeId ? "第 2 / 2 步 · 验证邮箱并设置密码" : "第 1 / 2 步 · 获取 6 位邮箱验证码"}
        </span>
      </div>

      {error ? (
        <div role="alert">
          <StateNotice kind="error" title="注册未完成" description={error} />
        </div>
      ) : null}

      {challengeId ? (
        <>
          <div
            role="status"
            className="flex items-start gap-2.5 rounded-[var(--radius-tile)] bg-[var(--color-inset)]/70 px-3.5 py-2.5 text-[12.5px] leading-relaxed text-[var(--color-ink-secondary)]"
          >
            <Mail className="mt-0.5 size-4 shrink-0 text-[var(--color-accent)]" />
            <span className="break-words">
              请求已受理，请检查收件箱与垃圾邮件：{" "}
              <strong className="text-[var(--color-ink)]">{email.trim()}</strong>。15 分钟内有效，最多允许 5 次错误尝试。
            </span>
          </div>

          <label className={labelClass}>
            <span>邮箱验证码</span>
            <input
              className={`${inputClass} tracking-widest tabular-nums`}
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              required
              pattern="[0-9]{6}"
              maxLength={6}
              value={code}
              onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
              placeholder="6 位数字"
            />
          </label>

          <label className={labelClass}>
            <div className="flex items-center justify-between">
              <span>设置密码</span>
              <span
                className={`inline-flex items-center gap-1 text-[11.5px] tabular-nums ${
                  passwordReady ? "text-[var(--color-positive)]" : "text-[var(--color-ink-muted)]"
                }`}
              >
                {passwordReady ? <CheckCircle2 className="size-3" /> : null}
                <span>
                  {password.length} / {MIN_PASSWORD_LEN} 字符
                </span>
              </span>
            </div>
            <input
              className={inputClass}
              type="password"
              autoComplete="new-password"
              required
              minLength={MIN_PASSWORD_LEN}
              maxLength={128}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              aria-describedby="registration-password-hint"
            />
          </label>
          <p
            id="registration-password-hint"
            className="text-[12px] leading-relaxed text-[var(--color-ink-muted)]"
          >
            至少 {MIN_PASSWORD_LEN} 个字符。未收到邮件请检查垃圾箱，重新发送需再次完成安全验证。
          </p>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <Button
              variant="ghost"
              size="sm"
              disabled={submitting || cooldownSec > 0}
              onClick={restart}
            >
              {cooldownSec > 0 ? `${cooldownSec}s 后可重发 / 换邮箱` : "更换邮箱 / 重新发送"}
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              disabled={submitting || code.length !== 6 || !passwordReady}
            >
              {submitting ? "创建中…" : "验证并创建账号"}
            </Button>
          </div>
        </>
      ) : (
        <>
          <label className={labelClass}>
            <span>邮箱</span>
            <input
              className={inputClass}
              type="email"
              autoComplete="email"
              required
              maxLength={254}
              disabled={submitting}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="name@example.com"
            />
          </label>
          <details open={publicRegistration ? undefined : true}>
            <summary>{publicRegistration ? "有邀请码？（选填）" : "邀请码注册"}</summary>
          <label className={labelClass}>
            <span>{publicRegistration ? "邀请码（选填）" : "邀请码（必填）"}</span>
            <input
              className={inputClass}
              type="text"
              autoComplete="off"
              required={!publicRegistration}
              maxLength={256}
              disabled={submitting}
              value={invite}
              onChange={(event) => setInvite(event.target.value)}
              placeholder={publicRegistration ? "如有邀请码可填写" : "请输入有效邀请码"}
            />
          </label>
          </details>
          <Turnstile
            key={proofGeneration}
            siteKey={siteKey}
            onProof={setProof}
            requested={verificationRequested}
          />
          <div className="flex items-center justify-end gap-2 pt-1">
            <Button variant="ghost" size="sm" disabled={submitting} onClick={onBack}>
              返回登录
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={submitting}>
              {submitting ? "提交中…" : "发送验证码"}
            </Button>
          </div>
        </>
      )}
    </form>
  );
}
