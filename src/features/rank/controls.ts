import { z } from "zod";
import { control } from "../../discord/control.ts";
import { ladderPage } from "./policy.ts";

export const ladderPageArgs = z
  .array(z.string())
  .transform(([raw]): [number] => [ladderPage(Number(raw ?? 1))]);

export const RANK_CONTROLS = {
  browse: control("rank:browse", ladderPageArgs),
};
