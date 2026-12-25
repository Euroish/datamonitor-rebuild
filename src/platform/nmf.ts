import { runAnalyticsPython } from "./analytics-python";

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
  const result = await runAnalyticsPython<{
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
  }>("nmf", { ...options, signal: undefined }, signal);
  return {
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
  };
}
