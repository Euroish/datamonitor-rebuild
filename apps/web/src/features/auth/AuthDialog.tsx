import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { ApiError, apiRequest } from "@/api/client";
import type { LoginChallengeResponse } from "@/api/contracts";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { Button } from "@/ui/Button";
import { EditorialDialog } from "@/ui/Dialog";
import { StateNotice } from "@/ui/StateNotice";
import { RegistrationForm } from "./RegistrationForm";

/**
 * In-place on-demand sign-in + MFA (`202`) challenge modal.
 * Preserves current reading/monitor route & scroll position; never blocks public reading.
 */
export function AuthDialog() {
  const { session, authPrompt, closeAuthPrompt, refreshAfterLogin } = useAuthSession();
  const [registering, setRegistering] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [mfaChallenge, setMfaChallenge] = useState<string | null>(null);
  const [mfaCode, setMfaCode] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const resetForm = () => {
    setRegistering(false);
    setPassword("");
    setMfaChallenge(null);
    setMfaCode("");
    setErrorText(null);
  };

  const handleClose = (open: boolean) => {
    if (!open) {
      resetForm();
      closeAuthPrompt();
    }
  };

  const handleLogin = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setErrorText(null);
    const fields = new FormData(e.currentTarget as HTMLFormElement);
    try {
      const res = await apiRequest<LoginChallengeResponse>("/auth/login", {
        method: "POST",
        body: { email: String(fields.get("email")).trim(), password: fields.get("password"), remember: true },
      });
      if (res.status === 202 && res.data.challenge) {
        setMfaChallenge(res.data.challenge);
        toast.info("需要完成二次验证（MFA）");
        return;
      }
      await refreshAfterLogin();
      resetForm();
      toast.success("已登录当前会话");
    } catch (err) {
      setErrorText(err instanceof ApiError ? err.status === 401 ? "邮箱或密码有误，请重新输入或找回密码。" : err.status === 429 ? `尝试次数过多，请${err.retryAfterMs ? Math.ceil(err.retryAfterMs / 1000) + " 秒" : "稍"}后再试。` : err.message : "登录请求未完成，请检查网络后重试。");
    } finally {
      setSubmitting(false);
    }
  };

  const handleMfa = async (e: FormEvent) => {
    e.preventDefault();
    if (!mfaChallenge) return;
    setSubmitting(true);
    setErrorText(null);
    try {
      await apiRequest("/auth/mfa/complete", {
        method: "POST",
        body: { challenge: mfaChallenge, code: mfaCode.trim() },
      });
      await refreshAfterLogin();
      resetForm();
      toast.success("二次验证通过，已登录");
    } catch (err) {
      setErrorText(err instanceof ApiError ? err.message : "验证码无效或已过期");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <EditorialDialog
      open={authPrompt.open}
      onOpenChange={handleClose}
      title={registering ? "创建 Openfield 账号" : mfaChallenge ? "输入二次验证码" : "登录 Openfield"}
      description={
        registering ? "验证邮箱后创建账号，完成后请另行登录。" : authPrompt.reason ??
        "公开浏览无需登录；登录后可同步个人收藏、自定义 RSS 订阅与长期监测。"
      }
    >
      {errorText ? (
        <div className="mb-4">
          <StateNotice kind="error" title="无法完成验证" description={errorText} />
        </div>
      ) : null}

      {registering && session?.turnstileSiteKey ? (
        authPrompt.open ? <RegistrationForm
          siteKey={session.turnstileSiteKey}
          publicRegistration={session.publicRegistration}
          initialEmail={email}
          onBack={resetForm}
          onRegistered={(registeredEmail) => {
            resetForm();
            setEmail(registeredEmail);
            toast.success("账号已创建，请使用新密码登录");
          }}
        /> : null
      ) : mfaChallenge ? (
        <form onSubmit={(e) => void handleMfa(e)} className="space-y-4">
          <label className="block space-y-1.5">
            <span className="text-[12.5px] font-medium text-[var(--color-ink-secondary)]">
              6 位动态验证码或恢复码
            </span>
            <input
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              required
              value={mfaCode}
              onChange={(e) => setMfaCode(e.target.value)}
              placeholder="000000"
              className="h-10 w-full rounded-[var(--radius-control)] bg-[var(--color-inset)] px-3 text-[14px] tracking-widest text-[var(--color-ink)] tabular-nums outline-none ring-1 ring-transparent focus:bg-[var(--color-surface)] focus:ring-[var(--color-border-strong)]"
            />
          </label>

          <div className="flex items-center justify-end gap-2 pt-1">
            <Button variant="ghost" size="sm" onClick={() => setMfaChallenge(null)}>
              返回上一步
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={submitting}>
              {submitting ? "验证中…" : "确认登录"}
            </Button>
          </div>
        </form>
      ) : (
        <form onSubmit={(e) => void handleLogin(e)} className="space-y-3.5">
          <label className="block space-y-1.5">
            <span className="text-[12.5px] font-medium text-[var(--color-ink-secondary)]">
              邮箱
            </span>
            <input
              type="email"
              name="email"
              autoComplete="username"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@example.com"
              className="h-9.5 w-full rounded-[var(--radius-control)] bg-[var(--color-inset)] px-3 text-[13.5px] text-[var(--color-ink)] outline-none ring-1 ring-transparent focus:bg-[var(--color-surface)] focus:ring-[var(--color-border-strong)]"
            />
          </label>

          <label className="block space-y-1.5">
            <span className="text-[12.5px] font-medium text-[var(--color-ink-secondary)]">
              密码
            </span>
            <input
              type="password"
              name="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="h-9.5 w-full rounded-[var(--radius-control)] bg-[var(--color-inset)] px-3 text-[13.5px] text-[var(--color-ink)] outline-none ring-1 ring-transparent focus:bg-[var(--color-surface)] focus:ring-[var(--color-border-strong)]"
            />
          </label>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
            <div>
              {session?.turnstileSiteKey && <a className="mr-2 text-xs underline" href="/account/reset">找回密码</a>}
              {session?.turnstileSiteKey ? (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={submitting}
                  onClick={() => {
                    resetForm();
                    setRegistering(true);
                  }}
                >
                  {session.publicRegistration ? "没有账号？免费注册" : "使用邀请码注册"}
                </Button>
              ) : <span className="text-[12px] text-[var(--color-ink-muted)]">注册暂未开放</span>}
            </div>
            <div className="flex items-center gap-2">
              <Button variant="ghost" size="sm" onClick={() => handleClose(false)}>
                暂不登录
              </Button>
              <Button type="submit" variant="primary" size="sm" disabled={submitting}>
                {submitting ? "登录中…" : "登录"}
              </Button>
            </div>
          </div>
        </form>
      )}
    </EditorialDialog>
  );
}
