import { spawn } from "node:child_process";
import { join } from "node:path";

export const NMF_METHOD_VERSION = "sklearn-1.7.2-nmf-tfidf-v2";
export async function runSparseNmf(options: {
  rows: ReadonlyArray<ReadonlyArray<[number, number]>>; vocabSize: number; effectiveK: number; seed: number; signal?: AbortSignal;
}): Promise<{ W: Float64Array; H: Float64Array; nIter: number; converged: boolean }> {
  options.signal?.throwIfAborted();
  const signal = AbortSignal.any([AbortSignal.timeout(120_000), ...(options.signal ? [options.signal] : [])]);
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.ANALYTICS_PYTHON ?? "python3", [join(__dirname, "nmf.py")], {
      env: { ...process.env, OPENBLAS_NUM_THREADS: "1", OMP_NUM_THREADS: "1", MKL_NUM_THREADS: "1" },
      signal, killSignal: "SIGKILL", stdio: ["pipe", "pipe", "pipe", "pipe"],
    });
    let output = "", errors = "";
    child.stdout!.setEncoding("utf8").on("data", chunk => {
      output += chunk;
      if (output.length > 16 * 1024 * 1024) child.kill("SIGKILL");
    });
    child.stderr!.setEncoding("utf8").on("data", chunk => { errors = (errors + chunk).slice(-4096); });
    child.on("error", reject);
    child.stdin!.on("error", reject);
    child.on("close", code => {
      if (code !== 0) { reject(new Error(`NMF solver failed (${code}): ${errors}`)); return; }
      try {
        const result = JSON.parse(output) as { W: number[]; H: number[]; nIter: number; converged: boolean };
        resolve({ ...result, W: Float64Array.from(result.W), H: Float64Array.from(result.H) });
      } catch (error) { reject(error); }
    });
    child.stdin!.end(JSON.stringify({ ...options, signal: undefined }));
  });
}
