import type { Clock } from "../../clock.ts";
import type { Db } from "../../db/client.ts";
import { division } from "../../db/schema/index.ts";
import { capabilities, type Capabilities } from "./policy.ts";

export type Division = typeof division.$inferSelect;

export interface DivisionCache {
  load(): Promise<void>;
  list(): readonly Division[];
  byCode(code: string): Promise<Division | undefined>;
  capabilities(roleIds: readonly string[]): Capabilities;
}

export const DIVISION_REFRESH_MS = 60 * 60 * 1000;
const MISS_RELOAD_MS = 60 * 1000;

export function createDivisionCache(db: Db, clock: Clock): DivisionCache {
  let divisions: readonly Division[] = [];
  let loadedAt = Number.NEGATIVE_INFINITY;
  let loading: Promise<void> | undefined;

  async function read(): Promise<void> {
    divisions = await db.select().from(division);
    loadedAt = clock.now().getTime();
  }

  function load(): Promise<void> {
    loading ??= read().finally(() => {
      loading = undefined;
    });
    return loading;
  }

  const find = (code: string) => divisions.find((d) => d.code === code);

  return {
    load,
    list: () => divisions,
    async byCode(code) {
      const found = find(code);
      if (found !== undefined) return found;
      if (clock.now().getTime() - loadedAt < MISS_RELOAD_MS) return undefined;
      await load();
      return find(code);
    },
    capabilities: (roleIds) => capabilities(roleIds, divisions),
  };
}
