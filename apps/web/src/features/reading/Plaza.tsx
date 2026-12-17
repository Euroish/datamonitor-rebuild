import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { apiRequest } from "@/api/client";
import type { ContentListResponse } from "@/api/contracts";
import { useAuthSession } from "@/app/AuthSessionProvider";
import { ReadingLink } from "./ReadingLink";

export function Plaza() {
  const { authGeneration, isAuthenticated } = useAuthSession();
  const q = useQuery({
    queryKey: ["community-plaza", authGeneration],
    retry: false,
    queryFn: async ({ signal }) => {
      const { data } = await apiRequest<ContentListResponse>("/content", {
        authGeneration,
        signal,
        query: {
          platform: "reddit",
          kind: "post",
          availableOnly: true,
          limit: 5,
        },
      });
      return data.items.flatMap((i) =>
        i.platformDetails.platform === "reddit"
          ? [
              {
                id: i.id,
                title: i.title,
                to: "/read?item=" + i.id,
                subreddit: i.platformDetails.community.replace(/^r\//i, ""),
                eventAt: i.publishedAt,
              },
            ]
          : [],
      );
    },
  });
  if (q.isPending) return <p role="status">正在读取讨论…</p>;
  if (q.isError) return <button className="underline" onClick={() => void q.refetch()}>讨论读取失败 · 重试</button>;
  if (!q.data.length) return null;
  return (
    <section className="space-y-2 border-y border-[var(--color-border-subtle)] py-4">
      <h2 className="font-semibold">
        {isAuthenticated ? "最新讨论" : "公开讨论"}
      </h2>
      {q.data.map((i) => (
        <article key={i.id} className="py-1">
          <p className="text-xs text-[var(--color-ink-muted)]">
            <Link
              className="hover:underline"
              to={"/communities/" + encodeURIComponent(i.subreddit)}
            >
              r/{i.subreddit}
            </Link>{" "}
            · {i.eventAt?.slice(0, 10) ?? "发布日期缺失"}
          </p>
          <ReadingLink className="hover:underline" to={i.to}>
            {i.title ?? "打开原帖"}
          </ReadingLink>
        </article>
      ))}
    </section>
  );
}
