import type { ActionDefinition } from "./actions/steps.ts";
import { createActions, type Actions } from "./actions/worker.ts";
import type { Clock } from "./clock.ts";
import type { Config } from "./config.ts";
import type { Db } from "./db/client.ts";
import type { MemberEvent } from "./discord/interactions.ts";
import type { Discord } from "./discord/port.ts";
import { createRouter, type Router } from "./discord/router.ts";
import { actions as definitions, routes } from "./features/index.ts";
import {
  createDivisionCache,
  DIVISION_REFRESH_MS,
  type DivisionCache,
} from "./features/members/divisions.ts";
import { allows } from "./features/members/policy.ts";
import type { Log } from "./log.ts";

export interface App {
  readonly config: Config;
  readonly clock: Clock;
  readonly log: Log;
  readonly db: Db;
  readonly discord: Discord;
  readonly divisions: DivisionCache;
  readonly actions: Actions;
}

export interface Bot {
  readonly app: App;
  readonly router: Router;
  memberEvent(event: MemberEvent): Promise<void>;
  stop(): void;
}

export async function createApp(
  parts: Omit<App, "divisions" | "actions">,
  options: { readonly actions?: readonly ActionDefinition[] } = {},
): Promise<Bot> {
  const divisions = createDivisionCache(parts.db, parts.clock);
  await divisions.load();
  const services = { ...parts, divisions };
  const actions = createActions(services, options.actions ?? definitions);
  const app: App = { ...services, actions };
  const refresh = setInterval(() => {
    divisions.load().catch((error: unknown) => {
      app.log.error(
        { err: error },
        "Division refresh failed; keeping the last loaded divisions",
      );
    });
  }, DIVISION_REFRESH_MS);
  const router = createRouter({
    app,
    routes,
    authorize: (actor, requirement) =>
      allows(divisions.capabilities(actor.roleIds), requirement),
    recordAction: actions.record,
  });
  const memberEvent = async (event: MemberEvent) => {
    app.log.debug(
      { event: event.type, userId: event.member.userId },
      "No action handles member events yet (AV4-51)",
    );
  };
  return { app, router, memberEvent, stop: () => clearInterval(refresh) };
}
