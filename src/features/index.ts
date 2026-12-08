import type { Route } from "../discord/routes.ts";
import { rankRoutes } from "./rank/routes.ts";

export const routes: readonly Route[] = [...rankRoutes];
