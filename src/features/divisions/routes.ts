import { ApplicationCommandOptionType } from "discord-api-types/v10";
import { button, command, group, type Route } from "../../discord/routes.ts";
import { ladderPage } from "../rank/policy.ts";
import { breakdownByDivision } from "./store.ts";
import { breakdownView } from "./view.ts";

const staffDivision = group({
  name: "staff division",
  description: "Division tools",
});

const breakdown = command({
  name: "staff division breakdown",
  description: "List how many members hold each merit badge, by division",
  options: [
    {
      type: ApplicationCommandOptionType.Boolean,
      name: "public",
      description: "Whether to post the response publicly. Defaults to false.",
      required: false,
    },
  ],
  requires: "staff",
  kind: "read",
  run: async (ix, app) => {
    await ix.reply({
      ...breakdownView({
        page: 1,
        breakdown: await breakdownByDivision(app.db),
      }),
      ephemeral: ix.options["public"] !== true,
    });
  },
});

const page = button({
  id: "divisions:breakdown",
  requires: "staff",
  kind: "read",
  run: async (ix, app) => {
    await ix.update(
      breakdownView({
        page: ladderPage(Number(ix.args[0] ?? 1)),
        breakdown: await breakdownByDivision(app.db),
      }),
    );
  },
});

export const divisionRoutes: readonly Route[] = [
  staffDivision,
  breakdown,
  page,
];
