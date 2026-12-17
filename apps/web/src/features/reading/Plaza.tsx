import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { apiRequest } from "@/api/client";
import type { ContentListResponse } from "@/api/contracts";
import { useAuthSession } from "@/app/AuthSessionProvider";
import type { Published } from "./community";

export function Plaza({ first }: { first?: string }) {
  const { authGeneration, isAuthenticated } = useAuthSession();
  const q = useQuery({
    queryKey: ["community-plaza", authGeneration, first],
    enabled: !!first,
    retry: false,
    queryFn: async ({ signal }) => {
      if (!isAuthenticated) {
        const { data } = await apiRequest<Published>(
          "/intelligence/communities/" +
            encodeURIComponent(first!) +
            "?window=90d",
          { authGeneration, signal },
        );
        return data.evidence
          .slice(0, 5)
          .map((i) => ({ ...i, to: null, subreddit: first! }));
      }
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
                url: null,
                to: "/read?item=" + i.id,
                subreddit: i.platformDetails.community.replace(/^r\//i, ""),
                eventAt: i.publishedAt,
              },
            ]
          : [],
      );
    },
  });
  if (!q.data?.length) return null;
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
          {i.to ? (
            <Link className="hover:underline" to={i.to}>
              {i.title ?? "打开原帖"}
            </Link>
          ) : i.url ? (
            <a
              href={i.url}
              className="hover:underline"
              target="_blank"
              rel="noreferrer"
            >
              {i.title ?? "打开原帖"}
            </a>
          ) : (
            i.title
          )}
        </article>
      ))}
    </section>
  );
}
