import {
  runSentimentAnalysisTask,
  runTopicDiscoveryTask,
  type L3SourceDocument,
} from "./algorithms";

type L3WorkerJob = {
  taskType: "sentiment" | "topic_modeling";
  docs: L3SourceDocument[];
  lang: "zh" | "en";
  numTopics: number;
  maxVocab: number;
};

export async function runCpuJob(job: L3WorkerJob) {
  if (job.taskType === "sentiment") {
    return runSentimentAnalysisTask(job.docs, { lang: job.lang });
  }
  return runTopicDiscoveryTask(job.docs, {
    lang: job.lang,
    numTopics: job.numTopics,
    maxVocab: job.maxVocab,
  });
}
