import type { ActionDefinition } from "../actions/steps.ts";
import { group, type Route } from "../discord/routes.ts";
import {
  cancelAction,
  cancelPressAction,
  digestAction,
  pruneAction,
  retryFailedAction,
  retryPressAction,
} from "./admin/actions.ts";
import { adminRoutes } from "./admin/routes.ts";
import { devActions } from "./dev/actions.ts";
import { devRoutes } from "./dev/routes.ts";
import { divisionActions } from "./divisions/actions.ts";
import { divisionRoutes } from "./divisions/routes.ts";
import { eventActions, eventRoutes } from "./events/routes.ts";
import { acceptMember } from "./members/accept.ts";
import { memberActions } from "./members/actions.ts";
import { memberRoutes } from "./members/routes.ts";
import { medalActions } from "./medals/actions.ts";
import { medalRoutes } from "./medals/routes.ts";
import { giveMerit } from "./merits/actions.ts";
import { meritRoutes } from "./merits/routes.ts";
import { nameActions } from "./names/actions.ts";
import { nameRoutes } from "./names/routes.ts";
import { rankActions } from "./rank/actions.ts";
import { nicknameActions } from "./nicknames/actions.ts";
import { nicknameRoutes } from "./nicknames/routes.ts";
import { rankRoutes } from "./rank/routes.ts";
import { replaceMember } from "./replacement/actions.ts";
import { reviewDecide, reviewReady } from "./review/actions.ts";
import { eventFinalize } from "./review/finalize.ts";
import { reviewEventActions, reviewRoutes } from "./review/routes.ts";
import { replacementRoutes } from "./replacement/routes.ts";

const staff = group({ name: "staff", description: "Staff commands" });

export const routes: readonly Route[] = [
  staff,
  ...rankRoutes,
  ...meritRoutes,
  ...medalRoutes,
  ...divisionRoutes,
  ...nameRoutes,
  ...memberRoutes,
  ...nicknameRoutes,
  ...eventRoutes,
  ...reviewRoutes,
  ...adminRoutes,
  ...replacementRoutes,
  ...devRoutes,
];

export const actions: readonly ActionDefinition[] = [
  giveMerit,
  ...medalActions,
  ...nameActions,
  ...memberActions,
  acceptMember,
  ...nicknameActions,
  ...eventActions,
  ...reviewEventActions,
  reviewReady,
  reviewDecide,
  eventFinalize,
  cancelAction,
  retryFailedAction,
  retryPressAction,
  cancelPressAction,
  pruneAction,
  digestAction,
  replaceMember,
  ...divisionActions,
  ...rankActions,
  ...devActions,
];
