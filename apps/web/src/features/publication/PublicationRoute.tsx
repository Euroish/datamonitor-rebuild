import { useEffect, useLayoutEffect, useState, type FormEvent } from "react";
import { useLocation, useParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { marked } from "marked";
import DOMPurify from "dompurify";
import type { DocSummary, DocDetail } from "@contracts/product-docs";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { apiRequest, ApiError } from "@/api/client";
import { AuthDialog } from "@/features/auth/AuthDialog";
import { Turnstile } from "@/features/auth/Turnstile";
import { PublicHeader, PublicFooter } from "./PublicChrome";
import { Button } from "../../ui/Button";
import "./site.css";
import "./publication.css";
import { Operations } from "./Operations";

function Documents() {
  const { slug } = useParams();
  const { authGeneration, openAuthPrompt } = useAuthSession();
  const query = useQuery({
    queryKey: ["documents", slug ?? null, authGeneration],
    retry: false,
    queryFn: async ({ signal }) =>
      slug
        ? (
            await apiRequest<{ doc: DocDetail }>(
              `/docs/${encodeURIComponent(slug)}`,
              { signal, authGeneration },
            )
          ).data
        : (
            await apiRequest<{ docs: DocSummary[] }>("/docs", {
              signal,
              authGeneration,
            })
          ).data,
  });
  const data = query.data;
  const doc = data && "doc" in data ? data.doc : null;
  useEffect(() => {
    document.title = `${doc?.title ?? "产品文档"} · Openfield`;
  }, [doc?.title]);
  return (
    <>
      <p className="folio">资料库 / 文档</p>
      <h1>{doc?.title ?? "产品文档"}</h1>
      {query.isPending ? (
        <p role="status">正在读取文档…</p>
      ) : query.isError ? (
        <p role="alert">
          {query.error instanceof ApiError && query.error.status === 401 ? (
            <Button variant="primary" onClick={() => openAuthPrompt()}>登录查看文档</Button>
          ) : (
            "当前无法读取这份文档。"
          )}
          　<a href="/docs">返回目录</a>
        </p>
      ) : doc ? (
        <>
          <p>{doc.summary}</p>
          <small>更新于 {doc.updatedAt.slice(0, 10)}</small>
          {doc.kind === "markdown" ? (
            <article
              dangerouslySetInnerHTML={{
                __html: DOMPurify.sanitize(
                  marked.parse(doc.bodyMd, { async: false }),
                  {
                    ALLOWED_TAGS: [
                      "p",
                      "h1",
                      "h2",
                      "h3",
                      "h4",
                      "strong",
                      "em",
                      "blockquote",
                      "a",
                      "code",
                      "pre",
                      "ul",
                      "ol",
                      "li",
                      "br",
                      "table",
                      "tr",
                      "td",
                      "th",
                      "thead",
                      "tbody",
                      "hr",
                    ],
                    ALLOWED_ATTR: ["href", "title"],
                  },
                ),
              }}
            />
          ) : doc.kind === "file" ? (
            <p>
              <a href={`/api/v1/docs/${encodeURIComponent(doc.slug)}/file`}>
                打开 PDF：{doc.fileName}
              </a>
            </p>
          ) : doc.externalUrl && /^https?:\/\//i.test(doc.externalUrl) ? (
            <p>
              <a href={doc.externalUrl}>阅读来源文档 ↗</a>
            </p>
          ) : null}
          <a href="/docs">← 返回目录</a>
        </>
      ) : data && "docs" in data ? (
        <>
          {!data.docs.length && (
            <p>目前没有可浏览的产品文档。可以先读研究指南。</p>
          )}
          {data.docs.map((d) => (
            <a
              className="docrow"
              key={d.id}
              href={"/docs/" + encodeURIComponent(d.slug)}
            >
              <b>{d.title}</b>
              <span>{d.summary}</span>
            </a>
          ))}
        </>
      ) : null}
    </>
  );
}
function EmailFlow({ mode }: { mode: "confirm" | "reset" | "verify" }) {
  const { session, status, isAuthenticated, openAuthPrompt } = useAuthSession();
  const [mailLink] = useState(
    () => new URLSearchParams(location.hash.slice(1)),
  );
  useLayoutEffect(() => {
    if (location.hash)
      history.replaceState(
        history.state,
        "",
        location.pathname + location.search,
      );
  }, []);
  const purpose = mode === "confirm" ? mailLink.get("purpose") : mode;
  const token = mailLink.get("token");
  const [proof, setProof] = useState(""),
    [attempt, setAttempt] = useState(0),
    [email, setEmail] = useState(""),
    [password, setPassword] = useState(""),
    [busy, setBusy] = useState(false),
    [done, setDone] = useState(false),
    [error, setError] = useState("");
  const valid =
    mode !== "confirm" ||
    ((purpose === "reset" || purpose === "verify") &&
      /^[A-Za-z0-9_-]{43}$/.test(token ?? ""));
  const title = purpose === "verify" ? "验证邮箱" : "重设密码";
  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await apiRequest(
        `/auth/email/${purpose}/${mode === "confirm" ? "finish" : "start"}`,
        {
          method: "POST",
          body:
            mode === "confirm"
              ? { token, ...(purpose === "reset" ? { password } : {}) }
              : {
                  proof,
                  ...(purpose === "reset" ? { email: email.trim() } : {}),
                },
        },
      );
      setDone(true);
      mailLink.delete("token");
      setPassword("");
    } catch (e) {
      setError(
        e instanceof ApiError && e.status === 429
          ? "请求过于频繁，请稍后再试。"
          : mode === "confirm"
            ? "链接已过期或请求未完成。请重新申请邮件。"
            : "请求未完成，请重新验证后再试。",
      );
    } finally {
      setBusy(false);
      setProof("");
      setAttempt((n) => n + 1);
    }
  }
  return (
    <>
      <p className="folio">账户 / 邮箱</p>
      <h1>{title}</h1>
      {done ? (
        <div role="status">
          <p>
            {mode === "confirm"
              ? "操作已完成，可以继续登录。"
              : "请求已受理。请检查收件箱与垃圾邮件。"}
          </p>
          <a href="/account">返回账户</a>
        </div>
      ) : !valid ? (
        <p>
          邮件链接不完整或已使用。请从邮箱打开完整链接，或
          <a href="/account">返回账户</a>重新申请。
        </p>
      ) : status === "loading" ? (
        <p>正在读取账户设置…</p>
      ) : !session?.turnstileSiteKey ? (
        <p>
          当前未开放邮箱服务。<a href="/account">返回账户</a>
        </p>
      ) : mode === "verify" && !isAuthenticated ? (
        <Button variant="primary" onClick={() => openAuthPrompt()}>登录后验证邮箱</Button>
      ) : (
        <form onSubmit={submit}>
          {mode === "reset" && (
            <label>
              账户邮箱
              <input
                required
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </label>
          )}
          {mode === "confirm" && purpose === "reset" && (
            <label>
              新密码（至少 15 个字符）
              <input
                required
                minLength={15}
                maxLength={128}
                autoComplete="new-password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>
          )}
          {mode !== "confirm" && (
            <Turnstile
              key={attempt}
              siteKey={session.turnstileSiteKey}
              action={mode}
              onProof={setProof}
            />
          )}
          <Button type="submit" variant="primary" disabled={busy || (mode !== "confirm" && !proof)}>
            {busy
              ? "正在提交…"
              : mode === "confirm"
                ? `确认${title}`
                : "发送邮件"}
          </Button>
          {error && (
            <p role="alert">
              {error} <a href="/account">返回账户</a>
            </p>
          )}
        </form>
      )}
    </>
  );
}
function Account() {
  const { session, status, user, openAuthPrompt, signOut } = useAuthSession();
  return (
    <>
      <p className="folio">个人账户</p>
      <h1>{user ? "你的 Openfield" : "登录 Openfield"}</h1>
      {status === "loading" ? (
        <p>正在读取会话…</p>
      ) : user ? (
        <>
          <p>{user.email} · {user.role === "owner" ? "所有者" : user.role === "admin" ? "管理员" : "成员"}</p>
          <Operations key={user.userId} staff={user.role !== "viewer"} />
          <a href="/read">继续阅读 →</a>　
          <Button variant="primary" onClick={() => void signOut()}>退出登录</Button>
          {session?.turnstileSiteKey && (
            <p>
              <a href="/account/verify">验证账户邮箱</a>
            </p>
          )}
        </>
      ) : (
        <>
          <p>登录后可以保存文章，继续自己的研究。</p>
          <Button variant="primary" onClick={() => openAuthPrompt()}>
            {session?.turnstileSiteKey
              ? session.publicRegistration
                ? "登录 / 邮箱注册"
                : "登录 / 邀请码注册"
              : "已有账号登录"}
          </Button>
          {session?.turnstileSiteKey && (
            <p>
              <a href="/account/reset">找回密码</a>
            </p>
          )}
        </>
      )}
    </>
  );
}
export function Component() {
  const { pathname } = useLocation();
  const mode = pathname.split("/")[2];
  useEffect(() => {
    if (!pathname.startsWith("/docs"))
      document.title = `${mode === "reset" ? "重设密码" : mode === "confirm" ? "确认邮箱链接" : "账户"} · Openfield`;
  }, [pathname, mode]);
  return (
    <div className="publication">
      <PublicHeader />
      <main>
        {pathname.startsWith("/docs") ? (
          <Documents />
        ) : mode === "confirm" || mode === "verify" || mode === "reset" ? (
          <EmailFlow key={pathname} mode={mode} />
        ) : (
          <Account />
        )}
      </main>
      <PublicFooter />
      <AuthDialog />
    </div>
  );
}
