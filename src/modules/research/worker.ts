import { parentPort, workerData } from "node:worker_threads";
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

async function run(job: L3WorkerJob) {
  if (job.taskType === "sentiment") {
    return runSentimentAnalysisTask(job.docs, { lang: job.lang });
  }
  return runTopicDiscoveryTask(job.docs, {
    lang: job.lang,
    numTopics: job.numTopics,
    maxVocab: job.maxVocab,
  });
}

const port = parentPort;
if (port) {
  void run(workerData as L3WorkerJob).then(
    (result) => port.postMessage(result),
    (error: unknown) => {
      throw error;
    },
  );
}
