import { ApplicationCommandOptionType } from "discord-api-types/v10";
import { command, group, type Route } from "../../discord/routes.ts";
import { NICKNAME_MAX_LENGTH } from "../nicknames/policy.ts";
import { acceptMember } from "./accept.ts";

export const memberRoutes: readonly Route[] = [
  group({ name: "staff member", description: "Member tools" }),
  command({
    name: "staff member accept",
    description: "Accept a member into the org: Initiate role and nickname",
    options: [
      {
        type: ApplicationCommandOptionType.User,
        name: "member",
        description: "Member to accept",
        required: true,
      },
      {
        type: ApplicationCommandOptionType.String,
        name: "name",
        description: "Base nickname (their Star Citizen name)",
        required: true,
        min_length: 1,
        max_length: NICKNAME_MAX_LENGTH,
      },
    ],
    requires: "staff",
    kind: "action",
    action: acceptMember,
    reply: "ephemeral",
  }),
];
