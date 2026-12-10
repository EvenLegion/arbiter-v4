import { z } from "zod";
import { control } from "../../discord/control.ts";

const id = z.coerce.number().int();

export const REVIEW_CONTROLS = {
  page: control("review:page", z.tuple([id, id]).rest(z.string())),
  at: control("review:at", z.tuple([id])),
  submit: control("review:submit", z.tuple([id, z.enum(["with", "without"])])),
  decide: control(
    "review:decide",
    z.tuple([id, z.string().min(1), z.enum(["MERIT", "NO_MERIT"]), id]),
  ),
};
