import type { z } from "zod";
import { UserError } from "../actions/errors.ts";
import { customId, type RouteId } from "./custom-id.ts";
import { STALE_CONTROL } from "./replies.ts";

type Arg = string | number;

export interface Control<Args extends readonly Arg[]> {
  readonly route: RouteId;
  readonly args: z.ZodType<Args>;
  readonly id: (...args: Args) => string;
  readonly read: (args: readonly string[]) => Args;
}

export function control<Args extends readonly Arg[]>(
  route: RouteId,
  args: z.ZodType<Args>,
): Control<Args> {
  return {
    route,
    args,
    id: (...values) => customId(route, ...values),
    read(values) {
      const parsed = args.safeParse(values);
      if (!parsed.success) throw new UserError(...STALE_CONTROL);
      return parsed.data;
    },
  };
}
