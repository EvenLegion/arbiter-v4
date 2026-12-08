import { classify } from "./errors.ts";

export async function retryTransient<T>(
  run: () => Promise<T>,
  delaysMs: readonly number[],
  wait: (ms: number) => Promise<void>,
  alsoRetry: (error: unknown) => boolean = () => false,
): Promise<T> {
  for (const delayMs of delaysMs) {
    try {
      return await run();
    } catch (error) {
      if (classify(error).kind !== "transient" && !alsoRetry(error)) {
        throw error;
      }
      await wait(delayMs);
    }
  }
  return run();
}
