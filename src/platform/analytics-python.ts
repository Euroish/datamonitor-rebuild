import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const DEFAULT_ANALYTICS_PYTHON =
  ["/opt/analytics/bin/python3", "/tmp/siftline-analytics/bin/python3"].find((candidate) => existsSync(candidate)) ??
  "python3";

export function runAnalyticsPython<T>(script: "nmf" | "semantic", input: unknown, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.ANALYTICS_PYTHON ?? DEFAULT_ANALYTICS_PYTHON, [join(__dirname, script + ".py")], {
      env: {
        ...process.env, ANALYTICS_OWNER_PID: String(process.pid), PYTHONDONTWRITEBYTECODE: "1",
        TOKENIZERS_PARALLELISM: "false", OPENBLAS_NUM_THREADS: "1", OMP_NUM_THREADS: "1", MKL_NUM_THREADS: "1",
      },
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
        reject(new Error(`${script} solver failed (${code}): ${errors}`));
        return;
      }
      try {
        resolve(JSON.parse(output) as T);
      } catch (error) {
        reject(error);
      }
    });
    child.stdin!.end(JSON.stringify(input));
  });
}
