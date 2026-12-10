import { z } from "zod";
import { control } from "../../discord/control.ts";

const member = z.string().regex(/^\d{17,20}$/);
const page = z.coerce.number().int();

export const MERIT_CONTROLS = {
  page: control("merits:page", z.tuple([member, page]).rest(z.string())),
  position: control("merits:position", z.tuple([member, page])),
};
