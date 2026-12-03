import { computeStoryInsights } from "./story-insights";

export type StoryInsightsJob = {
  window: Parameters<typeof computeStoryInsights>[0];
  query: Parameters<typeof computeStoryInsights>[1];
  now: number;
};

export function runCpuJob(job: StoryInsightsJob) {
  return computeStoryInsights(job.window, job.query, job.now);
}
