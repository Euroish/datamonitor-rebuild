import { useQuery } from "@tanstack/react-query";
import { apiRequest, ApiError } from "@/api/client";
import { useAuthSession } from "@/app/AuthSessionProvider";

type Listing = {
  fetchedAt: string;
  items: { title: string; url: string; publishedAt: string }[];
};

// Keep the live listing separate from the frozen report and its denominators.
export function RedditLatest({ name }: { name: string }) {
  const { authGeneration } = useAuthSession();
  const listing = useQuery({
    queryKey: ["public-reddit", name, authGeneration],
    queryFn: async ({ signal }) =>
      (await apiRequest<Listing>("/public/reddit/" + encodeURIComponent(name) + "/latest", {
        authGeneration, signal,
      })).data,
    staleTime: 60_000,
    refetchInterval: 5 * 60_000,
    retry: false,
  });
  const posts = listing.data?.items ?? [];
  const renderPost = (post: Listing["items"][number]) => (
    <li key={post.url} className="py-2">
      <time className="mr-2 text-xs text-[var(--color-ink-muted)]" dateTime={post.publishedAt}>
        {new Date(post.publishedAt).toLocaleDateString()}
      </time>
      <a className="hover:underline" href={post.url} target="_blank" rel="noreferrer">
        {post.title}
      </a>
    </li>
  );
  return (
    <section className="border-y border-[var(--color-border-subtle)] py-3 text-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-semibold">Reddit 最新公开帖</h2>
        <a className="underline" href={"https://www.reddit.com/r/" + encodeURIComponent(name) + "/new/"} target="_blank" rel="noreferrer">
          到 Reddit 看最新
        </a>
      </div>
      <p role="status" className="my-1 text-xs text-[var(--color-ink-muted)]">
        {listing.isPending ? "正在读取公开列表…" : listing.isError
          ? listing.error instanceof ApiError && listing.error.status === 429
            ? "渠道繁忙，稍后自动更新"
            : "公开列表暂不可用，稍后自动更新"
          : posts.length ? "浏览时每 5 分钟更新 · 与统计窗口分开" : "本轮公开列表为空"}
        {listing.data && " · 最近读取 " + new Date(listing.data.fetchedAt).toLocaleString()}
      </p>
      <ul>{posts.slice(0, 3).map(renderPost)}</ul>
      {posts.length > 3 && (
        <details>
          <summary className="cursor-pointer py-1">另有 {posts.length - 3} 帖</summary>
          <ul>{posts.slice(3).map(renderPost)}</ul>
        </details>
      )}
    </section>
  );
}
