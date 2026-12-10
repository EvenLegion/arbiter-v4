import { z } from "zod";
import { control } from "../../discord/control.ts";

const snowflake = z.string().regex(/^\d{17,20}$/);

export const REPLACEMENT_CONTROLS = {
  confirm: control("replacement:confirm", z.tuple([snowflake, snowflake])),
};
