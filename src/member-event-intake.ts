import { setTimeout as delay } from "node:timers/promises";
import { MaybeRecorded } from "./actions/errors.ts";
import { retryTransient } from "./actions/retry-transient.ts";
import type { Actions } from "./actions/worker.ts";
import type { MemberEvent } from "./discord/interactions.ts";
import { failureReason } from "./discord/replies.ts";
import { causeKind } from "./discord/router.ts";
import type { Incident } from "./incidents/render.ts";
import type { Incidents } from "./incidents/reporter.ts";
import type { Log } from "./log.ts";
import { memberEventAction } from "./features/members/actions.ts";
import type { DivisionCache } from "./features/members/divisions.ts";
import type { EchoFilter } from "./features/members/echo.ts";
import { reconcilesFor } from "./features/members/policy.ts";

export const MEMBER_EVENT_RETRY_MS = [1_000, 5_000, 30_000] as const;
const SETTLE_MS = 10_000;

const retryable = (error: unknown) => error instanceof MaybeRecorded;

export function memberEventIncident(
  event: MemberEvent,
  error: unknown,
): Incident {
  const mention = `<@${event.member.userId}>`;
  const joined = event.type === "memberJoined";
  return {
    key: `member-event:${event.type}:${causeKind(error)}`,
    severity: "error",
    title: joined
      ? "A member join was not recorded"
      : "A role change was not recorded",
    triggeredBy: joined
      ? `A member joining: ${mention}`
      : `A role change on ${mention}`,
    cause: failureReason(error),
    todo: `${error instanceof MaybeRecorded ? `It may have been recorded for ${mention}; check \`/staff actions list\` first. If not, run` : `Nothing was changed for ${mention}. Run`} \`/staff rank sync\` and \`/staff nickname sync\`, each with \`member:\` ${mention} and \`apply:True\`. If this repeats for several members, run both without \`member:\` to cover everyone.`,
  };
}

export interface MemberEventIntake {
  readonly receive: (event: MemberEvent) => Promise<void>;
  readonly settle: () => Promise<void>;
}

export function createMemberEventIntake(deps: {
  readonly actions: Pick<Actions, "submit">;
  readonly divisions: DivisionCache;
  readonly echoes: EchoFilter;
  readonly incidents: Pick<Incidents, "report">;
  readonly log: Log;
  readonly badgeRoleIds: readonly string[];
}): MemberEventIntake {
  const { actions, divisions, echoes, incidents, log, badgeRoleIds } = deps;
  const stopped = Promise.withResolvers<void>();
  const pending = new Set<Promise<void>>();
  const wait = (ms: number) =>
    Promise.race([delay(ms, undefined, { ref: false }), stopped.promise]);
  const watched = async (event: MemberEvent) => {
    if (event.type !== "memberRolesChanged") return true;
    if (event.member.isBot || event.unknownBefore === true) return true;
    const changed = [...event.added, ...event.removed];
    const known = (list: readonly { discordRoleId: string | null }[]) => {
      const roles = new Set([
        ...list.map((d) => d.discordRoleId),
        ...badgeRoleIds,
      ]);
      return changed.every((roleId) => roles.has(roleId)) ? true : undefined;
    };
    await divisions.find(known);
    return reconcilesFor(divisions.list(), event, badgeRoleIds) !== "nothing";
  };
  const record = async (event: MemberEvent) => {
    try {
      const relevant = await retryTransient(
        () => watched(event),
        MEMBER_EVENT_RETRY_MS,
        wait,
      );
      if (!relevant) return;
      const recorded = memberEventAction(event, echoes);
      if (recorded === null) return;
      const { kind, input, dedupeKey } = recorded;
      await retryTransient(
        () => actions.submit(kind, input, { source: "event", dedupeKey }),
        MEMBER_EVENT_RETRY_MS,
        wait,
        retryable,
      );
    } catch (error) {
      log.error(
        { err: error, type: event.type, userId: event.member.userId },
        "Member event not recorded; nothing was changed",
      );
      incidents.report(memberEventIncident(event, error));
    }
  };
  const receive = async (event: MemberEvent) => {
    const run = record(event).finally(() => pending.delete(run));
    pending.add(run);
    await run;
  };
  const settle = async () => {
    stopped.resolve();
    const settled = Promise.all(pending).then(() => true);
    const timedOut = delay(SETTLE_MS, false, { ref: false });
    if (!(await Promise.race([settled, timedOut]))) {
      log.error(
        { pending: pending.size },
        "Member events still not recorded at shutdown; they are lost",
      );
    }
  };
  return { receive, settle };
}
