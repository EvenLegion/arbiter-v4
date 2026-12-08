import type { ActionDefinition } from "../actions/steps.ts";
import { group, type Route } from "../discord/routes.ts";
import { divisionRoutes } from "./divisions/routes.ts";
import { giveMerit } from "./merits/actions.ts";
import { meritRoutes } from "./merits/routes.ts";
import { rankRoutes } from "./rank/routes.ts";

const staff = group({ name: "staff", description: "Staff commands" });

export const routes: readonly Route[] = [
  staff,
  ...rankRoutes,
  ...meritRoutes,
  ...divisionRoutes,
];

export const actions: readonly ActionDefinition[] = [giveMerit];
