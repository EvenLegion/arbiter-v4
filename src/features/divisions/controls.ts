import { z } from "zod";
import { control } from "../../discord/control.ts";
import { ladderPageArgs } from "../rank/controls.ts";

export const DIVISION_CONTROLS = {
  breakdown: control("divisions:breakdown", ladderPageArgs),
  position: control("divisions:position", z.tuple([z.coerce.number().int()])),
  select: control("divisions:select", z.tuple([z.string().max(32)])),
};
