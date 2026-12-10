import { z } from "zod";
import { control } from "../../discord/control.ts";

const requestId = z.coerce.number().int().positive();

export const NAME_CONTROLS = {
  review: control(
    "names:review",
    z.tuple([requestId, z.enum(["approve", "deny"])]),
  ),
  edit: control("names:edit", z.tuple([requestId]).rest(z.string())),
  rename: control("names:rename", z.tuple([requestId, z.string()])),
};
