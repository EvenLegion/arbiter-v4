import type { Clock } from "../../clock.ts";
import type { Db } from "../../db/client.ts";
import { division } from "../../db/schema/index.ts";
import { capabilities, type Capabilities } from "./policy.ts";

export type Division = typeof division.$inferSelect;

export interface DivisionCache {
  load(): Promise<void>;
  list(): readonly Division[];
  find<T>(
    pick: (divisions: readonly Division[]) => T | undefined,
  ): Promise<T | undefined>;
  capabilities(roleIds: readonly string[]): Capabilities;
}

export const DIVISION_REFRESH_MS = 60 * 60 * 1000;
const MISS_RELOAD_MS = 60 * 1000;
const FAILED_RELOAD_MS = 500;

export function createDivisionCache(db: Db, clock: Clock): DivisionCache {
  let divisions: readonly Division[] = [];
  let triedAt = Number.NEGATIVE_INFINITY;
  let failed: { readonly at: number; readonly error: unknown } | undefined;
  let loading: Promise<void> | undefined;

  async function read(): Promise<void> {
    try {
      divisions = await db.select().from(division);
      failed = undefined;
    } catch (error) {
      triedAt = Number.NEGATIVE_INFINITY;
      failed = { at: clock.now().getTime(), error };
      throw error;
    }
  }

  function load(): Promise<void> {
    loading ??= read().finally(() => {
      loading = undefined;
    });
    return loading;
  }

  return {
    load,
    list: () => divisions,
    async find(pick) {
      const found = pick(divisions);
      if (found !== undefined) return found;
      if (loading !== undefined) {
        await loading;
        return pick(divisions);
      }
      const now = clock.now().getTime();
      if (failed !== undefined && now - failed.at < FAILED_RELOAD_MS) {
        throw failed.error;
      }
      if (now - triedAt < MISS_RELOAD_MS) return undefined;
      await load();
      triedAt = now;
      return pick(divisions);
    },
    capabilities: (roleIds) => capabilities(roleIds, divisions),
  };
}
