import { z } from "zod";
import { control, type Control } from "../../discord/control.ts";

const eventArgs = z.tuple([z.coerce.number().int()]).rest(z.string());

export const EVENT_CONTROLS = {
  start: control("events:start", eventArgs),
  cancel: control("events:cancel", eventArgs),
  ping: control("events:ping", eventArgs),
  end: control("events:end", eventArgs),
};

export type EventControl = Control<z.output<typeof eventArgs>>;
