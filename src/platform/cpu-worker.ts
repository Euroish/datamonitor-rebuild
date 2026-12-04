import { createRequire } from "node:module";
import { parentPort } from "node:worker_threads";

const port = parentPort!;
const load = createRequire(__filename);
async function run({ entry, data }: { entry: string; data: unknown }) {
  try {
    const { runCpuJob } = load(entry) as { runCpuJob: (input: unknown) => unknown };
    port.postMessage({ value: await runCpuJob(data) });
  } catch (error) {
    const failure = error as Error & { statusCode?: number };
    port.postMessage({ error: { message: failure.message, statusCode: failure.statusCode ?? 503 } });
  }
}
port.on("message", (job: Parameters<typeof run>[0]) => { void run(job); });
