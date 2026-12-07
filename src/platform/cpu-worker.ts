import { createRequire } from "node:module";

const load = createRequire(__filename);
export async function run({ entry, data }: { entry: string; data: unknown }) {
  try {
    const { runCpuJob } = load(entry) as { runCpuJob: (input: unknown) => unknown };
    return { value: await runCpuJob(data) };
  } catch (error) {
    const failure = error as Error & { statusCode?: number };
    return { error: { message: failure.message, statusCode: failure.statusCode ?? 503 } };
  }
}
