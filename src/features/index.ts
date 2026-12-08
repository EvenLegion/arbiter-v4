import type { Route } from "../discord/routes.ts";
import { meritRoutes } from "./merits/routes.ts";
import { rankRoutes } from "./rank/routes.ts";

export const routes: readonly Route[] = [...rankRoutes, ...meritRoutes];
