import { z } from "zod";
import { control } from "../../discord/control.ts";

const member = z.string().regex(/^\d{17,20}$/);
const page = z.coerce.number().refine(Number.isInteger).default(0);

export const MERIT_CONTROLS = {
  page: control("merits:page", z.tuple([member, page]).rest(z.string())),
  position: control(
    "merits:position",
    z.tuple([member, z.coerce.number().int()]),
  ),
};
