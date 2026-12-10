import { z } from "zod";
import { control } from "../../discord/control.ts";

const member = z.string().regex(/^\d{17,20}$/);
const page = z.coerce.number().refine(Number.isInteger);

export const MERIT_CONTROLS = {
  page: control(
    "merits:page",
    z.tuple([member, page.default(0)]).rest(z.string()),
  ),
  position: control("merits:position", z.tuple([member, page])),
};
