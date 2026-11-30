import { parentPort, workerData } from "node:worker_threads";
import { computeStoryInsights } from "./story-insights";

export type StoryInsightsJob = {
  window: Parameters<typeof computeStoryInsights>[0];
  query: Parameters<typeof computeStoryInsights>[1];
  now: number;
};

const port = parentPort;
if (port) {
  const job = workerData as StoryInsightsJob;
  port.postMessage(computeStoryInsights(job.window, job.query, job.now));
}
