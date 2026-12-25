import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const DEFAULT_ANALYTICS_PYTHON =
  ["/opt/analytics/bin/python3", "/tmp/siftline-analytics/bin/python3"].find((candidate) => existsSync(candidate)) ??
  "python3";

export const NMF_METHOD_VERSION = "sklearn-1.7.2-nmf-tfidf-v3";

export interface SparseNmfCandidateScore {
  k: number;
  coherenceNpmi: number;
  redundancy: number;
  score: number;
}

export interface SparseNmfResult {
  selectedK: number;
  bestK: Int32Array;
  shareScore: Float64Array;
  margin: Float64Array;
  normW: Float64Array;
  H: Float64Array;
  nIter: number;
  converged: boolean;
  coherenceNpmi: number;
  candidateScores?: SparseNmfCandidateScore[];
}

export async function runSparseNmf(options: {
  rows: ReadonlyArray<ReadonlyArray<[number, number]>>;
  vocabSize: number;
  effectiveK: number;
  candidateKs?: readonly number[];
  seed: number;
  signal?: AbortSignal;
}): Promise<SparseNmfResult> {
  options.signal?.throwIfAborted();
  const signal = AbortSignal.any([AbortSignal.timeout(120_000), ...(options.signal ? [options.signal] : [])]);
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.ANALYTICS_PYTHON ?? DEFAULT_ANALYTICS_PYTHON, [join(__dirname, "nmf.py")], {
      env: { ...process.env, OPENBLAS_NUM_THREADS: "1", OMP_NUM_THREADS: "1", MKL_NUM_THREADS: "1" },
      signal,
      killSignal: "SIGKILL",
      stdio: ["pipe", "pipe", "pipe", "pipe"],
    });
    let output = "";
    let errors = "";
    child.stdout!.setEncoding("utf8").on("data", (chunk) => {
      output += chunk;
      if (output.length > 32 * 1024 * 1024) child.kill("SIGKILL");
    });
    child.stderr!.setEncoding("utf8").on("data", (chunk) => {
      errors = (errors + chunk).slice(-4096);
    });
    child.on("error", reject);
    child.stdin!.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(`NMF solver failed (${code}): ${errors}`));
        return;
      }
      try {
        const result = JSON.parse(output) as {
          selectedK: number;
          bestK: number[];
          shareScore: number[];
          margin: number[];
          normW: number[];
          H: number[];
          nIter: number;
          converged: boolean;
          coherenceNpmi: number;
          candidateScores?: SparseNmfCandidateScore[];
        };
        resolve({
          selectedK: result.selectedK,
          bestK: Int32Array.from(result.bestK),
          shareScore: Float64Array.from(result.shareScore),
          margin: Float64Array.from(result.margin),
          normW: Float64Array.from(result.normW),
          H: Float64Array.from(result.H),
          nIter: result.nIter,
          converged: result.converged,
          coherenceNpmi: result.coherenceNpmi,
          ...(result.candidateScores ? { candidateScores: result.candidateScores } : {}),
        });
      } catch (error) {
        reject(error);
      }
    });
    child.stdin!.end(JSON.stringify({ ...options, signal: undefined }));
  });
}
