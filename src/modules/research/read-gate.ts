import { AppError } from "../../shared/errors";

let active = 0;
const waiting: Array<() => void> = [];

// Bound heavy SQL independently of CPU workers, including admission wait in the deadline.
export async function withResearchRead<T>(action: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
  const deadline = AbortSignal.timeout(22_000);
  const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const cancelled = () => new AppError(combined.reason === deadline.reason ? 503 : 499, "Research read cancelled or timed out");
  if (combined.aborted) throw cancelled();
  if (active >= 3) {
    if (waiting.length >= 3) throw new AppError(503, "Research reads are busy");
    await new Promise<void>((resolve, reject) => {
      const admit = () => { combined.removeEventListener("abort", abort); resolve(); };
      const abort = () => { waiting.splice(waiting.indexOf(admit), 1); reject(cancelled()); };
      waiting.push(admit);
      combined.addEventListener("abort", abort, { once: true });
    });
  } else active++;
  try {
    if (combined.aborted) throw cancelled();
    return await action(combined);
  } catch (error) {
    if (combined.aborted) throw cancelled();
    throw error;
  } finally {
    const next = waiting.shift();
    if (next) next(); else active--;
  }
}
