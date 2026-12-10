import { z } from "zod";
import { control } from "../../discord/control.ts";

export const MEDAL_CONTROLS = {
  confirm: control(
    "medals:confirm",
    z.tuple([z.string().regex(/^\d{17,20}$/), z.string().regex(/^\d+$/)]),
  ),
};
