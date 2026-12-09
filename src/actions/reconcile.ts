import { DiscordError } from "../discord/port.ts";

export const SETTLE_ROUNDS = 3;

export async function settle<K>(
  pending: readonly K[],
  round: (pending: readonly K[], n: number) => Promise<readonly K[]>,
  gaveUp: (left: readonly K[]) => string,
): Promise<void> {
  let left = pending;
  for (let n = 0; n < SETTLE_ROUNDS; n += 1) {
    if (left.length === 0) return;
    left = await round(left, n);
  }
  if (left.length === 0) return;
  throw new DiscordError("unavailable", gaveUp(left));
}
