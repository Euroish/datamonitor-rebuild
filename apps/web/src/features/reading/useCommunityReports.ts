import type { CommunityClock } from "@contracts/community";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import type { SetURLSearchParams } from "react-router";
import { apiRequest } from "@/api/client";
import type { Range, Report } from "./community";

const apiPath = (name: string) => `/intelligence/communities/${encodeURIComponent(name)}`;

function communityReportQuery(
  authGeneration: number,
  name: string,
  range: Range,
  timeBasis: CommunityClock,
  excludeRootIds: string,
  job?: string | null,
) {
  return {
    queryKey: ["community", authGeneration, name, range, timeBasis, excludeRootIds, job ?? null],
    retry: false,
    staleTime: 60_000,
    queryFn: async ({ signal }: { signal: AbortSignal }) =>
      (
        await apiRequest<Report>(apiPath(name), {
          authGeneration,
          query: { ...range, timeBasis, ...(excludeRootIds ? { excludeRootIds } : {}) },
          signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
        })
      ).data,
  };
}

export function useCommunityReports({
  authGeneration,
  name,
  peers,
  range,
  timeBasis,
  excludeCsv,
  jobVersion,
  rolling,
  params,
  setParams,
}: {
  authGeneration: number;
  name: string;
  peers: readonly string[];
  range: Range;
  timeBasis: CommunityClock;
  excludeCsv: string;
  jobVersion?: string | null;
  rolling: boolean;
  params: URLSearchParams;
  setParams: SetURLSearchParams;
}) {
  const [incoming, notify] = useState(false);
  const client = useQueryClient();

  const reports = useQueries({
    queries: [name, ...peers].map((sub) =>
      communityReportQuery(
        authGeneration,
        sub,
        range,
        timeBasis,
        sub === name ? excludeCsv : "",
        sub === name ? jobVersion : null,
      ),
    ),
  });

  useEffect(() => {
    if (!rolling && !incoming) return;
    let stopped = false;
    const tick = async () => {
      if (stopped || document.hidden) return;
      const toNow = new Date().toISOString();
      const fromNow = new Date(
        Date.parse(toNow) - (Date.parse(range.to) - Date.parse(range.from)),
      ).toISOString();
      try {
        const fresh = await client.fetchQuery(
          communityReportQuery(
            authGeneration,
            name,
            { from: fromNow, to: toNow },
            timeBasis,
            excludeCsv,
          ),
        );
        if (stopped) return;
        const curr = client.getQueryData<Report>([
          "community",
          authGeneration,
          name,
          range,
          timeBasis,
          excludeCsv,
          null,
        ]);
        if (curr && fresh.version === curr.version) return;
        if (!rolling) {
          notify(true);
          return;
        }
        const next = new URLSearchParams(params);
        next.set("at", String(Date.parse(toNow)));
        setParams(next, { replace: true, preventScrollReset: true });
      } catch {
        // Ignore transient poll errors
      }
    };
    const timer = window.setInterval(tick, 90_000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [rolling, incoming, client, authGeneration, name, params, range, setParams, timeBasis, excludeCsv]);

  return { reports, incoming, notify };
}
